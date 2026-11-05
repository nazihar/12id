/**
 * Customer-facing shapes of the mirror rows. Shared by the REST routes (response schemas) and
 * the webhook payloads, so a customer sees one representation everywhere.
 */
import { z } from 'zod'

import { type Gate, biometricView, toBiometricView } from './biometric/gate.ts'
import { type ConditionOutcome, conditionOutcome } from './biometric/policy.ts'
import type { connections, credentials, proofs, wallets } from './db/schema.ts'

export const connectionView = z.object({
  id: z.string(),
  state: z.string(),
  invitationId: z.string().nullable(),
  theirLabel: z.string().nullable(),
  externalId: z.string().nullable(),
  /** When the personal data was erased, on request or by the retention period; null = not erased (Phase 7 H1). */
  erasedAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
})
export type ConnectionView = z.infer<typeof connectionView>

export const REVOCATION_VIEW_STATUSES = ['active', 'suspending', 'suspended', 'reinstating', 'revoking', 'revoked'] as const

/**
 * Revocation of an issued credential (implement/32). `status` is what verifiers see, or the change on its way to the
 * ledger (`suspending`, `reinstating`, `revoking`); `changedAt` is the ledger time of the last change written.
 */
export const revocationView = z.object({
  status: z.enum(REVOCATION_VIEW_STATUSES),
  changedAt: z.iso.datetime().nullable(),
  reason: z.string().nullable(),
})
export type RevocationView = z.infer<typeof revocationView>

const PENDING_STATUS = { active: 'reinstating', suspended: 'suspending', revoked: 'revoking' } as const

/** null for a credential that is not revocable or not issued (yet). */
export function toRevocationView(row: typeof credentials.$inferSelect): RevocationView | null {
  if (!row.revocation || !['credential-issued', 'done'].includes(row.state)) return null
  return {
    status: row.revocationPending ? PENDING_STATUS[row.revocationPending] : row.revocation,
    changedAt: row.revocationChangedAt ? row.revocationChangedAt.toISOString() : null,
    reason: row.revocationReason,
  }
}

export const credentialView = z.object({
  id: z.string(),
  state: z.string(),
  connectionId: z.string().nullable(),
  threadId: z.string().nullable(),
  externalId: z.string().nullable(),
  credentialDefinitionId: z.string().nullable(),
  attributes: z.record(z.string(), z.string()).nullable(),
  errorMessage: z.string().nullable(),
  /** null when the exchange is not biometric-gated (Phase 6). */
  biometric: biometricView,
  /** null when the credential is not revocable or not issued yet (implement/32). */
  revocation: revocationView.nullable(),
  /** When the personal data was erased, on request or by the retention period; null = not erased (Phase 7 H1). */
  erasedAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
})
export type CredentialView = z.infer<typeof credentialView>

/** A conditional rule's decision without the numbers the customer sent, so lists and webhooks carry no business data. */
const conditionView = conditionOutcome.extend({ conditions: z.array(conditionOutcome.shape.conditions.element.omit({ input: true })) })

function toConditionView(outcome: ConditionOutcome | null): z.infer<typeof conditionView> | null {
  if (!outcome) return null
  return { match: outcome.match, required: outcome.required, conditions: outcome.conditions.map(({ input: _input, ...rest }) => rest) }
}

export const proofView = z.object({
  id: z.string(),
  state: z.string(),
  connectionId: z.string().nullable(),
  threadId: z.string().nullable(),
  externalId: z.string().nullable(),
  templateId: z.string().nullable(),
  verified: z.boolean().nullable(),
  disclosed: z.record(z.string(), z.record(z.string(), z.string())).nullable(),
  errorMessage: z.string().nullable(),
  /** null when not gated. While a gate has not passed, `verified` and `disclosed` stay null. */
  biometric: biometricView,
  /**
   * What the template's conditional rule decided: the rule and whether a check was required. null
   * when the template has no rule. The numbers sent are only in the biometric log.
   */
  biometricCondition: conditionView.nullable(),
  /** When the personal data was erased, on request or by the retention period; null = not erased (Phase 7 H1). */
  erasedAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
})
export type ProofView = z.infer<typeof proofView>

