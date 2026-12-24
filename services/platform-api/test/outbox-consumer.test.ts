/** Outbox consumer against a real Postgres (skipped without one), agent-service doubled. */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { describe, it } from 'node:test'

import { eq } from 'drizzle-orm'

import type { OutboxRow } from '../src/agent-client.ts'
import { credentials, outboxCursor, proofs, tenants, webhookDeliveries, webhookEndpoints } from '../src/db/schema.ts'
import { createOutboxConsumer } from '../src/outbox-consumer.ts'
import { endpointLookup } from '../src/webhooks/events.ts'
import { fakeAgent, silentLogger, testDatabase } from './helpers.ts'

const db = await testDatabase()
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

const row = (id: number, recordType: OutboxRow['recordType'], recordId: string, state: string, previousState: string | null, extra: Partial<OutboxRow> = {}): OutboxRow => ({
  id,
  tenantId: 'agent-tenant-1',
  recordType,
  recordId,
  threadId: `thread-${recordId}`,
  state,
  previousState,
  correlationId: null,
  payload: { connectionId: 'conn-1' },
  createdAt: new Date().toISOString(),
  ...extra,
})

describe('outbox consumer', { skip: db ? false : 'no test database' }, () => {
  it('mirrors transitions, ignores stale/duplicate rows, enriches proofs on done and enqueues subscribed events', async () => {
    const [tenant] = await db!.db.insert(tenants).values({ name: 'Acme', agentTenantId: 'agent-tenant-1', status: 'ready' }).returning()
    await db!.db.insert(webhookEndpoints).values({ tenantId: tenant.id, url: 'https://customer.test/hook', secret: 's', events: ['credential.state_changed', 'proof.state_changed'] })
    const agent = fakeAgent()
    agent.outbox.push(
      row(1, 'credential', 'cred-1', 'offer-sent', null, { correlationId: 'emp-42' }),
      row(2, 'credential', 'cred-1', 'request-received', 'offer-sent'),
      row(3, 'connection', 'conn-1', 'completed', 'response-sent', { payload: { outOfBandId: 'oob-1' } }),
      row(4, 'proof', 'proof-1', 'request-sent', null),
      row(5, 'proof', 'proof-1', 'done', 'presentation-received', { payload: { connectionId: 'conn-1', isVerified: true } }),
      row(6, 'credential', 'cred-9', 'offer-sent', null, { tenantId: 'unknown-tenant' })
    )
    const consumer = createOutboxConsumer({ db: db!.db, agent: agent.client, logger: silentLogger, endpoints: endpointLookup(db!.db), batch: 10 })

    assert.equal(await consumer.runOnce(), 6)
    assert.equal(await consumer.readCursor(), 6)

    const [cred] = await db!.db.select().from(credentials).where(eq(credentials.recordId, 'cred-1'))
    assert.equal(cred.state, 'request-received')
    assert.equal(cred.externalId, 'emp-42', 'correlation id from the first event is kept')
    assert.equal(cred.credentialDefinitionId, 'ABC:3:CL:12:default', 'row first seen here is completed from the agent detail')
    assert.equal(cred.lastOutboxId, 2)

    const [proof] = await db!.db.select().from(proofs).where(eq(proofs.recordId, 'proof-1'))
    assert.equal(proof.state, 'done')
    assert.equal(proof.verified, true)
    assert.deepEqual(proof.disclosed, { employee: { name: 'Ada' } })

    const deliveries = await db!.db.select().from(webhookDeliveries).orderBy(webhookDeliveries.id)
    assert.deepEqual(deliveries.map((d) => d.eventType), ['credential.state_changed', 'credential.state_changed', 'proof.state_changed', 'proof.state_changed'], 'connection events are not subscribed; unknown tenant dropped')
    const last = JSON.parse(deliveries[3].body) as { type: string; data: { id: string; state: string; verified: boolean; disclosed: unknown; previousState: string } }
    assert.equal(last.data.id, 'proof-1')
    assert.equal(last.data.verified, true)
    assert.equal(last.data.previousState, 'presentation-received')

    // A replay from a reset cursor (rows 1-6 again, i.e. older ids) changes nothing.
    await db!.db.update(outboxCursor).set({ lastId: 0 })
    assert.equal(await consumer.runOnce(), 6)
    const [again] = await db!.db.select().from(credentials).where(eq(credentials.recordId, 'cred-1'))
    assert.equal(again.state, 'request-received')
    assert.equal((await db!.db.select().from(webhookDeliveries)).length, 4, 'no duplicate deliveries on replay')
  })

  it('finishes a row whose enqueue failed after the mirror upsert, exactly once (review M6)', async () => {
    const [tenant] = await db!.db.insert(tenants).values({ name: 'M6', agentTenantId: 'agent-tenant-m6', status: 'ready' }).returning()
    await db!.db.insert(webhookEndpoints).values({ tenantId: tenant.id, url: 'https://customer.test/hook', secret: 's', events: null })
    await db!.db.update(outboxCursor).set({ lastId: 9 })
    const agent = fakeAgent()
    agent.outbox.push(row(10, 'credential', 'cred-m6', 'offer-sent', null, { tenantId: 'agent-tenant-m6' }), row(11, 'credential', 'cred-m6', 'request-received', 'offer-sent', { tenantId: 'agent-tenant-m6' }))
    const ours = () => db!.db.select().from(webhookDeliveries).where(eq(webhookDeliveries.tenantId, tenant.id)).orderBy(webhookDeliveries.id)
    const lookup = endpointLookup(db!.db)
    let failNext = true
    const flaky = async (tenantId: string) => {
      if (failNext) {
        failNext = false
        throw new Error('connection terminated unexpectedly')
      }
      return lookup(tenantId)
    }
    const gateCalls: string[] = []
    const gates = { onExchangeState: async (_tenant: string, _kind: string, recordId: string, state: string) => void gateCalls.push(`${recordId}:${state}`) } as never
    const consumer = createOutboxConsumer({ db: db!.db, agent: agent.client, logger: silentLogger, endpoints: flaky, batch: 10, gates })

    await assert.rejects(consumer.runOnce(), /connection terminated/)
    const [mirrored] = await db!.db.select().from(credentials).where(eq(credentials.recordId, 'cred-m6'))
    assert.equal(mirrored.lastOutboxId, 10, 'the upsert landed before the failure')
    assert.equal(await consumer.readCursor(), 9, 'the cursor stayed behind the failed row')
    assert.equal((await ours()).length, 0)

    assert.equal(await consumer.runOnce(), 2)
    const deliveries = await ours()
    assert.deepEqual(deliveries.map((d) => (JSON.parse(d.body) as { data: { state: string } }).data.state), ['offer-sent', 'request-received'], 'the failed row was finished, and each row enqueued once')
    assert.deepEqual(gateCalls, ['cred-m6:offer-sent', 'cred-m6:offer-sent', 'cred-m6:request-received'], 'the gate saw the retried row again')

    // A reset cursor replays both rows: the derived event ids drop the second enqueue.
    await db!.db.update(outboxCursor).set({ lastId: 9 })
    assert.equal(await consumer.runOnce(), 2)
    assert.equal((await ours()).length, 2)
  })

  it('keeps the mirrored definition id and disclosed values when the agent has purged the stored messages', async () => {
    await db!.db.insert(tenants).values({ name: 'Purge', agentTenantId: 'agent-tenant-purge', status: 'ready' })
    await db!.db.update(outboxCursor).set({ lastId: 19 })
    const mine = { tenantId: 'agent-tenant-purge' }
    // After the purge the agent still has the exchange records, but nothing that came from the messages.
    let purged = false
    const agent = fakeAgent({
      getCredential: async () => ({ id: 'cred-p', state: 'abandoned', threadId: 'thread-cred-p', connectionId: 'conn-1', errorMessage: 'holder gone', credentialDefinitionId: purged ? null : 'ABC:3:CL:12:default', attributes: { name: 'Ada' } }),
      getProof: async () => ({ id: 'proof-p', state: 'done', threadId: 'thread-proof-p', connectionId: 'conn-1', isVerified: true, errorMessage: null, disclosed: (purged ? {} : { employee: { name: 'Ada' } }) as Record<string, Record<string, string>> }),
    })
    agent.outbox.push(row(20, 'credential', 'cred-p', 'offer-sent', null, mine), row(21, 'credential', 'cred-p', 'abandoned', 'offer-sent', mine), row(22, 'proof', 'proof-p', 'done', 'presentation-received', { ...mine, payload: { connectionId: 'conn-1', isVerified: true } }))
    const consumer = createOutboxConsumer({ db: db!.db, agent: agent.client, logger: silentLogger, endpoints: endpointLookup(db!.db), batch: 10 })
    assert.equal(await consumer.runOnce(), 3)

    // The last row of each record applies again when the cursor is behind the mirror (a restored database).
    purged = true
    await db!.db.update(outboxCursor).set({ lastId: 20 })
    assert.equal(await consumer.runOnce(), 2)
    const [cred] = await db!.db.select().from(credentials).where(eq(credentials.recordId, 'cred-p'))
    assert.equal(cred.credentialDefinitionId, 'ABC:3:CL:12:default')
    assert.equal(cred.errorMessage, 'holder gone')
    const [proof] = await db!.db.select().from(proofs).where(eq(proofs.recordId, 'proof-p'))
    assert.deepEqual(proof.disclosed, { employee: { name: 'Ada' } })
  })

  // --- implement/54: rows arrive as soon as they are written ---
  async function readyTenant(agentTenantId: string) {
    const [tenant] = await db!.db.insert(tenants).values({ name: agentTenantId, agentTenantId, status: 'ready' }).returning()
    await db!.db.insert(webhookEndpoints).values({ tenantId: tenant.id, url: 'https://customer.test/hook', secret: 's', events: null })
    return tenant.id
  }
  const bodiesOf = async (recordId: string) => (await db!.db.select().from(webhookDeliveries).where(eq(webhookDeliveries.recordId, recordId)).orderBy(webhookDeliveries.id)).map((d) => JSON.parse(d.body) as { data: Record<string, unknown> })

  it("a new request's first event waits for the platform's own record of it", async () => {
    const tenantId = await readyTenant('agent-tenant-late')
    const agent = fakeAgent()
    agent.outbox.push(row(1001, 'proof', 'proof-late', 'request-sent', null, { tenantId: 'agent-tenant-late' }))
    let told = 0
    const consumer = createOutboxConsumer({ db: db!.db, agent: agent.client, logger: silentLogger, endpoints: endpointLookup(db!.db), onEnqueued: () => (told += 1) })
    const templateId = randomUUID()
    const run = consumer.runOnce()
    await sleep(300)
    assert.equal((await bodiesOf('proof-late')).length, 0, 'nothing is sent while the record is missing')
    await db!.db.insert(proofs).values({ tenantId, recordId: 'proof-late', connectionId: 'conn-1', state: 'request-sent', templateId })
    await run
    const [first] = await bodiesOf('proof-late')
    assert.equal(first.data.templateId, templateId)
    assert.equal(told, 1)
  })

  it('applies the row anyway when the record never comes, and does not hold up a backlog', async () => {
    await readyTenant('agent-tenant-never')
    const mine = { tenantId: 'agent-tenant-never' }
    const agent = fakeAgent()
    const consumer = createOutboxConsumer({ db: db!.db, agent: agent.client, logger: silentLogger, endpoints: endpointLookup(db!.db) })
    agent.outbox.push(row(1101, 'proof', 'proof-never', 'request-sent', null, mine))
    const young = Date.now()
    await consumer.runOnce()
    assert.ok(Date.now() - young >= 1_800, 'a young row waits')
    assert.equal((await bodiesOf('proof-never')).length, 1)
    const old = { ...mine, createdAt: new Date(Date.now() - 60_000).toISOString() }
    for (let n = 0; n < 20; n += 1) agent.outbox.push(row(1110 + n, 'credential', `cred-old-${n}`, 'offer-sent', null, old))
    const backlog = Date.now()
    assert.equal(await consumer.runOnce(), 20)
    assert.ok(Date.now() - backlog < 1_500, 'old rows do not wait')
  })

  it('asks again at once after rows, and paces itself against an agent that does not hold the read open', async () => {
    await readyTenant('agent-tenant-loop')
    const agent = fakeAgent()
    const consumer = createOutboxConsumer({ db: db!.db, agent: agent.client, logger: silentLogger, endpoints: endpointLookup(db!.db) })
    const stop = consumer.start(200)
    await sleep(1_050)
    const idleReads = agent.calls.filter((c) => c.method === 'readOutbox')
    assert.ok(idleReads.length >= 4 && idleReads.length <= 7, `${idleReads.length} reads in a second of 200 ms polls`)
    assert.equal(idleReads[0].args[2], 200, 'the wait is passed on')
    await stop()
    const after = agent.calls.length
    await sleep(300)
    assert.equal(agent.calls.length, after, 'nothing is read after stop')
  })
})
