/**
 * Approval before issuing (implement/36) against a real Postgres (skipped without one): offers of a
 * definition that needs approval wait as `credential.issue` requests, nothing reaches the agent until a
 * person approves, the values are dropped when a request closes, and the backend hears every outcome.
 */
import assert from 'node:assert/strict'
import { before, beforeEach, describe, it } from 'node:test'

import { and, eq } from 'drizzle-orm'

import { AgentError } from '../src/agent-client.ts'
import { expireDue } from '../src/approvals/requests.ts'
import { API_KEY_PREFIX, generateSecret, hashSecret, lookupPrefix } from '../src/auth/tokens.ts'
import { createGateEngine } from '../src/biometric/gate.ts'
import { apiKeys, changeRequests, connections, credentials, exchangeGates, tenants, webhookDeliveries, webhookEndpoints } from '../src/db/schema.ts'
import { buildApp } from '../src/http/app.ts'
import { sendOffer } from '../src/http/routes/exchanges.ts'
import { ISSUE_TYPE, assertOfferable, createIssuance, issuanceEventId } from '../src/issuance.ts'
import { endpointLookup } from '../src/webhooks/events.ts'
import { fakeAgent, fakeBiometric, referenceImage, sampleCatalogue, silentLogger, testConfig, testDatabase } from './helpers.ts'

const database = await testDatabase()

/** The published definition of the sample catalogue (`cd-2`) and a complete set of its values. */
const CRED_DEF = 'ABC:3:CL:12:default'
const values = { name: 'Ada', department: 'Treasury', employeeNumber: '42', title: 'Analyst', expiresOn: '20991231' }

