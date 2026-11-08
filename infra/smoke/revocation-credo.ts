/**
 * smoke:revocation-credo (implement/32 R9). Like smoke:platform-credo, through the public API with an API key, a
 * Credo holder behind the staging mediator and a webhook receiver on the reverse tunnel:
 *   publish a revocable cred def (and its registry) → issue → prove → suspend (webhook; the proof is refused) →
 *   reinstate (proves again) → revoke (refused; reinstate → 409) → a second credential erased, then revoked →
 *   the list filter and the dashboard counts.
 *
 * Env: as platform-credo.ts (PLATFORM_API_KEY, PLATFORM_TENANT_ID, WEBHOOK_URL, RECEIVER_PORT).
 */
import './bindings.ts'

import { DidCommCredentialState } from '@credo-ts/didcomm'

import { createHolderAgent, withTimeout } from './common.ts'
import { consoleClient, env, now, offerAttributes, platformClient, publishCatalogue, sleep, startReceiver } from './platform-common.ts'

const baseUrl = env('PLATFORM_API', 'https://api.12id.naziharitsolution.com')
const api = platformClient(baseUrl, env('PLATFORM_API_KEY'))
const setup = consoleClient()
const webhookUrl = env('WEBHOOK_URL', 'https://smoke-issuer.12id.naziharitsolution.com/webhook')
const externalId = `revocation-${Date.now()}`
const checks: Record<string, boolean> = {}
const check = (name: string, ok: boolean, detail?: unknown) => {
  checks[name] = ok
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${name}${detail === undefined ? '' : ` ${JSON.stringify(detail)}`}`)
}

interface Revocation {
  status: string
  changedAt: string | null
  reason: string | null
}
interface CredentialView {
  id: string
  state: string
  revocation: Revocation | null
}

let secret = ''
const receiver = startReceiver(Number(env('RECEIVER_PORT', '3201')), { secret: () => secret })
let holder: Awaited<ReturnType<typeof createHolderAgent>> | undefined
let passed = false
try {
  await receiver.listening
  const endpoint = await setup.must<{ secret?: string }>('PUT', '/v1/webhook', { url: webhookUrl })
  secret = endpoint.secret ?? (await setup.must<{ secret: string }>('POST', '/v1/webhook/rotate-secret')).secret

  // --- a revocable credential definition, with its first registry ------------------------------------------
  const started = Date.now()
  const catalogue = await publishCatalogue(setup, 'smoke-revocation')
  const definitions = await api.must<{ items: Array<{ id: string; revocable: boolean; registries: Array<{ status: string; size: number; used: number }> | null }> }>(
    'GET',
    '/v1/credential-definitions?pageSize=100'
  )
  const definition = definitions.items.find((d) => d.id === catalogue.credentialDefinitionId)
  check('definition published revocable with an active registry', Boolean(definition?.revocable && (definition.registries ?? []).some((r) => r.status === 'active')), {
    registries: definition?.registries,
    seconds: Math.round((Date.now() - started) / 1000),
  })

  // --- wallet, holder, connection ---------------------------------------------------------------------------
  const wallet = await api.must<{ id: string; walletToken: string }>('POST', '/v1/wallets', { externalId: `user-${externalId}` })
  const invitation = await platformClient(baseUrl, wallet.walletToken).must<{ invitationUrl: string }>('GET', '/v1/wallet/mediator-invitation')
  holder = await createHolderAgent('revocation-holder', { mediatorInvitationUrl: invitation.invitationUrl })
  const connectionInvitation = await api.must<{ invitationUrl: string }>('POST', '/v1/connections/invitations', { externalId })
  const received = await holder.modules.didcomm.oob.receiveInvitationFromUrl(connectionInvitation.invitationUrl, { label: 'revocation-holder' })
  if (!received.connectionRecord) throw new Error('no holder connection')
  await holder.modules.didcomm.connections.returnWhenIsConnected(received.connectionRecord.id, { timeoutMs: 90_000 })
  const connected = await receiver.waitFor('connection completed', (e) => e.type === 'connection.state_changed' && e.event.data.state === 'completed', 60_000)
  const connectionId = connected.event.data.id as string
  console.log(`  [${now()}] connected ${connectionId}`)

  const issue = async (label: string): Promise<string> => {
    const done = withTimeout(
      new Promise<void>((resolve) => {
        const sub = holder!.events.observable<any>('DidCommCredentialStateChanged').subscribe((e) => {
          if (e.payload.credentialExchangeRecord.state === DidCommCredentialState.Done) {
            sub.unsubscribe()
            resolve()
          }
        })
      }),
      180_000,
      `credential ${label}`
    )
    const offer = await api.must<{ id: string }>('POST', '/v1/credentials/offer', { connectionId, credentialDefinitionId: catalogue.credentialDefinitionLedgerId, attributes: offerAttributes(label), externalId })
    await done
    await receiver.waitFor(`credential ${label} done`, (e) => e.type === 'credential.state_changed' && e.event.data.id === offer.id && e.event.data.state === 'done', 60_000)
    return offer.id
  }

  const view = (id: string) => api.must<CredentialView>('GET', `/v1/credentials/${id}`)
  const untilRevocable = async (id: string) => {
    for (let i = 0; i < 30; i++) {
      const v = await view(id)
      if (v.revocation) return v
      await sleep(1_000)
    }
    return view(id)
  }

  const template = await setup.must<{ id: string }>('POST', '/v1/proof-templates', {
    name: 'revocation',
    groups: [{ key: 'employee', attributes: ['name'], credentials: [{ schemaName: 'smoke-revocation' }] }],
  })
  /** A proof request; true when it comes back verified within the wait. A revoked credential is never offered. */
  const proves = async (waitMs: number) => {
    const proof = await api.must<{ id: string }>('POST', '/v1/proofs/request', { connectionId, templateId: template.id, externalId })
    try {
      const done = await receiver.waitFor('proof done', (e) => e.type === 'proof.state_changed' && e.event.data.id === proof.id && e.event.data.state === 'done', waitMs)
      return done.event.data.verified === true
    } catch {
      return false
    }
  }
  const changed = (id: string, status: string) =>
    receiver.waitFor(`revocation ${status}`, (e) => e.type === 'credential.revocation_changed' && e.event.data.id === id && (e.event.data.revocation as Revocation | null)?.status === status, 90_000)

  // --- issue, prove -----------------------------------------------------------------------------------------
  const first = await issue('revocation')
  const issued = await untilRevocable(first)
  check('issued credential is revocable and valid', issued.revocation?.status === 'active', issued.revocation)
  check('it proves', await proves(90_000))

  // --- suspend --------------------------------------------------------------------------------------------------
  let t0 = Date.now()
  const suspending = await api.must<CredentialView>('POST', `/v1/credentials/${first}/suspend`, { reason: 'smoke: fraud alert' })
  check('suspend answers suspending', suspending.revocation?.status === 'suspending', suspending.revocation)
  const suspended = await changed(first, 'suspended')
  check('credential.revocation_changed: suspended', suspended.event.data.previousRevocation === 'active', { seconds: Math.round((Date.now() - t0) / 1000) })
  check('a suspended credential does not prove', !(await proves(45_000)))

  // --- reinstate --------------------------------------------------------------------------------------------
  t0 = Date.now()
  await api.must('POST', `/v1/credentials/${first}/reinstate`, {})
  await changed(first, 'active')
  check('reinstated: credential.revocation_changed active', true, { seconds: Math.round((Date.now() - t0) / 1000) })
  check('a reinstated credential proves', await proves(90_000))

  // --- revoke -------------------------------------------------------------------------------------------------
  await api.must('POST', `/v1/credentials/${first}/revoke`, { reason: 'smoke: account closed' })
  await changed(first, 'revoked')
  check('a revoked credential does not prove', !(await proves(45_000)))
  const again = await api.call('POST', `/v1/credentials/${first}/reinstate`, {})
  check('reinstate after revoke refused (409)', again.status === 409, again.status)

  // --- erased, then revoked -------------------------------------------------------------------------------
  const second = await issue('revocation-erased')
  await untilRevocable(second)
  const erased = await api.call('POST', `/v1/credentials/${second}/erase`, {})
  check('second credential erased', erased.status === 200, erased.status)
  await api.must('POST', `/v1/credentials/${second}/revoke`, {})
  await changed(second, 'revoked')
  check('an erased credential is revoked on the ledger', true)

  // --- lists and counts -----------------------------------------------------------------------------------
  const revokedList = await api.must<{ items: Array<{ id: string }> }>('GET', '/v1/credentials?revocation=revoked&pageSize=100')
  check('revocation=revoked lists both', [first, second].every((id) => revokedList.items.some((i) => i.id === id)))
  const stats = await setup.must<{ attention: { revokedCredentials: number } }>('GET', '/v1/stats')
  check('dashboard counts revoked credentials', stats.attention.revokedCredentials >= 2, stats.attention.revokedCredentials)

  const badSignatures = receiver.events.filter((e) => !e.signatureValid).length
  check('every webhook signed', badSignatures === 0, badSignatures)
  passed = Object.values(checks).every(Boolean)
} catch (error) {
  console.error('SMOKE FAILED:', error)
} finally {
  await sleep(2000)
  await holder?.shutdown().catch(() => undefined)
  receiver.close()
}
console.log(`\n=== smoke:revocation-credo ${passed ? 'PASSED' : 'FAILED'} (${Object.values(checks).filter(Boolean).length}/${Object.keys(checks).length}) ===`)
process.exit(passed ? 0 : 1)
