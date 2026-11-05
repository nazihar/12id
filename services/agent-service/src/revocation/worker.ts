/**
 * Writes queued revocation changes to the ledger (implement/32 R2).
 *
 * Per registry with pending changes, one run: read the status list from the ledger, compare it with what the
 * platform asked for, and write the difference as ONE entry, signed by the tenant alone (a later entry is a ledger
 * EDIT the owner may write, 33 R0). Then mark the changes written and put one `revocation` row per credential in the
 * outbox. Comparing with the ledger makes a run safe to repeat: after a crash between the write and the marking, the
 * next run finds nothing to write and only marks.
 *
 * One run per registry at a time keeps the ledger's prevAccum chain in order; a burst becomes one entry.
 */
import { and, eq, isNotNull, sql } from 'drizzle-orm'
import type { Logger as PinoLogger } from 'pino'

import type { RootAgent } from '../agent/root-agent.ts'
import type { Database } from '../db/client.ts'
import { type RevocationStatus, revocationAllocations, revocationRegistries, tenants } from '../db/schema.ts'
import { insertOutboxRow } from '../events/outbox-writer.ts'

export interface PendingChange {
  index: number
  status: RevocationStatus
}

/**
 * The entry that brings the ledger's list (`1` = revoked, by index) to what is asked. Indexes outside 1..size-1
 * are refused: anoncreds would silently drop them (33).
 */
export function statusListChange(pending: PendingChange[], revocationList: number[], size: number): { revoked: number[]; issued: number[] } {
  const revoked: number[] = []
  const issued: number[] = []
  for (const change of pending) {
    if (change.index < 1 || change.index >= size) throw new Error(`index ${change.index} is outside the registry (1 to ${size - 1})`)
    const wantRevoked = change.status !== 'active'
    const isRevoked = revocationList[change.index] === 1
    if (wantRevoked && !isRevoked) revoked.push(change.index)
    if (!wantRevoked && isRevoked) issued.push(change.index)
  }
  return { revoked: revoked.sort((a, b) => a - b), issued: issued.sort((a, b) => a - b) }
}

/** One registry's pending changes: write, mark, report. Returns how many credentials it settled. */
export async function processRegistry(agent: RootAgent, db: Database, registryId: string, logger: PinoLogger): Promise<number> {
  const [registry] = await db.select().from(revocationRegistries).where(eq(revocationRegistries.id, registryId))
  if (!registry?.qualifiedId || !registry.unqualifiedId) throw new Error(`registry ${registryId} is not on the ledger`)
  const [tenant] = await db.select({ did: tenants.did }).from(tenants).where(eq(tenants.id, registry.tenantId))
  if (!tenant?.did) throw new Error(`tenant ${registry.tenantId} has no DID`)
  const pending = await db
    .select()
    .from(revocationAllocations)
    .where(and(eq(revocationAllocations.registryId, registryId), isNotNull(revocationAllocations.pendingSince)))
  if (pending.length === 0) return 0

  const qualifiedId = registry.qualifiedId
  const did = tenant.did
  const timestamp = await agent.modules.tenants.withTenantAgent({ tenantId: registry.tenantId }, async (t) => {
    const current = await t.modules.anoncreds.getRevocationStatusList(qualifiedId, Math.floor(Date.now() / 1000), { useCache: false })
    if (!current.revocationStatusList) throw new Error(`status list of ${qualifiedId} does not resolve: ${current.resolutionMetadata.message ?? current.resolutionMetadata.error}`)
    const change = statusListChange(pending, current.revocationStatusList.revocationList, registry.size)
    if (change.revoked.length === 0 && change.issued.length === 0) return current.revocationStatusList.timestamp
    const written = await t.modules.anoncreds.updateRevocationStatusList({
      revocationStatusList: { revocationRegistryDefinitionId: qualifiedId, revokedCredentialIndexes: change.revoked, issuedCredentialIndexes: change.issued },
      // The tenant signs alone: no endorser field, no endorser signature (33 R0).
      options: { endorserMode: 'internal', endorserDid: did },
    })
    const state = written.revocationStatusListState
    if (state.state !== 'finished') throw new Error(`status-list entry failed: ${(state as { reason?: string }).reason ?? state.state}`)
    logger.info({ tenantId: registry.tenantId, registry: registry.unqualifiedId, revoked: change.revoked.length, issued: change.issued.length, ledgerTimestamp: state.revocationStatusList.timestamp }, 'revocation entry written')
    return state.revocationStatusList.timestamp
  })

  let settled = 0
  for (const allocation of pending) {
    await db.transaction(async (tx) => {
      // Only if nothing changed since it was read; a newer request stays pending for the next run.
      const [marked] = await tx
        .update(revocationAllocations)
        .set({ ledgerStatus: allocation.status, ledgerTimestamp: timestamp, pendingSince: null, updatedAt: new Date() })
        .where(
          and(
            eq(revocationAllocations.tenantId, allocation.tenantId),
            eq(revocationAllocations.credentialExchangeId, allocation.credentialExchangeId),
            eq(revocationAllocations.status, allocation.status),
            eq(revocationAllocations.pendingSince, allocation.pendingSince!)
          )
        )
        .returning({ id: revocationAllocations.credentialExchangeId })
      if (!marked) return
      await insertOutboxRow(tx as unknown as Database, {
        tenantId: allocation.tenantId,
        recordType: 'revocation',
        recordId: allocation.credentialExchangeId,
        state: allocation.status,
        previousState: allocation.ledgerStatus,
        payload: { revocationRegistryId: registry.unqualifiedId, index: allocation.index, ledgerTimestamp: timestamp },
      })
      settled++
    })
  }
  return settled
}

/** Every registry with pending changes, one after another. A failing registry is retried on the next run. */
export async function processPendingRevocations(agent: RootAgent, db: Database, logger: PinoLogger, stopped: () => boolean = () => false) {
  const registries = await db
    .selectDistinct({ registryId: revocationAllocations.registryId })
    .from(revocationAllocations)
    .where(sql`${revocationAllocations.pendingSince} is not null`)
  let settled = 0
  for (const { registryId } of registries) {
    if (stopped()) break
    try {
      settled += await processRegistry(agent, db, registryId, logger)
    } catch (error) {
      logger.error({ err: error, registryId }, 'revocation changes not written; retried on the next run')
    }
  }
  return settled
}

/** Runs `processPendingRevocations` every `intervalMs`, one run at a time. Returns a stop function. */
export function startRevocationWorker(agent: RootAgent, db: Database, options: { intervalMs: number }, logger: PinoLogger) {
  const log = logger.child({ component: 'revocation' })
  let stopped = false
  let running: Promise<unknown> | null = null
  const timer = setInterval(() => {
    if (running) return
    running = processPendingRevocations(agent, db, log, () => stopped)
      .catch((error: unknown) => log.error({ err: error }, 'revocation run failed'))
      .finally(() => {
        running = null
      })
  }, options.intervalMs)
  return async () => {
    stopped = true
    clearInterval(timer)
    await running
  }
}
