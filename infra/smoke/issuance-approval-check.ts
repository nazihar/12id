/**
 * Approval before issuing (implement/36, MTB row 6.100) on a deployed platform: a fresh credential
 * definition is switched to "approve each credential", a Credo holder connects, and three offers wait:
 * one is rejected with a reason, one is withdrawn by the backend, one is approved and reaches the holder.
 * The webhook receiver checks every outcome arrived, signed, without the values.
 *
 * It writes: a schema and credential definition on the ledger (like smoke:platform-credo), a wallet,
 * a connection, one issued credential and three change requests on the smoke tenant. The switch is put
 * back to off at the end (through a second person when the tenant requires approvals).
 *
 * Env as smoke:platform-credo: PLATFORM_API, PLATFORM_API_KEY, PLATFORM_TENANT_ID, WEBHOOK_URL,
 * RECEIVER_PORT (the reverse tunnel, see platform-common.ts).
 */
import './bindings.ts'

import { DidCommCredentialState } from '@credo-ts/didcomm'

import { createHolderAgent, withTimeout } from './common.ts'
import { consoleClient, env, now, offerAttributes, platformClient, publishCatalogue, sleep, startReceiver } from './platform-common.ts'

const baseUrl = env('PLATFORM_API', 'https://api.12id.naziharitsolution.com')
const api = platformClient(baseUrl, env('PLATFORM_API_KEY'))
const setup = consoleClient()
/** Console people: the role and account travel as console headers. */
const person = (role: string, actor: string) => {
  const client = consoleClient(undefined, role)
  const who = { 'x-console-actor': actor, 'x-console-actor-label': encodeURIComponent(`${actor}@smoke.12id.test`) }
  return <T>(method: string, path: string, body?: unknown) => client.call<T>(method, path, body, who)
}
const ada = person('owner', 'smoke-issuance-ada')
const bob = person('admin', 'smoke-issuance-bob')
const auditor = person('auditor', 'smoke-issuance-auditor')
const webhookUrl = env('WEBHOOK_URL', 'https://smoke-issuer.12id.naziharitsolution.com/webhook')
const run = `held-${Date.now()}`

