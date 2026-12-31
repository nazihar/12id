/**
 * Revocation (implement/32 R2): the state rules and the status-list difference (pure), then requests and slot
 * allocation against a real Postgres (TEST_DATABASE_URL, default the Phase 2 local Docker Postgres; skipped when
 * unreachable). The ledger side is covered by scripts/dev-revocation-check.ts against a local ledger.
 */
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'

import { and, eq, inArray } from 'drizzle-orm'
import pino from 'pino'

import { createDatabase } from '../src/db/client.ts'
import { ensureDatabase, runMigrations } from '../src/db/migrate.ts'
import { ledgerObjects, outbox, revocationAllocations, revocationRegistries, tenants } from '../src/db/schema.ts'
import { RevocationError, getRevocation, nextStatus, requestRevocationChange } from '../src/revocation/changes.ts'
import { definitionsWithoutRegistry, hasRegistryWithRoom, slotAllocator } from '../src/revocation/registries.ts'
import { statusListChange } from '../src/revocation/worker.ts'

describe('nextStatus', () => {
  it('suspends, reinstates and revokes; revocation is final', () => {
    assert.deepEqual(nextStatus('active', 'suspend'), { status: 'suspended' })
    assert.deepEqual(nextStatus('suspended', 'reinstate'), { status: 'active' })
    assert.deepEqual(nextStatus('active', 'revoke'), { status: 'revoked' })
    assert.deepEqual(nextStatus('suspended', 'revoke'), { status: 'revoked' })
    assert.deepEqual(nextStatus('revoked', 'revoke'), { status: 'revoked' })
    assert.ok('refused' in nextStatus('revoked', 'reinstate'))
    assert.ok('refused' in nextStatus('revoked', 'suspend'))
  })

  it('asking for the current state is not an error', () => {
    assert.deepEqual(nextStatus('active', 'reinstate'), { status: 'active' })
    assert.deepEqual(nextStatus('suspended', 'suspend'), { status: 'suspended' })
  })
})

describe('statusListChange', () => {
  // Index 0 is never used; `1` means revoked.
  const list = [0, 0, 1, 0, 1, 0]

  it('writes only what differs from the ledger', () => {
    assert.deepEqual(
      statusListChange(
        [
          { index: 1, status: 'suspended' },
          { index: 2, status: 'active' },
          { index: 3, status: 'active' },
          { index: 4, status: 'revoked' },
          { index: 5, status: 'revoked' },
        ],
        list,
        6
      ),
      { revoked: [1, 5], issued: [2] }
    )
  })

  it('writes nothing when the ledger already shows it (a run repeated after a crash)', () => {
    assert.deepEqual(statusListChange([{ index: 2, status: 'revoked' }, { index: 3, status: 'active' }], list, 6), { revoked: [], issued: [] })
  })

  it('refuses indexes anoncreds would silently drop', () => {
    assert.throws(() => statusListChange([{ index: 6, status: 'revoked' }], list, 6), /outside the registry/)
    assert.throws(() => statusListChange([{ index: 0, status: 'revoked' }], list, 6), /outside the registry/)
  })
})

// Its own database: test files run in parallel and the catalogue test empties ledger_objects.
const url = process.env.TEST_REVOCATION_DATABASE_URL ?? 'postgresql://postgres:spike-only@127.0.0.1:55432/agent_service_revocation_test'

async function connect() {
  try {
    await ensureDatabase(url)
    await runMigrations(url)
    return createDatabase(url)
  } catch {
    return null
  }
}

const database = await connect()
const logger = pino({ level: 'silent' })

