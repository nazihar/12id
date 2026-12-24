/**
 * Outbox feed for the platform API (Phase 3 P0). The consumer keeps its own cursor and polls
 * `id > afterId`; `ack` only records delivery for observability.
 *
 * With `waitMs` the request stays open until there is a row, at most that long (implement/54). The signal
 * comes from this process's own writes; the read at the end of the wait finds a row whose signal was missed.
 *
 * Ordering: the consumer moves past every id it reads, so a lower id must never become visible after a
 * higher one. events/outbox-writer.ts makes sure of that. `settleMs` holds back rows younger than that as
 * an extra margin; it is off by default and there to be switched on without a release.
 */
import { and, gt, lte, sql } from 'drizzle-orm'
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { z } from 'zod'

import type { Database } from '../db/client.ts'
import { OUTBOX_RECORD_TYPES, outbox } from '../db/schema.ts'
import { outboxSignal } from '../events/outbox-writer.ts'

export interface OutboxDeps {
  db: Database
  /** Rows younger than this are not served yet. Default 0 (OUTBOX_SETTLE_MS). */
  settleMs?: number
}

export const outboxRowView = z.object({
  id: z.number().int(),
  tenantId: z.string(),
  recordType: z.enum(OUTBOX_RECORD_TYPES),
  recordId: z.string(),
  threadId: z.string().nullable(),
  state: z.string(),
  previousState: z.string().nullable(),
  correlationId: z.string().nullable(),
  payload: z.record(z.string(), z.unknown()),
  createdAt: z.date(),
})
export type OutboxRowView = z.infer<typeof outboxRowView>

/** Resolves at the next outbox write, or after `ms`. Listens from the call on; `cancel` ends it early. */
function nextWrite(ms: number) {
  let cancel = () => {}
  const written = new Promise<void>((resolve) => {
    cancel = () => {
      clearTimeout(timer)
      outboxSignal.off('written', cancel)
      resolve()
    }
    const timer = setTimeout(() => cancel(), ms)
    outboxSignal.once('written', cancel)
  })
  return { written, cancel }
}

export const outboxRoutes = (deps: OutboxDeps): FastifyPluginAsyncZod => async (app) => {
  const settleMs = deps.settleMs ?? 0

  app.get(
    '/outbox',
    { schema: { querystring: z.object({ afterId: z.coerce.number().int().min(0).default(0), limit: z.coerce.number().int().min(1).max(500).default(100), waitMs: z.coerce.number().int().min(0).max(10_000).default(0) }), response: { 200: z.object({ rows: z.array(outboxRowView) }) } } },
    async (request) => {
      const { afterId, limit, waitMs } = request.query
      const deadline = Date.now() + waitMs
      for (;;) {
        // Listening before the read: a row written in between is not missed.
        const left = deadline - Date.now()
        const next = left > 0 ? nextWrite(left) : undefined
        try {
          const rows = await deps.db
            .select()
            .from(outbox)
            .where(and(gt(outbox.id, afterId), settleMs > 0 ? lte(outbox.createdAt, new Date(Date.now() - settleMs)) : undefined))
            .orderBy(outbox.id)
            .limit(limit)
          if (rows.length > 0 || !next) return { rows }
          await next.written
        } finally {
          next?.cancel()
        }
      }
    }
  )

  app.post('/outbox/ack', { schema: { body: z.object({ upToId: z.number().int().min(0) }), response: { 200: z.object({ acknowledged: z.number().int() }) } } }, async (request) => {
    const result = await deps.db
      .update(outbox)
      .set({ deliveredAt: new Date() })
      .where(and(lte(outbox.id, request.body.upToId), sql`${outbox.deliveredAt} is null`))
    return { acknowledged: result.rowCount ?? 0 }
  })
}