const checks: Array<[string, boolean]> = []
const check = (name: string, ok: boolean, detail = '') => {
  checks.push([name, ok])
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`)
}

interface IssuanceRequest {
  id: string
  status: string
  externalId: string | null
  credentialId: string | null
  reason: string | null
  requestedByLabel: string | null
}
interface Held {
  status: string
  issuanceRequest: IssuanceRequest
}
interface Decided {
  results: Array<{ id: string; ok: boolean; error: string | null; request: { status: string } | null }>
}

let secret = ''
const receiver = startReceiver(Number(env('RECEIVER_PORT', '3201')), { secret: () => secret })
let holder: Awaited<ReturnType<typeof createHolderAgent>> | undefined
let credDefId = ''
try {
  await receiver.listening
  const endpoint = await setup.must<{ secret?: string }>('PUT', '/v1/webhook', { url: webhookUrl })
  secret = endpoint.secret ?? (await setup.must<{ secret: string }>('POST', '/v1/webhook/rotate-secret')).secret
  const catalogue = await publishCatalogue(setup, 'smoke-held')
  credDefId = catalogue.credentialDefinitionId
  // The smoke tenant may require a face check by default; a Credo holder cannot do one, and the face
  // check after approval is covered by the phone check. Off on this run's own definition only (held and
  // approved by a second person when the tenant requires approvals).
  const policy = await ada<{ approval?: { id: string } }>('PUT', `/v1/credential-definitions/${credDefId}/biometric-policy`, { mode: 'off' })
  if (policy.status === 202 && policy.json.approval) await bob('POST', `/v1/change-requests/${policy.json.approval.id}/approve`)

  // --- the switch: console only, on at once --------------------------------------------------------
  const byKey = await api.call('PUT', `/v1/credential-definitions/${credDefId}/issuance-approval`, { required: true })
  const on = await ada<{ required: boolean }>('PUT', `/v1/credential-definitions/${credDefId}/issuance-approval`, { required: true })
  const listed = await api.must<{ credentialDefinitionIds: string[] }>('GET', '/v1/issuance-approval')
  check('switched on in the console at once; an API key cannot, and reads it', byKey.status === 403 && on.status === 200 && listed.credentialDefinitionIds.includes(credDefId), `${byKey.status}, ${on.status}`)

  // --- a holder on a connection ---------------------------------------------------------------------
  const wallet = await api.must<{ id: string; walletToken: string }>('POST', '/v1/wallets', { externalId: `user-${run}` })
  const sdk = platformClient(baseUrl, wallet.walletToken)
  const invitation = await sdk.must<{ invitationUrl: string }>('GET', '/v1/wallet/mediator-invitation')
  holder = await createHolderAgent('issuance-holder', { mediatorInvitationUrl: invitation.invitationUrl })
  const offersSeen: string[] = []
  const credentialDone = withTimeout(
    new Promise<string>((resolve) => {
      holder!.events.observable<any>('DidCommCredentialStateChanged').subscribe((e) => {
        const record = e.payload.credentialExchangeRecord
        if (record.state === DidCommCredentialState.OfferReceived) offersSeen.push(record.id)
        if (record.state === DidCommCredentialState.Done) resolve(record.id)
      })
    }),
    240_000,
    'holder credential done'
  )
  const connectionInvitation = await api.must<{ invitationUrl: string }>('POST', '/v1/connections/invitations', { externalId: run })
  const received = await holder.modules.didcomm.oob.receiveInvitationFromUrl(connectionInvitation.invitationUrl, { label: 'issuance-holder' })
  if (!received.connectionRecord) throw new Error('no holder connection')
  await holder.modules.didcomm.connections.returnWhenIsConnected(received.connectionRecord.id, { timeoutMs: 90_000 })
  const connected = await receiver.waitFor('connection completed', (e) => e.type === 'connection.state_changed' && e.event.data.externalId === run && e.event.data.state === 'completed', 60_000)
  const connectionId = connected.event.data.id as string
  console.log(`  [${now()}] connected ${connectionId}`)

  // --- three offers wait; nothing reaches the holder -------------------------------------------------
  const offer = (suffix: string) =>
    api.call<Held>('POST', '/v1/credentials/offer', { connectionId, credentialDefinitionId: catalogue.credentialDefinitionLedgerId, attributes: offerAttributes(`held ${suffix}`), externalId: `${run}-${suffix}` })
  const [a, b, c] = [await offer('a'), await offer('b'), await offer('c')]
  check(
    'each offer answers 202 awaiting-approval with a pending request and no exchange',
    [a, b, c].every((r) => r.status === 202 && r.json.status === 'awaiting-approval' && r.json.issuanceRequest.status === 'pending' && r.json.issuanceRequest.credentialId === null),
    [a, b, c].map((r) => `${r.status} ${r.json.status}`).join(', ')
  )
  const [idA, idB, idC] = [a.json.issuanceRequest.id, b.json.issuanceRequest.id, c.json.issuanceRequest.id]
  check('the request names the API key that asked', (a.json.issuanceRequest.requestedByLabel ?? '').startsWith('API key "'), String(a.json.issuanceRequest.requestedByLabel))
  const list = await api.must<{ total: number; items: IssuanceRequest[] }>('GET', `/v1/issuance-requests?status=pending&externalId=${run}`)
  check('the backend lists them, without the values', list.total === 3 && !JSON.stringify(list).includes('Ada Lovelace'), `${list.total}`)
  const stats = await ada<{ attention: { pendingIssuance: number } }>('GET', '/v1/stats')
  check('the overview counts them', stats.json.attention?.pendingIssuance >= 3, `${stats.json.attention?.pendingIssuance}`)

  // --- who reads the values, who decides -------------------------------------------------------------
  const details = await bob<{ attributes: Record<string, string> | null; connectionLabel: string | null }>('GET', `/v1/issuance-requests/${idA}/details`)
  const masked = await auditor<{ attributes: Record<string, string> | null }>('GET', `/v1/issuance-requests/${idA}/details`)
  const detailsByKey = await api.call('GET', `/v1/issuance-requests/${idA}/details`)
  check(
    'the person who decides sees the values and the holder; an auditor sees masks; an API key nothing',
    details.status === 200 && details.json.attributes?.name === 'Ada Lovelace (held a)' && masked.json.attributes?.name !== 'Ada Lovelace (held a)' && detailsByKey.status === 403,
    `${details.status} holder=${details.json.connectionLabel}, auditor ${masked.json.attributes?.name}, key ${detailsByKey.status}`
  )
  const approveByKey = await api.call('POST', `/v1/change-requests/${idA}/approve`)
  const approveByAuditor = await auditor('POST', `/v1/change-requests/${idA}/approve`)
  check('an API key and an auditor cannot approve', approveByKey.status === 403 && approveByAuditor.status === 403, `${approveByKey.status}, ${approveByAuditor.status}`)
  const wrongType = await bob<Decided>('POST', '/v1/change-requests/decide', { ids: [idA], decision: 'approve', type: 'webhook.set' })
  check('a decision limited to another kind of change leaves it alone', wrongType.json.results?.[0]?.ok === false, wrongType.json.results?.[0]?.error ?? '')
  await sleep(5_000)
  check('nothing reached the holder while they wait', offersSeen.length === 0, `${offersSeen.length} offers`)

  // --- rejected, withdrawn ---------------------------------------------------------------------------
  const rejected = await bob<Decided>('POST', '/v1/change-requests/decide', { ids: [idB], decision: 'reject', reason: 'Rejected by the issuance check.', type: 'credential.issue' })
  const withdrawn = await api.call<IssuanceRequest>('POST', `/v1/issuance-requests/${idC}/cancel`)
  check('one rejected with a reason, one withdrawn by the backend', rejected.json.results?.[0]?.request?.status === 'rejected' && withdrawn.status === 200 && withdrawn.json.status === 'cancelled', `${rejected.json.results?.[0]?.request?.status}, ${withdrawn.json.status}`)
  const rejectedEvent = await receiver.waitFor('rejected event', (e) => e.type === 'credential.issuance_request_changed' && e.event.data.id === idB && e.event.data.status === 'rejected', 60_000)
  const cancelledEvent = await receiver.waitFor('cancelled event', (e) => e.type === 'credential.issuance_request_changed' && e.event.data.id === idC && e.event.data.status === 'cancelled', 60_000)
  check('the backend hears both, with the reason', rejectedEvent.event.data.reason === 'Rejected by the issuance check.' && cancelledEvent.event.data.externalId === `${run}-c`)
  const rejectedDetails = await bob<{ attributes: unknown }>('GET', `/v1/issuance-requests/${idB}/details`)
  check('the values are dropped when a request closes', rejectedDetails.json.attributes === null)

  // --- approved: the offer goes out and the holder gets the credential ---------------------------------
  const ownByAsker = await ada('POST', `/v1/change-requests/${idA}/cancel`)
  check('a console person cannot withdraw an offer the backend made', ownByAsker.status === 403, `${ownByAsker.status}`)
  const approved = await bob<{ status: string }>('POST', `/v1/change-requests/${idA}/approve`)
  check('approved, it is sent at once', approved.status === 200 && approved.json.status === 'applied', `${approved.status} ${approved.json.status}`)
  const approvedEvent = await receiver.waitFor('approved event', (e) => e.type === 'credential.issuance_request_changed' && e.event.data.id === idA && e.event.data.status === 'approved', 60_000)
  const credentialId = approvedEvent.event.data.credentialId as string
  await credentialDone
  const done = await receiver.waitFor('credential done', (e) => e.type === 'credential.state_changed' && e.event.data.id === credentialId && e.event.data.state === 'done', 60_000)
  check('the holder received it; the event names the exchange, which completes as usual', Boolean(credentialId) && done.event.data.externalId === `${run}-a`, credentialId)
  const read = await api.must<IssuanceRequest>('GET', `/v1/issuance-requests/${idA}`)
  check('the backend reads approved with the exchange id', read.status === 'approved' && read.credentialId === credentialId)
  const valuesInEvents = receiver.events.filter((e) => e.type === 'credential.issuance_request_changed' && JSON.stringify(e.event).includes('Ada Lovelace')).length
  const badSignatures = receiver.events.filter((e) => !e.signatureValid).length
  check('no event carried a value, every signature was valid', valuesInEvents === 0 && badSignatures === 0, `${valuesInEvents} with values, ${badSignatures} bad signatures`)
} catch (error) {
  check(`ran to the end: ${(error as Error).message}`, false)
} finally {
  // Put the switch back. When the tenant requires a second person, switching off is held: Bob approves it.
  if (credDefId) {
    const off = await ada<{ approval?: { id: string } }>('PUT', `/v1/credential-definitions/${credDefId}/issuance-approval`, { required: false })
    if (off.status === 202 && off.json.approval) await bob('POST', `/v1/change-requests/${off.json.approval.id}/approve`)
    const after = await api.must<{ required: boolean }>('GET', `/v1/credential-definitions/${credDefId}/issuance-approval`).catch(() => ({ required: true }))
    check('the switch is off again', after.required === false, off.status === 202 ? 'through a second person' : 'at once')
  }
  await sleep(2000)
  await holder?.shutdown().catch(() => undefined)
  receiver.close()
}

const failed = checks.filter(([, ok]) => !ok).length
console.log(`\n=== issuance-approval-check: ${checks.length - failed}/${checks.length} ${failed === 0 ? 'PASSED' : 'FAILED'} ===`)
process.exit(failed === 0 ? 0 : 1)
