/**
 * The outbox feed as the platform reads it (implement/54), against a real Postgres (skipped without one):
 * a read stays open until there is a row, and no row is ever skipped although nothing is held back.
 */
import assert from 'node:assert/strict'
import { after, beforeEach, describe, it } from 'node:test'

import Fastify from 'fastify'
import { serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod'

import { type Database, createDatabase } from '../src/db/client.ts'
import { ensureDatabase, runMigrations } from '../src/db/migrate.ts'
import { outbox } from '../src/db/schema.ts'
import { insertOutboxRow } from '../src/events/outbox-writer.ts'
import { type OutboxRowView, outboxRoutes } from '../src/http/outbox-routes.ts'

const url = (process.env.TEST_DATABASE_URL ?? 'postgresql://postgres:spike-only@127.0.0.1:55432/agent_service_test').replace(/\/[^/]+$/, '/agent_service_feed_test')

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
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const row = (recordId: string) => ({ tenantId: 't1', recordType: 'proof' as const, recordId, state: 'done', payload: {} })

async function feed(settleMs?: number, db = database!.db) {
  const app = Fastify()
  app.setValidatorCompiler(validatorCompiler)
  app.setSerializerCompiler(serializerCompiler)
  await app.register(outboxRoutes({ db, settleMs }))
  return async (afterId: number, waitMs: number, limit = 200) => {
    const response = await app.inject({ url: `/outbox?afterId=${afterId}&limit=${limit}&waitMs=${waitMs}` })
    assert.equal(response.statusCode, 200, response.body)
    return (response.json() as { rows: OutboxRowView[] }).rows
  }
}

describe('outbox feed', { skip: database ? false : 'no test database' }, () => {
  beforeEach(async () => {
    await database!.db.delete(outbox)
  })
  after(async () => {
    await database?.pool.end()
  })

  it('answers as soon as a row is written, and empty when the wait is over', async () => {
    const read = await feed()
    const started = Date.now()
    const open = read(0, 3_000)
    await sleep(200)
    await insertOutboxRow(database!.db, row('a'))
    assert.deepEqual((await open).map((r) => r.recordId), ['a'])
    assert.ok(Date.now() - started < 1_000, 'it did not wait for the full time')

    const [{ id }] = await read(0, 0)
    const empty = Date.now()
    assert.deepEqual(await read(id, 300), [])
    assert.ok(Date.now() - empty >= 290)
  })

  it('finds a row whose signal was missed when the wait is over', async () => {
    const read = await feed()
    const open = read(0, 400)
    await sleep(50)
    await database!.db.insert(outbox).values(row('silent')) // another process: no signal here
    assert.deepEqual((await open).map((r) => r.recordId), ['silent'])
  })

  it("a row in a caller's transaction appears when that commits, not before", async () => {
    const read = await feed()
    const open = read(0, 500)
    await database!.db.transaction(async (tx) => {
      await insertOutboxRow(tx as unknown as Database, row('inner'))
      await sleep(150)
    })
    assert.deepEqual((await open).map((r) => r.recordId), ['inner'])
  })

  it('OUTBOX_SETTLE_MS still holds young rows back', async () => {
    const read = await feed(500)
    await insertOutboxRow(database!.db, row('held'))
    assert.deepEqual(await read(0, 0), [])
    await sleep(600)
    assert.equal((await read(0, 0)).length, 1)
  })

  // Without the lock in insertOutboxRow this test fails: rows are skipped.
  it('many writers at once: a reader that never waits sees every row once, in order', async () => {
    // Its own connections: behind the writers' pool it would hardly ever read while they write.
    const reading = createDatabase(url)
    const read = await feed(0, reading.db)
    const seen: string[] = []
    let cursor = 0
    let writing = true
    const reader = (async () => {
      for (;;) {
        const last = !writing
        const rows = await read(cursor, 20)
        for (const r of rows) {
          assert.ok(r.id > cursor)
          cursor = r.id
          seen.push(r.recordId)
        }
        if (last && rows.length === 0) return
      }
    })()
    const expected: string[] = []
    // A third of the writers sit in a longer transaction, with the row written early or late in it.
    await Promise.all(
      Array.from({ length: 9 }, async (_, w) => {
        for (let n = 0; n < 100; n += 1) {
          const id = `w${w}-${n}`
          expected.push(id)
          if (w % 3 === 0) {
            await database!.db.transaction(async (tx) => {
              await insertOutboxRow(tx as unknown as Database, row(id))
              await sleep(n % 6)
            })
          } else await insertOutboxRow(database!.db, row(id))
        }
      })
    )
    writing = false
    await reader
    await reading.pool.end()
    assert.equal(seen.length, 900)
    assert.deepEqual([...seen].sort(), [...expected].sort())
  })
})
