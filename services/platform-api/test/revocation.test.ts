/**
 * Revocation (implement/32 R3) against a real Postgres (skipped without one), agent-service doubled: the outbox
 * consumer's `revocation` rows, the revoke / suspend / reinstate routes, the list filter, erasure of the reason,
 * the dashboard counts, and unknown record types no longer landing in the proof mirror.
 */
import assert from 'node:assert/strict'
import { before, describe, it } from 'node:test'

import { and, eq } from 'drizzle-orm'

import type { OutboxRow } from '../src/agent-client.ts'
import { credentials, proofs, tenants, webhookDeliveries, webhookEndpoints } from '../src/db/schema.ts'
import { buildApp } from '../src/http/app.ts'
import { createOutboxConsumer } from '../src/outbox-consumer.ts'
import { endpointLookup } from '../src/webhooks/events.ts'
import { fakeAgent, silentLogger, testConfig, testDatabase } from './helpers.ts'

const db = await testDatabase()

const row = (id: number, recordType: OutboxRow['recordType'], recordId: string, state: string, previousState: string | null, payload: Record<string, unknown> = {}): OutboxRow => ({
  id,
  tenantId: 'agent-tenant-1',
  recordType,
  recordId,
  threadId: null,
  state,
  previousState,
  correlationId: null,
  payload,
  createdAt: new Date().toISOString(),
})