describe('approval before issuing', { skip: database ? false : 'no test database' }, () => {
  const db = database!.db
  let connectionState = 'completed'
  const agent = fakeAgent({
    getConnection: async (_tenant, id) => {
      if (id === 'missing') throw new AgentError(404, 'exchange', 'connection not found')
      return { id, state: connectionState, theirLabel: 'phone', outOfBandId: 'oob-1', createdAt: new Date().toISOString() }
    },
  })
  const biometric = fakeBiometric()
  const gates = createGateEngine({ db, agent: agent.client, biometric: biometric.client, endpoints: endpointLookup(db), logger: silentLogger })
  const app = buildApp({
    config: testConfig,
    db,
    agent: agent.client,
    mediator: { createInvitation: async () => ({ outOfBandId: 'oob-x', invitationUrl: 'https://mediator.test?oob=x' }) },
    logger: silentLogger,
    readiness: async () => ({ ready: true, draining: false, checks: {} }),
    wake: async () => 'requested',
    biometric: { client: biometric.client, gates },
  })
  const issuance = createIssuance({ db, agent: agent.client, biometric: biometric.client, endpoints: endpointLookup(db), send: (t, credDef, input) => sendOffer({ db, agent: agent.client, biometric: biometric.client }, t, credDef, input), logger: silentLogger })

  const token = testConfig.CONSOLE_TOKEN as string
  let tenantId = ''
  let bearer = ''
  const as = (role: string, actor: string) => ({ 'x-console-token': token, 'x-console-actor': actor, 'x-console-role': role, 'x-console-tenant': tenantId, 'x-console-actor-label': encodeURIComponent(`${actor}@acme.test`) })
  const api = () => ({ authorization: `Bearer ${bearer}` })
  const call = (method: 'GET' | 'POST' | 'PUT', url: string, headers: Record<string, string>, payload?: object) => app.inject({ method, url, headers, ...(payload === undefined ? {} : { payload }) })
  const offer = (extra: object = {}, headers: Record<string, string> = api()) => call('POST', '/v1/credentials/offer', headers, { connectionId: 'conn-1', credentialDefinitionId: CRED_DEF, attributes: values, externalId: 'emp-42', ...extra })
  const requireApproval = async (required = true) => {
    const res = await call('PUT', `/v1/credential-definitions/${CRED_DEF}/issuance-approval`, as('owner', 'ada'), { required })
    assert.equal(res.statusCode, 200, res.body)
    return res
  }
  const row = async (id: string) => (await db.select().from(changeRequests).where(eq(changeRequests.id, id)))[0]!
  const events = async () => (await db.select().from(webhookDeliveries).where(eq(webhookDeliveries.eventType, 'credential.issuance_request_changed'))).map((d) => JSON.parse(d.body) as { id: string; data: Record<string, unknown> })
  const offersSent = () => agent.calls.filter((c) => c.method === 'offerCredential')

  before(async () => {
    await app.ready()
  })

  beforeEach(async () => {
    await testDatabase()
    agent.calls.length = 0
    biometric.calls.length = 0
    connectionState = 'completed'
    const [tenant] = await db.insert(tenants).values({ name: 'Acme', agentTenantId: 'agent-acme', status: 'ready' }).returning()
    tenantId = tenant!.id
    bearer = generateSecret(API_KEY_PREFIX)
    await db.insert(apiKeys).values({ tenantId, prefix: lookupPrefix(bearer), keyHash: hashSecret(bearer), label: 'backend' })
    await db.insert(webhookEndpoints).values({ tenantId, url: 'https://hooks.acme.test/12id', secret: 'whsec_current', events: null })
  })

  it('off by default: the offer is sent at once, exactly as before', async () => {
    const res = await offer()
    assert.equal(res.statusCode, 202)
    assert.equal(res.json().state, 'offer-sent')
    assert.equal(res.json().id, 'cred-1')
    assert.equal(offersSent().length, 1)
    assert.equal((await db.select().from(changeRequests)).length, 0)
    const setting = await call('GET', `/v1/credential-definitions/${CRED_DEF}/issuance-approval`, api())
    assert.deepEqual(setting.json(), { credentialDefinitionId: 'cd-2', required: false })
  })

  it('the switch: console only, readable with an API key, listed by catalogue id', async () => {
    assert.equal((await call('PUT', `/v1/credential-definitions/${CRED_DEF}/issuance-approval`, api(), { required: true })).statusCode, 403)
    await requireApproval()
    assert.deepEqual((await call('GET', '/v1/credential-definitions/cd-2/issuance-approval', api())).json(), { credentialDefinitionId: 'cd-2', required: true })
    assert.deepEqual((await call('GET', '/v1/issuance-approval', api())).json(), { credentialDefinitionIds: ['cd-2'] })
    // Not one of the kinds the organisation's approvals switch governs.
    const switchTypes = (await call('GET', '/v1/approvals', as('owner', 'ada'))).json().types as Array<{ id: string }>
    assert.ok(!switchTypes.some((t) => t.id === ISSUE_TYPE))
  })

  it('holds the offer: nothing is sent, the values wait, the answer has no exchange id', async () => {
    await requireApproval()
    const res = await offer()
    assert.equal(res.statusCode, 202, res.body)
    const body = res.json()
    assert.equal(body.status, 'awaiting-approval')
    assert.equal(body.issuanceRequest.status, 'pending')
    assert.equal(body.issuanceRequest.credentialDefinitionId, CRED_DEF)
    assert.equal(body.issuanceRequest.externalId, 'emp-42')
    assert.equal(body.issuanceRequest.credentialId, null)
    assert.equal(body.id, undefined)
    assert.equal(offersSent().length, 0)
    const stored = await row(body.issuanceRequest.id)
    assert.equal(stored.type, ISSUE_TYPE)
    assert.equal(stored.requestedByLabel, 'API key "backend"')
    assert.deepEqual((stored.body as { attributes: object }).attributes, values)
    assert.equal(JSON.stringify(stored.payload).includes('Ada'), false, 'the payload carries no values')

    const list = await call('GET', '/v1/issuance-requests?status=pending', api())
    assert.equal(list.json().total, 1)
    assert.equal(list.json().items[0].requestedByLabel, 'API key "backend"')
    // The organisation's overview counts what waits.
    assert.equal((await call('GET', '/v1/stats', as('member', 'kim'))).json().attention.pendingIssuance, 1)
    assert.equal(JSON.stringify(list.json()).includes('Ada'), false, 'the API views carry no values')
    assert.equal((await call('GET', '/v1/issuance-requests?externalId=EMP', api())).json().total, 1)
    assert.equal((await call('GET', '/v1/issuance-requests?credentialDefinitionId=cd-2', api())).json().total, 1)
    assert.equal((await call('GET', '/v1/issuance-requests?status=approved', api())).json().total, 0)
    // The general list of changes leaves them out unless asked for.
    assert.equal((await call('GET', '/v1/change-requests', as('owner', 'ada'))).json().total, 0)
    assert.equal((await call('GET', `/v1/change-requests?type=${ISSUE_TYPE}`, as('owner', 'ada'))).json().total, 1)
  })

  it('refuses a doomed offer before storing it, with the answers a direct offer gets', async () => {
    await requireApproval()
    const missing = await offer({ attributes: { name: 'Ada', expiresOn: '20991231' } })
    assert.equal(missing.statusCode, 400)
    assert.match(missing.json().reason, /missing attributes: department, employeeNumber, title/)
    assert.equal((await offer({ attributes: { ...values, extra: 'x' } })).statusCode, 400)
    const past = await offer({ attributes: { ...values, expiresOn: '20200101' } })
    assert.equal(past.statusCode, 400)
    assert.match(past.json().reason, /expiresOn is in the past/)
    assert.equal((await offer({ connectionId: 'missing' })).statusCode, 404)
    connectionState = 'request-sent'
    assert.equal((await offer()).statusCode, 409)
    assert.equal((await db.select().from(changeRequests)).length, 0)
    // The deprecated definition of the sample catalogue.
    assert.throws(() => assertOfferable(sampleCatalogue, sampleCatalogue[1]!, values), /not published/)
  })

  it('approve: the offer goes out as an unheld one would, the values are dropped, the backend hears it', async () => {
    await requireApproval()
    const id = (await offer()).json().issuanceRequest.id
    const res = await call('POST', `/v1/change-requests/${id}/approve`, as('member', 'kim'))
    assert.equal(res.statusCode, 200, res.body)
    assert.equal(res.json().status, 'applied')
    assert.equal(offersSent().length, 1)
    assert.deepEqual((offersSent()[0]!.args[1] as { values: object }).values, values)
    const closed = await row(id)
    assert.equal(closed.body, null)
    assert.equal((closed.payload as { credentialId: string }).credentialId, 'cred-1')
    const [mirror] = await db.select().from(credentials).where(and(eq(credentials.tenantId, tenantId), eq(credentials.recordId, 'cred-1')))
    assert.equal(mirror!.externalId, 'emp-42')

    const view = (await call('GET', `/v1/issuance-requests/${id}`, api())).json()
    assert.equal(view.status, 'approved')
    assert.equal(view.credentialId, 'cred-1')
    const sent = await events()
    assert.equal(sent.length, 1)
    assert.equal(sent[0]!.id, issuanceEventId(id, 'approved'))
    assert.equal(sent[0]!.data.credentialId, 'cred-1')
    assert.equal(JSON.stringify(sent[0]).includes('Ada'), false)
    // Decided once.
    assert.equal((await call('POST', `/v1/change-requests/${id}/approve`, as('owner', 'ada'))).statusCode, 409)
  })

  it('who decides: never the person who made the offer, never an API key, never an auditor', async () => {
    await requireApproval()
    const id = (await offer({}, as('admin', 'bob'))).json().issuanceRequest.id
    assert.equal((await call('POST', `/v1/change-requests/${id}/approve`, as('admin', 'bob'))).json().error, 'same_person')
    assert.equal((await call('POST', `/v1/change-requests/${id}/approve`, api())).statusCode, 403)
    assert.equal((await call('POST', `/v1/change-requests/${id}/approve`, { 'x-console-token': token, 'x-console-actor': 'aud', 'x-console-role': 'auditor', 'x-console-tenant': tenantId })).statusCode, 403)
    assert.equal(offersSent().length, 0)
  })

  it('reject: the reason reaches the backend and the values are gone', async () => {
    await requireApproval()
    const id = (await offer()).json().issuanceRequest.id
    const res = await call('POST', `/v1/change-requests/${id}/reject`, as('owner', 'ada'), { reason: 'name does not match the account' })
    assert.equal(res.statusCode, 200)
    assert.equal((await row(id)).body, null)
    const view = (await call('GET', `/v1/issuance-requests/${id}`, api())).json()
    assert.equal(view.status, 'rejected')
    assert.equal(view.reason, 'name does not match the account')
    const [event] = await events()
    assert.equal(event!.data.status, 'rejected')
    assert.equal(offersSent().length, 0)
  })

  it('cancel by the backend: any of its API keys, only while pending', async () => {
    await requireApproval()
    const id = (await offer()).json().issuanceRequest.id
    const res = await call('POST', `/v1/issuance-requests/${id}/cancel`, api())
    assert.equal(res.statusCode, 200, res.body)
    assert.equal(res.json().status, 'cancelled')
    assert.equal((await row(id)).body, null)
    assert.equal((await events())[0]!.data.status, 'cancelled')
    assert.equal((await call('POST', `/v1/issuance-requests/${id}/cancel`, api())).statusCode, 409)
    // In the console, only the person who made the offer.
    const other = (await offer({}, as('admin', 'bob'))).json().issuanceRequest.id
    assert.equal((await call('POST', `/v1/issuance-requests/${other}/cancel`, as('owner', 'ada'))).statusCode, 403)
  })

  it('expiry: nobody decided in 7 days; settling twice tells the backend once', async () => {
    await requireApproval()
    const id = (await offer()).json().issuanceRequest.id
    await db.update(changeRequests).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(changeRequests.id, id))
    assert.equal((await expireDue(db)).length, 1)
    assert.equal(await issuance.settle(), 1)
    assert.equal(await issuance.settle(), 0)
    assert.equal((await row(id)).body, null)
    const sent = await events()
    assert.equal(sent.length, 1)
    assert.equal(sent[0]!.data.status, 'expired')
  })

  it('failed: approved, but the offer could not be sent any more', async () => {
    await requireApproval()
    const id = (await offer()).json().issuanceRequest.id
    const original = agent.client.offerCredential
    agent.client.offerCredential = async () => {
      throw new AgentError(409, 'exchange', 'the credential definition has no revocation registry with room yet; it is being created, try again in a minute')
    }
    try {
      const res = await call('POST', `/v1/change-requests/${id}/approve`, as('owner', 'ada'))
      assert.equal(res.json().status, 'failed')
    } finally {
      agent.client.offerCredential = original
    }
    const view = (await call('GET', `/v1/issuance-requests/${id}`, api())).json()
    assert.equal(view.status, 'failed')
    assert.match(view.reason, /revocation registry/)
    assert.equal((await row(id)).body, null)
    assert.equal((await events())[0]!.data.status, 'failed')
  })

  it('several at once: each decided on its own', async () => {
    await requireApproval()
    const a = (await offer({ externalId: 'a' })).json().issuanceRequest.id
    const b = (await offer({ externalId: 'b' })).json().issuanceRequest.id
    await call('POST', `/v1/change-requests/${b}/reject`, as('owner', 'ada'), { reason: 'duplicate' })
    assert.equal((await call('POST', '/v1/change-requests/decide', as('owner', 'ada'), { ids: [a, b], decision: 'reject' })).statusCode, 400, 'a reason is required to reject')
    // Naming a type decides only requests of that type (the console's "Approve credentials").
    const other = await call('POST', '/v1/change-requests/decide', as('owner', 'ada'), { ids: [a], decision: 'approve', type: 'catalogue.issuance_approval' })
    assert.deepEqual(other.json().results[0], { id: a, ok: false, request: null, error: 'change request not found' })
    assert.equal((await row(a)).status, 'pending')
    const res = await call('POST', '/v1/change-requests/decide', as('owner', 'ada'), { ids: [a, b], decision: 'approve', type: ISSUE_TYPE })
    assert.equal(res.statusCode, 200, res.body)
    const [first, second] = res.json().results
    assert.equal(first.ok, true)
    assert.equal(first.request.status, 'applied')
    assert.equal(second.ok, false)
    assert.match(second.error, /rejected, not pending/)
  })

  it('the person who decides sees the values and the photo; an operator only with a reason', async () => {
    await call('PUT', '/v1/biometrics/settings', as('owner', 'ada'), { enabled: true, defaultPolicy: { required: true, minMatchScore: 90, minLivenessScore: 80, maxAttempts: 3, ttlMinutes: 30 } })
    await requireApproval()
    const noPhoto = await offer()
    assert.equal(noPhoto.statusCode, 422)
    assert.equal(noPhoto.json().error, 'biometric_reference_required')
    await db.insert(connections).values({ tenantId, recordId: 'conn-1', state: 'completed', theirLabel: 'Ada Phone' })
    const id = (await offer({ biometric: { referenceImage } })).json().issuanceRequest.id
    // No face check yet: it starts when the offer is sent.
    assert.equal(biometric.calls.filter((c) => c.method === 'createCheck').length, 0)

    const details = await call('GET', `/v1/issuance-requests/${id}/details`, as('member', 'kim'))
    assert.equal(details.statusCode, 200, details.body)
    assert.deepEqual(details.json().attributes, values)
    assert.equal(details.json().referenceImage, true)
    assert.equal(details.json().connectionLabel, 'Ada Phone')
    assert.equal((await call('GET', `/v1/issuance-requests/${id}/details`, api())).statusCode, 403, 'console only')
    assert.equal((await call('GET', `/v1/issuance-requests/${id}/photo`, as('member', 'kim'))).json().referenceImage, referenceImage)
    const operator = { 'x-console-token': token, 'x-console-actor': 'op', 'x-console-role': 'operator', 'x-console-tenant': tenantId }
    const maskedView = (await call('GET', `/v1/issuance-requests/${id}/details`, operator)).json()
    assert.equal(maskedView.attributes.name, '••••••')
    assert.equal(maskedView.connectionLabel, '••••••')
    assert.equal((await call('GET', `/v1/issuance-requests/${id}/photo`, operator)).statusCode, 403)
    assert.equal((await call('GET', `/v1/issuance-requests/${id}/details`, { ...operator, 'x-console-reveal-reason': 'checking a complaint' })).json().attributes.name, 'Ada')

    await call('POST', `/v1/change-requests/${id}/approve`, as('owner', 'ada'))
    assert.equal(biometric.calls.filter((c) => c.method === 'createCheck').length, 1, 'the face check starts at the approval')
    assert.equal((await db.select().from(exchangeGates)).length, 1)
    assert.equal((await call('GET', `/v1/issuance-requests/${id}/details`, as('member', 'kim'))).json().attributes, null)
    assert.equal((await call('GET', `/v1/issuance-requests/${id}/photo`, as('member', 'kim'))).statusCode, 404)
  })

  it('erasing the connection withdraws its waiting offers', async () => {
    await requireApproval()
    await db.insert(connections).values({ tenantId, recordId: 'conn-1', state: 'completed' })
    const id = (await offer()).json().issuanceRequest.id
    const res = await call('POST', '/v1/connections/conn-1/erase', api())
    assert.equal(res.statusCode, 200, res.body)
    assert.equal((await row(id)).status, 'cancelled')
    assert.equal((await row(id)).body, null)
    assert.equal((await events())[0]!.data.status, 'cancelled')
  })

  it('switching off waits for a second person when the organisation requires approvals; on never does', async () => {
    await db.update(tenants).set({ approvalsRequired: true }).where(eq(tenants.id, tenantId))
    await requireApproval(true)
    const off = await call('PUT', `/v1/credential-definitions/${CRED_DEF}/issuance-approval`, as('owner', 'ada'), { required: false })
    assert.equal(off.statusCode, 202)
    assert.equal(off.json().approval.type, 'catalogue.issuance_approval')
    assert.equal((await call('GET', '/v1/credential-definitions/cd-2/issuance-approval', api())).json().required, true)
    assert.equal((await call('POST', `/v1/change-requests/${off.json().approval.id}/approve`, as('admin', 'bob'))).json().status, 'applied')
    assert.equal((await call('GET', '/v1/credential-definitions/cd-2/issuance-approval', api())).json().required, false)
  })
})
