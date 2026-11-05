/**
 * Revoke, suspend and reinstate (implement/32). A request only records what the platform wants (`status`); the
 * worker (worker.ts) writes it to the ledger and reports back through the outbox once verifiers can see it.
 *
 *   active    --suspend-->   suspended   --reinstate-->  active
 *   active    --revoke-->    revoked     (final)
 *   suspended --revoke-->    revoked
 *
 * Asking for the state a credential is already in is not an error. Anything out of `revoked` is.
 */
import { and, eq } from 'drizzle-orm'

import type { Database } from '../db/client.ts'
import { type RevocationStatus, revocationAllocations, revocationRegistries } from '../db/schema.ts'

export const REVOCATION_OPS = ['revoke', 'suspend', 'reinstate'] as const
export type RevocationOp = (typeof REVOCATION_OPS)[number]

export class RevocationError extends Error {
  public readonly status: number

  public constructor(status: number, message: string) {
    super(message)
    this.name = 'RevocationError'
    this.status = status
  }
}

/** The status `op` leads to from `current`, or why it cannot. Pure, for the tests. */
export function nextStatus(current: RevocationStatus, op: RevocationOp): { status: RevocationStatus } | { refused: string } {
  if (current === 'revoked') return op === 'revoke' ? { status: 'revoked' } : { refused: 'the credential is revoked; revocation is final' }
  switch (op) {
    case 'revoke':
      return { status: 'revoked' }
    case 'suspend':
      return { status: 'suspended' }
    case 'reinstate':
      return { status: 'active' }
  }
}

export interface RevocationView {
  credentialExchangeId: string
  /** What the platform asked for. */
  status: RevocationStatus
  /** What verifiers see now; equal to `status` once the worker wrote it. */
  ledgerStatus: RevocationStatus
  pending: boolean
  /** Ledger time (epoch seconds) of the entry that last changed this credential. */
  ledgerTimestamp: number | null
  revocationRegistryId: string
  index: number
}

type AllocationRow = typeof revocationAllocations.$inferSelect

function toView(row: AllocationRow, revocationRegistryId: string): RevocationView {
  return {
    credentialExchangeId: row.credentialExchangeId,
    status: row.status,
    ledgerStatus: row.ledgerStatus,
    pending: row.pendingSince !== null,
    ledgerTimestamp: row.ledgerTimestamp,
    revocationRegistryId,
    index: row.index,
  }
}

async function load(db: Database, tenantId: string, credentialExchangeId: string, lock = false) {
  const query = db
    .select({ allocation: revocationAllocations, registryId: revocationRegistries.unqualifiedId })
    .from(revocationAllocations)
    .innerJoin(revocationRegistries, eq(revocationRegistries.id, revocationAllocations.registryId))
    .where(and(eq(revocationAllocations.tenantId, tenantId), eq(revocationAllocations.credentialExchangeId, credentialExchangeId)))
  const [row] = lock ? await query.for('update', { of: revocationAllocations }) : await query
  if (!row) throw new RevocationError(404, `credential exchange ${credentialExchangeId} has no revocable credential (not issued yet, or its definition is not revocable)`)
  return { allocation: row.allocation, registryId: row.registryId ?? '' }
}

export async function getRevocation(db: Database, tenantId: string, credentialExchangeId: string): Promise<RevocationView> {
  const { allocation, registryId } = await load(db, tenantId, credentialExchangeId)
  return toView(allocation, registryId)
}

export async function requestRevocationChange(db: Database, tenantId: string, credentialExchangeId: string, op: RevocationOp): Promise<RevocationView> {
  return db.transaction(async (tx) => {
    const { allocation, registryId } = await load(tx as unknown as Database, tenantId, credentialExchangeId, true)
    const next = nextStatus(allocation.status, op)
    if ('refused' in next) throw new RevocationError(409, next.refused)
    if (next.status === allocation.status) return toView(allocation, registryId)
    const [updated] = await tx
      .update(revocationAllocations)
      // Pending even when it is back to what the ledger shows (a suspend undone before it was written): the worker
      // then writes nothing but still reports the outcome, so the platform never waits for an event.
      .set({ status: next.status, pendingSince: new Date(), updatedAt: new Date() })
      .where(and(eq(revocationAllocations.tenantId, tenantId), eq(revocationAllocations.credentialExchangeId, credentialExchangeId)))
      .returning()
    return toView(updated!, registryId)
  })
}