export const walletView = z.object({
  id: z.string(),
  externalId: z.string().nullable(),
  hasMediatorInvitation: z.boolean(),
  lastSyncRequestedAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
  /** First time the platform saw the wallet's mediator connection; null = not (yet) connected. */
  connectedAt: z.iso.datetime().nullable(),
  revokedAt: z.iso.datetime().nullable(),
  /** null when revoked by the customer; `never_connected` when the platform revoked it after 7 days without a connection. */
  revokedReason: z.string().nullable(),
})

const iso = (d: Date) => d.toISOString()

export function toConnectionView(row: typeof connections.$inferSelect): ConnectionView {
  return { id: row.recordId, state: row.state, invitationId: row.invitationId, theirLabel: row.theirLabel, externalId: row.externalId, erasedAt: row.erasedAt ? iso(row.erasedAt) : null, createdAt: iso(row.createdAt), updatedAt: iso(row.updatedAt) }
}

export function toCredentialView(row: typeof credentials.$inferSelect, gate?: Gate | null): CredentialView {
  return {
    id: row.recordId,
    state: row.state,
    connectionId: row.connectionId,
    threadId: row.threadId,
    externalId: row.externalId,
    credentialDefinitionId: row.credentialDefinitionId,
    attributes: row.attributes,
    errorMessage: row.errorMessage,
    biometric: toBiometricView(gate),
    revocation: toRevocationView(row),
    erasedAt: row.erasedAt ? iso(row.erasedAt) : null,
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
  }
}

export function toProofView(row: typeof proofs.$inferSelect, gate?: Gate | null): ProofView {
  const withheld = !!gate && gate.status !== 'passed'
  return {
    id: row.recordId,
    state: row.state,
    connectionId: row.connectionId,
    threadId: row.threadId,
    externalId: row.externalId,
    templateId: row.templateId,
    verified: withheld ? null : row.verified,
    disclosed: withheld ? null : row.disclosed,
    errorMessage: row.errorMessage,
    biometric: toBiometricView(gate),
    biometricCondition: toConditionView(row.biometricCondition),
    erasedAt: row.erasedAt ? iso(row.erasedAt) : null,
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
  }
}

export function toWalletView(row: typeof wallets.$inferSelect): z.infer<typeof walletView> {
  return {
    id: row.id,
    externalId: row.externalId,
    hasMediatorInvitation: row.mediatorOobId !== null,
    lastSyncRequestedAt: row.lastSyncRequestedAt ? iso(row.lastSyncRequestedAt) : null,
    createdAt: iso(row.createdAt),
    connectedAt: row.connectedAt ? iso(row.connectedAt) : null,
    revokedAt: row.revokedAt ? iso(row.revokedAt) : null,
    revokedReason: row.revokedReason,
  }
}

/**
 * When a credential stops being accepted: the end of its mandatory `expiresOn` day (YYYYMMDD, UTC, §5.2),
 * i.e. the next midnight UTC, or null when the attribute is missing or not a date. Stored on its own
 * (`credentials.expires_at`) so it survives erasure.
 */
export function expiryOf(attributes: Record<string, string> | null | undefined): Date | null {
  const value = attributes?.expiresOn
  if (!value || !/^[0-9]{8}$/.test(value)) return null
  const [year, month, day] = [Number(value.slice(0, 4)), Number(value.slice(4, 6)), Number(value.slice(6, 8))]
  const start = new Date(Date.UTC(year, month - 1, day))
  if (start.getUTCFullYear() !== year || start.getUTCMonth() !== month - 1 || start.getUTCDate() !== day) return null
  return new Date(Date.UTC(year, month - 1, day + 1))
}