describe('revocation against Postgres', { skip: database ? false : 'no test database' }, () => {
  const TENANT = 'rev-tenant'
  let credDefId = ''
  let otherCredDefId = ''

  before(async () => {
    const { db } = database!
    await db.delete(outbox)
    await db.delete(revocationAllocations)
    await db.delete(revocationRegistries)
    await db.delete(ledgerObjects)
    await db.delete(tenants).catch(() => undefined)
    await db.insert(tenants).values({ id: TENANT, label: 'Bank', status: 'ready', did: 'did:indy:test:Nym1111111111111111111', nym: 'Nym1111111111111111111' })
    const [revocable, old] = await db
      .insert(ledgerObjects)
      .values([
        { tenantId: TENANT, kind: 'credential_definition', name: 'account', version: '1.0', tag: 'revocable', status: 'published', unqualifiedId: 'Nym1111111111111111111:3:CL:8:revocable', revocable: true },
        { tenantId: TENANT, kind: 'credential_definition', name: 'account', version: '1.0', tag: 'default', status: 'published', unqualifiedId: 'Nym1111111111111111111:3:CL:8:default', revocable: false },
      ])
      .returning()
    credDefId = revocable!.id
    otherCredDefId = old!.id
  })

  after(async () => {
    await database?.pool.end()
  })

  // A registry of 5 slots issues indexes 1 to 4.
  const registry = (tag: string, status: 'active' | 'pending', nextIndex = 1) => ({
    tenantId: TENANT,
    credentialDefinitionObjectId: credDefId,
    tag,
    size: 5,
    status,
    nextIndex,
    qualifiedId: `did:indy:test:Nym1111111111111111111/anoncreds/v0/REV_REG_DEF/8/revocable/${tag}`,
    unqualifiedId: `Nym1111111111111111111:4:Nym1111111111111111111:3:CL:8:revocable:CL_ACCUM:${tag}`,
  })

  it('hands out indexes 1 to size - 1, the same slot again for the same exchange, then moves on', async () => {
    const { db } = database!
    const [first] = await db.insert(revocationRegistries).values(registry('1', 'active')).returning()
    // A second active registry that is the next in line: the allocator must not try to create one meanwhile.
    await db.insert(revocationRegistries).values(registry('2', 'active'))
    assert.equal(await hasRegistryWithRoom(db, credDefId), true)

    // ensureRegistry would need an agent; with two registries there is room, so it is never reached.
    const allocate = slotAllocator({ agent: {} as never, db, endorser: {} as never, endorserDid: 'x', logger, registrySize: 5 })
    const wire = 'Nym1111111111111111111:3:CL:8:revocable'
    const slots = []
    for (let i = 1; i <= 4; i++) slots.push(await allocate({ tenantId: TENANT, credentialDefinitionId: wire, credentialExchangeId: `ex-${i}` }))
    assert.deepEqual(slots.map((s) => s?.index), [1, 2, 3, 4])
    assert.ok(slots.every((s) => s?.revocationRegistryId.endsWith(':1')))
    assert.deepEqual(await allocate({ tenantId: TENANT, credentialDefinitionId: wire, credentialExchangeId: 'ex-2' }), slots[1], 'idempotent per exchange')

    const [full] = await db.select().from(revocationRegistries).where(eq(revocationRegistries.id, first!.id))
    assert.equal(full!.status, 'full', 'the registry that handed out index size - 1 is full')
    const next = await allocate({ tenantId: TENANT, credentialDefinitionId: wire, credentialExchangeId: 'ex-5' })
    assert.equal(next?.index, 1)
    assert.ok(next?.revocationRegistryId.endsWith(':2'))

    assert.equal(await allocate({ tenantId: TENANT, credentialDefinitionId: 'Nym1111111111111111111:3:CL:8:default', credentialExchangeId: 'ex-old' }), null, 'a non-revocable cred def gets no slot')
    void otherCredDefId
  })

  it('finds the revocable cred defs that cannot issue, as after a restore', async () => {
    const { db } = database!
    const ids = async () => (await definitionsWithoutRegistry(db)).filter((d) => d.tenantId === TENANT).map((d) => d.id)
    assert.deepEqual(await ids(), [], 'one registry still has room; the one that is not revocable needs none')
    // What dr-rebuild.sh does after restoring the database.
    const retired = await db.update(revocationRegistries).set({ status: 'full' }).where(and(eq(revocationRegistries.tenantId, TENANT), eq(revocationRegistries.status, 'active'))).returning()
    assert.deepEqual(await ids(), [credDefId])
    await db.update(revocationRegistries).set({ status: 'active' }).where(inArray(revocationRegistries.id, retired.map((r) => r.id)))
  })

  it('records requests, keeps them pending for the worker, and refuses anything out of revoked', async () => {
    const { db } = database!
    const suspended = await requestRevocationChange(db, TENANT, 'ex-1', 'suspend')
    assert.equal(suspended.status, 'suspended')
    assert.equal(suspended.ledgerStatus, 'active')
    assert.equal(suspended.pending, true)

    const again = await requestRevocationChange(db, TENANT, 'ex-1', 'suspend')
    assert.equal(again.status, 'suspended', 'idempotent')

    const undone = await requestRevocationChange(db, TENANT, 'ex-1', 'reinstate')
    assert.equal(undone.status, 'active')
    assert.equal(undone.pending, true, 'still reported by the worker, though the ledger needs no write')

    await requestRevocationChange(db, TENANT, 'ex-3', 'revoke')
    await assert.rejects(requestRevocationChange(db, TENANT, 'ex-3', 'reinstate'), (error: unknown) => error instanceof RevocationError && error.status === 409)
    await assert.rejects(getRevocation(db, TENANT, 'no-such-exchange'), (error: unknown) => error instanceof RevocationError && error.status === 404)
  })
})