describe('revocation', { skip: db ? false : 'no test database' }, () => {
  const agent = fakeAgent()
  const app = buildApp({
    config: testConfig,
    db: db!.db,
    agent: agent.client,
    mediator: { createInvitation: async () => ({ outOfBandId: 'oob-w', invitationUrl: 'https://mediator.test?oob=w' }) },
    logger: silentLogger,
    readiness: async () => ({ ready: true, draining: false, checks: {} }),
    wake: async () => 'requested',
  })
  const consumer = createOutboxConsumer({ db: db!.db, agent: agent.client, logger: silentLogger, endpoints: endpointLookup(db!.db), batch: 50 })
  let tenantId = ''
  let apiKey = ''
  const auth = () => ({ authorization: `Bearer ${apiKey}` })
  const credential = async (id: string) => (await db!.db.select().from(credentials).where(and(eq(credentials.tenantId, tenantId), eq(credentials.recordId, id))))[0]!

  before(async () => {
    await app.ready()
    const admin = { 'x-admin-token': testConfig.PLATFORM_ADMIN_TOKEN }
    tenantId = (await app.inject({ method: 'POST', url: '/admin/tenants', headers: admin, payload: { name: 'Bank' } })).json().id
    apiKey = (await app.inject({ method: 'POST', url: `/admin/tenants/${tenantId}/api-keys`, headers: admin, payload: { label: 'backend' } })).json().apiKey
    await db!.db.update(tenants).set({ status: 'ready' }).where(eq(tenants.id, tenantId))
    await db!.db.insert(webhookEndpoints).values({ tenantId, url: 'https://bank.test/hook', secret: 's', events: null })
    // Issued credentials as the command path and the consumer leave them.
    await db!.db.insert(credentials).values([
      { tenantId, recordId: 'cred-r', state: 'done', connectionId: 'conn-1', credentialDefinitionId: 'ABC:3:CL:12:default', attributes: { name: 'Ada' } },
      { tenantId, recordId: 'cred-old', state: 'done', connectionId: 'conn-1', credentialDefinitionId: 'ABC:3:CL:10:default', attributes: { name: 'Ada' } },
    ])
  })

  it('learns a credential is revocable from the first row, without a webhook', async () => {
    agent.outbox.push(row(1, 'revocation', 'cred-r', 'active', null, { revocationRegistryId: 'ABC:4:reg:1', index: 1 }))
    assert.equal(await consumer.runOnce(), 1)
    const cred = await credential('cred-r')
    assert.equal(cred.revocation, 'active')
    assert.equal(cred.revocationOutboxId, 1)
    assert.equal(cred.lastOutboxId, 0, 'exchange-state ordering is untouched')
    assert.equal((await db!.db.select().from(webhookDeliveries)).length, 0)

    const view = (await app.inject({ method: 'GET', url: '/v1/credentials/cred-r', headers: auth() })).json()
    assert.deepEqual(view.revocation, { status: 'active', changedAt: null, reason: null })
    assert.equal((await app.inject({ method: 'GET', url: '/v1/credentials/cred-old', headers: auth() })).json().revocation, null, 'not revocable')
  })

  it('suspends: suspending until the ledger has it, then suspended with a webhook', async () => {
    agent.revocations.set('cred-r', { credentialExchangeId: 'cred-r', status: 'active', ledgerStatus: 'active', pending: false, ledgerTimestamp: null, revocationRegistryId: 'ABC:4:reg:1', index: 1 })
    const asked = await app.inject({ method: 'POST', url: '/v1/credentials/cred-r/suspend', headers: auth(), payload: { reason: 'account frozen' } })
    assert.equal(asked.statusCode, 202)
    assert.deepEqual(asked.json().revocation, { status: 'suspending', changedAt: null, reason: 'account frozen' })
    assert.deepEqual(agent.calls.filter((c) => c.method === 'changeRevocation').map((c) => c.args.slice(1)), [['cred-r', 'suspend']])

    const pendingList = (await app.inject({ method: 'GET', url: '/v1/credentials?revocation=pending', headers: auth() })).json()
    assert.deepEqual(pendingList.items.map((i: { id: string }) => i.id), ['cred-r'])

    agent.outbox.push(row(2, 'revocation', 'cred-r', 'suspended', 'active', { ledgerTimestamp: 1_793_620_000 }))
    await consumer.runOnce()
    const cred = await credential('cred-r')
    assert.equal(cred.revocation, 'suspended')
    assert.equal(cred.revocationPending, null)
    assert.equal(cred.revocationChangedAt?.toISOString(), new Date(1_793_620_000_000).toISOString())

    const [delivery] = await db!.db.select().from(webhookDeliveries)
    assert.equal(delivery?.eventType, 'credential.revocation_changed')
    assert.equal(delivery?.recordType, 'credential')
    const body = JSON.parse(delivery!.body) as { data: { id: string; revocation: { status: string }; previousRevocation: string } }
    assert.equal(body.data.id, 'cred-r')
    assert.equal(body.data.revocation.status, 'suspended')
    assert.equal(body.data.previousRevocation, 'active')

    const suspended = (await app.inject({ method: 'GET', url: '/v1/credentials?revocation=suspended', headers: auth() })).json()
    assert.deepEqual(suspended.items.map((i: { id: string }) => i.id), ['cred-r'])
  })

  it('keeps a newer request pending when an older change arrives, and ignores a stale row', async () => {
    await app.inject({ method: 'POST', url: '/v1/credentials/cred-r/reinstate', headers: auth() })
    assert.equal((await credential('cred-r')).revocationPending, 'active')
    // A replay of row 2 (older) changes nothing.
    await db!.db.update(credentials).set({ revocation: 'suspended' }).where(eq(credentials.recordId, 'cred-r'))
    agent.outbox.push(row(2, 'revocation', 'cred-r', 'suspended', 'active'))
    const stale = await consumer.runOnce()
    assert.equal(stale, 0, 'the cursor is past it')
    agent.outbox.push(row(3, 'revocation', 'cred-r', 'active', 'suspended', { ledgerTimestamp: 1_793_620_100 }))
    await consumer.runOnce()
    const cred = await credential('cred-r')
    assert.equal(cred.revocation, 'active')
    assert.equal(cred.revocationPending, null)
  })

  it('refuses what cannot be done', async () => {
    assert.equal((await app.inject({ method: 'POST', url: '/v1/credentials/cred-old/revoke', headers: auth() })).statusCode, 409, 'not revocable')
    assert.equal((await app.inject({ method: 'POST', url: '/v1/credentials/nope/revoke', headers: auth() })).statusCode, 404)
    assert.equal((await app.inject({ method: 'POST', url: '/v1/credentials/cred-r/revoke', headers: auth() })).statusCode, 202)
    const after = await app.inject({ method: 'POST', url: '/v1/credentials/cred-r/reinstate', headers: auth() })
    assert.equal(after.statusCode, 409, 'revocation is final')
    assert.match(after.json().reason, /final/)
  })

  it('with approvals on, a console reinstate waits for a second person; suspend does not (owner, 2026-11-03)', async () => {
    await db!.db.insert(credentials).values({ tenantId, recordId: 'cred-h', state: 'done', connectionId: 'conn-1', revocation: 'active' })
    agent.revocations.set('cred-h', { credentialExchangeId: 'cred-h', status: 'active', ledgerStatus: 'active', pending: false, ledgerTimestamp: null, revocationRegistryId: 'ABC:4:reg:1', index: 2 })
    await db!.db.update(tenants).set({ approvalsRequired: true }).where(eq(tenants.id, tenantId))
    const consoleHeaders = { 'x-console-token': testConfig.CONSOLE_TOKEN!, 'x-console-actor': 'user-1', 'x-console-role': 'admin', 'x-console-tenant': tenantId }
    try {
      const suspended = await app.inject({ method: 'POST', url: '/v1/credentials/cred-h/suspend', headers: consoleHeaders, payload: { reason: 'fraud alert' } })
      assert.equal(suspended.statusCode, 202)
      assert.equal(suspended.json().revocation.status, 'suspending', 'an emergency stop never waits')

      const before = agent.calls.filter((c) => c.method === 'changeRevocation').length
      const held = await app.inject({ method: 'POST', url: '/v1/credentials/cred-h/reinstate', headers: consoleHeaders, payload: { reason: 'cleared' } })
      assert.equal(held.statusCode, 202)
      assert.equal(held.json().approval.type, 'credential.reinstate')
      assert.match(held.json().approval.summary, /cred-h: cleared/)
      assert.equal(agent.calls.filter((c) => c.method === 'changeRevocation').length, before, 'nothing reached the agent')

      const byKey = await app.inject({ method: 'POST', url: '/v1/credentials/cred-h/reinstate', headers: auth() })
      assert.equal(byKey.json().revocation.status, 'reinstating', 'the API key is never held')
    } finally {
      await db!.db.update(tenants).set({ approvalsRequired: false }).where(eq(tenants.id, tenantId))
    }
  })

  it('erasure scrubs the reason and keeps the credential revocable', async () => {
    await db!.db.update(credentials).set({ revocationReason: 'customer deceased' }).where(eq(credentials.recordId, 'cred-r'))
    const erased = await app.inject({ method: 'POST', url: '/v1/credentials/cred-r/erase', headers: auth() })
    assert.equal(erased.statusCode, 200)
    const cred = await credential('cred-r')
    assert.equal(cred.revocationReason, null)
    assert.equal(cred.attributes, null)
    assert.notEqual(cred.revocation, null)
    for (const delivery of await db!.db.select().from(webhookDeliveries).where(eq(webhookDeliveries.recordId, 'cred-r'))) {
      assert.doesNotMatch(delivery.body, /account frozen|customer deceased/)
    }
  })

  it('counts revoked and suspended credentials for the dashboard', async () => {
    agent.outbox.push(row(4, 'revocation', 'cred-r', 'revoked', 'active'))
    await consumer.runOnce()
    const consoleHeaders = { 'x-console-token': testConfig.CONSOLE_TOKEN!, 'x-console-actor': 'user-1', 'x-console-role': 'owner', 'x-console-tenant': tenantId }
    const stats = await app.inject({ method: 'GET', url: '/v1/stats', headers: consoleHeaders })
    assert.equal(stats.statusCode, 200)
    assert.equal(stats.json().attention.revokedCredentials, 1)
    assert.equal(stats.json().attention.suspendedCredentials, 0)
  })

  it('never puts an unknown record type into the proof mirror', async () => {
    agent.outbox.push({ ...row(5, 'proof', 'mystery-1', 'done', null), recordType: 'something-new' as never })
    await consumer.runOnce()
    assert.equal((await db!.db.select().from(proofs).where(eq(proofs.recordId, 'mystery-1'))).length, 0)
  })
})
