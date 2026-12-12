/**
 * Approval before a credential is issued (implement/36, MTB row 6.100).
 *
 * A credential definition switched on here (`credential_definition_issuance`) holds every offer of it: the
 * validated call is stored as a `credential.issue` change request and nothing reaches the phone. A console
 * person with "Approve credentials" approves it, and the offer is sent exactly as an unheld one is
 * (`sendOffer`, with the face check where the definition has one); or rejects it; or nobody decides and it
 * expires after 7 days; or the backend withdraws it.
 *
 * What is kept where:
 *   - `body` holds the call: the attribute values and the reference photo. It is personal data, so it is
 *     dropped the moment the request closes, whatever the outcome.
 *   - `payload` holds what the lists, filters and the webhook need, none of it personal data: the
 *     connection, the definition, `externalId`, and once sent the new exchange id.
 *
 * The backend hears each outcome through `credential.issuance_request_changed`. Events have ids derived from
 * the request and its status, so settling a request twice enqueues nothing new.
 */
import { createHash } from 'node:crypto'

import { type SQL, and, eq, inArray, isNotNull, sql } from 'drizzle-orm'
import { z } from 'zod'

import { type AgentClient, AgentError, type AgentLedgerObject } from './agent-client.ts'
import type { ChangeRequest } from './approvals/requests.ts'
import { REQUEST_TTL_MS } from './approvals/requests.ts'
import { effectivePolicy } from './biometric/gating.ts'
import type { BiometricClient } from './biometric-client.ts'
import type { Database } from './db/client.ts'
import { OPEN_CHANGE_REQUEST_STATUSES, apiKeys, changeRequests, credentialDefinitionIssuance, tenants } from './db/schema.ts'
import { PlatformError, notFound } from './http/errors.ts'
import type { OfferInput } from './http/routes/exchanges.ts'
import type { CredentialView } from './views.ts'
import { type EndpointLookup, enqueueEvent } from './webhooks/events.ts'

export const ISSUE_TYPE = 'credential.issue'

/** The statuses the bank sees. `applied` is shown as `approved`: approved and sent. */
export const ISSUANCE_STATUSES = ['pending', 'approved', 'rejected', 'cancelled', 'expired', 'failed'] as const
export type IssuanceStatus = (typeof ISSUANCE_STATUSES)[number]

/** What the lists, the filters and the webhook need; no personal data. */
export interface IssuancePayload {
  connectionId: string
  /** The catalogue id. */
  credentialDefinitionId: string
  /** The ledger id, as offers and credential views carry it. */
  ledgerCredentialDefinitionId: string | null
  schemaName: string
  schemaVersion: string
  tag: string
  externalId: string | null
  /** A reference photo waits with the request (for the definition's face check). */
  referenceImage: boolean
  /** The credential exchange, once approved and sent. */
  credentialId?: string | null
}

export interface IssuanceRequester {
  id: string
  label?: string
  /** A console role, or `api_key`. */
  role: string
}

export const issuanceRequestView = z.object({
  id: z.uuid(),
  status: z.enum(ISSUANCE_STATUSES),
  connectionId: z.string(),
  /** The ledger id, as in offers and credential views. */
  credentialDefinitionId: z.string().nullable(),
  schemaName: z.string(),
  schemaVersion: z.string(),
  externalId: z.string().nullable(),
  /** The credential exchange, once the request is approved and the offer sent. */
  credentialId: z.string().nullable(),
  /** Why it was rejected, or why the approved offer could not be sent. */
  reason: z.string().nullable(),
  /** Who made the offer: `API key "<label>"`, or the console person. */
  requestedByLabel: z.string().nullable(),
  requestedAt: z.iso.datetime(),
  decidedAt: z.iso.datetime().nullable(),
  /** A pending request expires here. */
  expiresAt: z.iso.datetime(),
})
export type IssuanceRequestView = z.infer<typeof issuanceRequestView>

/** `202` of `POST /v1/credentials/offer` when the definition needs approval. */
export const heldOfferView = z.object({ status: z.literal('awaiting-approval'), issuanceRequest: issuanceRequestView })

/** The console's view for the person who decides: the values to check, while the request is open. */
export const issuanceRequestDetailView = issuanceRequestView.extend({
  /** null once the request is closed: the values are dropped with it. */
  attributes: z.record(z.string(), z.string()).nullable(),
  /** A reference photo waits with the request; `…/photo` returns it while the request is open. */
  referenceImage: z.boolean(),
  /** The connection's label (the holder's name as the wallet gave it); null when unknown or erased. */
  connectionLabel: z.string().nullable(),
  requestedBy: z.string(),
  decidedByLabel: z.string().nullable(),
})
export type IssuanceRequestDetailView = z.infer<typeof issuanceRequestDetailView>

const payloadOf = (row: ChangeRequest) => (row.payload ?? {}) as unknown as IssuancePayload
const bodyOf = (row: ChangeRequest) => (row.body ?? null) as OfferInput | null
const statusOf = (status: ChangeRequest['status']): IssuanceStatus => (status === 'applied' ? 'approved' : status)

export function toIssuanceRequestView(row: ChangeRequest): IssuanceRequestView {
  const p = payloadOf(row)
  return {
    id: row.id,
    status: statusOf(row.status),
    connectionId: p.connectionId,
    credentialDefinitionId: p.ledgerCredentialDefinitionId,
    schemaName: p.schemaName,
    schemaVersion: p.schemaVersion,
    externalId: p.externalId,
    credentialId: p.credentialId ?? null,
    reason: row.status === 'rejected' ? row.decisionReason : row.status === 'failed' ? row.applyError : null,
    requestedByLabel: row.requestedByLabel,
    requestedAt: row.requestedAt.toISOString(),
    decidedAt: row.decidedAt?.toISOString() ?? null,
    expiresAt: row.expiresAt.toISOString(),
  }
}

export function toIssuanceRequestDetailView(row: ChangeRequest, connectionLabel: string | null = null): IssuanceRequestDetailView {
  const open = (OPEN_CHANGE_REQUEST_STATUSES as readonly string[]).includes(row.status)
  const body = open ? bodyOf(row) : null
  return {
    ...toIssuanceRequestView(row),
    attributes: body?.attributes ?? null,
    referenceImage: Boolean(body?.biometric?.referenceImage),
    connectionLabel,
    requestedBy: row.requestedBy,
    decidedByLabel: row.decidedByLabel,
  }
}

/** The event id for one outcome of one request: stable, so a repeat enqueues nothing (review M6). */
export function issuanceEventId(requestId: string, status: IssuanceStatus): string {
  const hash = createHash('sha1').update(`12id:issuance:${requestId}:${status}`).digest()
  hash[6] = (hash[6]! & 0x0f) | 0x50
  hash[8] = (hash[8]! & 0x3f) | 0x80
  const hex = hash.subarray(0, 16).toString('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

const EXPIRY_ATTRIBUTE = 'expiresOn'

function isCalendarDate(value: string): boolean {
  if (!/^\d{8}$/.test(value)) return false
  const [year, month, day] = [Number(value.slice(0, 4)), Number(value.slice(4, 6)), Number(value.slice(6, 8))]
  const date = new Date(Date.UTC(year, month - 1, day))
  return year >= 1000 && date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
}

const todayNumber = (now: Date) => now.getUTCFullYear() * 10_000 + (now.getUTCMonth() + 1) * 100 + now.getUTCDate()

/**
 * The checks agent-service makes when it sends an offer (`buildOfferAttributes`, the definition and schema
 * status), made before a request is stored, so a request that is approved later is not doomed. Same answers:
 * 400 for the values, 409 for a definition that cannot issue.
 */
export function assertOfferable(catalogue: AgentLedgerObject[], credDef: AgentLedgerObject, values: Record<string, string>, now = new Date()) {
  if (credDef.status !== 'published' || !credDef.unqualifiedId || !credDef.schemaObjectId) throw new PlatformError(409, 'exchange', `credential definition is ${credDef.status}, not published`)
  const schema = catalogue.find((o) => o.kind === 'schema' && o.id === credDef.schemaObjectId)
  if (!schema?.attributes) throw new PlatformError(409, 'exchange', 'the credential definition has no schema attributes')
  if (schema.status === 'deprecated') throw new PlatformError(409, 'exchange', 'schema version is deprecated for new offers')
  const expected = new Set(schema.attributes)
  const missing = schema.attributes.filter((name) => !(name in values))
  const unexpected = Object.keys(values).filter((name) => !expected.has(name))
  if (missing.length > 0) throw new PlatformError(400, 'bad_request', `missing attributes: ${missing.join(', ')}`)
  if (unexpected.length > 0) throw new PlatformError(400, 'bad_request', `attributes not in the schema: ${unexpected.join(', ')}`)
  const expiresOn = values[EXPIRY_ATTRIBUTE]
  if (expiresOn === undefined || !isCalendarDate(expiresOn)) throw new PlatformError(400, 'bad_request', `${EXPIRY_ATTRIBUTE} must be a date as YYYYMMDD, e.g. 20301231`)
  if (Number(expiresOn) < todayNumber(now)) throw new PlatformError(400, 'bad_request', `${EXPIRY_ATTRIBUTE} is in the past`)
}

export interface IssuanceDeps {
  db: Database
  agent: AgentClient
  biometric?: BiometricClient
  endpoints: EndpointLookup
  /** `sendOffer` from the exchange routes, injected so the two modules do not import each other. */
  send: (t: { id: string; agentTenantId: string }, credDef: AgentLedgerObject, input: OfferInput) => Promise<CredentialView>
  logger: { error: (obj: object, msg: string) => void; info: (obj: object, msg: string) => void }
}

export type IssuanceService = ReturnType<typeof createIssuance>

export function createIssuance(deps: IssuanceDeps) {
  const issueRows = (tenantId: string) => and(eq(changeRequests.tenantId, tenantId), eq(changeRequests.type, ISSUE_TYPE))

  async function notify(row: ChangeRequest) {
    if (!row.tenantId) return
    const status = statusOf(row.status)
    // `approved` is told once the offer is sent, with its exchange id.
    if (status === 'pending' || (status === 'approved' && row.status !== 'applied')) return
    await enqueueEvent(deps.db, deps.endpoints, row.tenantId, 'credential.issuance_request_changed', toIssuanceRequestView(row), issuanceEventId(row.id, status))
  }

  /** Whether offers of this definition (catalogue id) wait for approval. */
  async function required(tenantId: string, credentialDefinitionId: string): Promise<boolean> {
    const [row] = await deps.db
      .select({ required: credentialDefinitionIssuance.required })
      .from(credentialDefinitionIssuance)
      .where(and(eq(credentialDefinitionIssuance.tenantId, tenantId), eq(credentialDefinitionIssuance.credentialDefinitionId, credentialDefinitionId)))
    return row?.required === true
  }

  /** The definitions (catalogue ids) of one tenant that need approval. */
  async function requiredSet(tenantId: string): Promise<Set<string>> {
    const rows = await deps.db
      .select({ id: credentialDefinitionIssuance.credentialDefinitionId })
      .from(credentialDefinitionIssuance)
      .where(and(eq(credentialDefinitionIssuance.tenantId, tenantId), eq(credentialDefinitionIssuance.required, true)))
    return new Set(rows.map((r) => r.id))
  }

  async function setRequired(tenantId: string, credentialDefinitionId: string, value: boolean) {
    const values = { required: value, updatedAt: new Date() }
    await deps.db
      .insert(credentialDefinitionIssuance)
      .values({ tenantId, credentialDefinitionId, ...values })
      .onConflictDoUpdate({ target: [credentialDefinitionIssuance.tenantId, credentialDefinitionIssuance.credentialDefinitionId], set: values })
  }

  /** Validates an offer and stores it as a `credential.issue` request; returns the `202` answer. */
  async function hold(t: { id: string; agentTenantId: string }, credDef: AgentLedgerObject, input: OfferInput, requester: IssuanceRequester, now = new Date()) {
    assertOfferable(await deps.agent.listCatalogue(t.agentTenantId), credDef, input.attributes, now)
    const connection = await deps.agent.getConnection(t.agentTenantId, input.connectionId).catch((error: unknown) => {
      if (error instanceof AgentError && error.status === 404) throw notFound('connection')
      throw error
    })
    if (connection.state !== 'completed') throw new PlatformError(409, 'exchange', `the connection is ${connection.state}, not completed`)
    const policy = deps.biometric ? (await effectivePolicy(deps.db, t.id, { kind: 'credentialDefinition', id: credDef.id })).policy : null
    const referenceImage = policy ? input.biometric?.referenceImage : undefined
    if (policy && !referenceImage) throw new PlatformError(422, 'biometric_reference_required', 'this exchange requires a biometric check: send biometric.referenceImage (base64 JPEG or PNG, at most 5 MB)')

    let label = requester.label
    if (requester.role === 'api_key') {
      const [key] = await deps.db.select({ label: apiKeys.label }).from(apiKeys).where(eq(apiKeys.id, requester.id.replace(/^api_key:/, '')))
      label = key ? `API key "${key.label}"` : 'API key'
    }
    const payload: IssuancePayload = {
      connectionId: input.connectionId,
      credentialDefinitionId: credDef.id,
      ledgerCredentialDefinitionId: credDef.unqualifiedId,
      schemaName: credDef.name,
      schemaVersion: credDef.version,
      tag: credDef.tag,
      externalId: input.externalId ?? null,
      referenceImage: Boolean(referenceImage),
    }
    // The definition by its catalogue id: the request is applied against the catalogue, not the id as typed.
    const body: OfferInput = { connectionId: input.connectionId, credentialDefinitionId: credDef.id, attributes: input.attributes, ...(input.externalId ? { externalId: input.externalId } : {}), ...(referenceImage ? { biometric: { referenceImage } } : {}) }
    const [row] = await deps.db
      .insert(changeRequests)
      .values({
        tenantId: t.id,
        type: ISSUE_TYPE,
        executor: 'platform',
        apply: 'on_approval',
        subject: null,
        summary: `Issue "${credDef.name}" ${credDef.version}${input.externalId ? ` (${input.externalId})` : ''}`.slice(0, 500),
        body,
        payload: payload as unknown as Record<string, unknown>,
        requestedBy: requester.id,
        requestedByLabel: label ?? null,
        requestedByRole: requester.role,
        requestedAt: now,
        expiresAt: new Date(now.getTime() + REQUEST_TTL_MS),
      })
      .returning()
    return { status: 'awaiting-approval' as const, issuanceRequest: toIssuanceRequestView(row!) }
  }

  /**
   * Sends the offer of an approved request, once: the request is taken first, so two approvals or a retry
   * never send twice. Closes the request either way and drops the values and the photo.
   */
  async function apply(row: ChangeRequest, now = new Date()): Promise<ChangeRequest> {
    if (row.type !== ISSUE_TYPE || row.status !== 'approved' || !row.tenantId) throw new Error(`change request ${row.id} is not an approved credential.issue`)
    const [taken] = await deps.db.update(changeRequests).set({ appliedAt: now }).where(and(eq(changeRequests.id, row.id), eq(changeRequests.status, 'approved'), sql`${changeRequests.appliedAt} is null`)).returning()
    if (!taken) throw new PlatformError(409, 'conflict', 'this request is already being sent')
    const body = bodyOf(taken)
    let outcome: { ok: true; credentialId: string } | { ok: false; error: string }
    try {
      const [tenant] = await deps.db.select({ id: tenants.id, agentTenantId: tenants.agentTenantId, status: tenants.status }).from(tenants).where(eq(tenants.id, row.tenantId))
      if (!tenant?.agentTenantId) throw new PlatformError(409, 'tenant_not_ready', 'the organisation has no agent tenant')
      if (tenant.status !== 'ready') throw new PlatformError(409, 'tenant_not_ready', `tenant is ${tenant.status}`)
      if (!body) throw new PlatformError(409, 'conflict', 'the request no longer holds its offer')
      const catalogue = await deps.agent.listCatalogue(tenant.agentTenantId)
      const credDef = catalogue.find((o) => o.kind === 'credential_definition' && o.id === body.credentialDefinitionId)
      if (!credDef) throw notFound('credential definition')
      const sent = await deps.send({ id: tenant.id, agentTenantId: tenant.agentTenantId }, credDef, body)
      outcome = { ok: true, credentialId: sent.id }
    } catch (error) {
      const known = error instanceof PlatformError || (error instanceof AgentError && error.status < 500)
      if (!known) deps.logger.error({ err: error, changeRequest: row.id }, 'sending an approved offer failed')
      outcome = { ok: false, error: known ? (error as Error).message : 'the offer could not be sent (a service did not answer); ask the backend to offer it again' }
    }
    const payload = { ...payloadOf(taken), ...(outcome.ok ? { credentialId: outcome.credentialId } : {}) }
    const [closed] = await deps.db
      .update(changeRequests)
      .set(outcome.ok ? { status: 'applied', appliedAt: now, applyError: null, body: null, payload: payload as unknown as Record<string, unknown> } : { status: 'failed', applyError: outcome.error.slice(0, 1000), body: null })
      .where(eq(changeRequests.id, row.id))
      .returning()
    await notify(closed!)
    deps.logger.info({ tenantId: row.tenantId, changeRequest: row.id, outcome: outcome.ok ? 'sent' : 'failed' }, 'approved offer applied')
    return closed!
  }

  /**
   * Closed requests that still hold their values (rejected, cancelled, expired, however they were closed):
   * drops the values and the photo and tells the backend. Safe to repeat. Returns how many it settled.
   */
  async function settle(tenantId?: string): Promise<number> {
    const where: SQL[] = [eq(changeRequests.type, ISSUE_TYPE), inArray(changeRequests.status, ['rejected', 'cancelled', 'expired', 'failed']), isNotNull(changeRequests.body)]
    if (tenantId) where.push(eq(changeRequests.tenantId, tenantId))
    const rows = await deps.db.update(changeRequests).set({ body: null }).where(and(...where)).returning()
    for (const row of rows) await notify(row)
    return rows.length
  }

  /** Erasing a connection withdraws its waiting offers (implement/36): there is no exchange to erase yet. */
  async function cancelForConnection(tenantId: string, connectionId: string): Promise<number> {
    const rows = await deps.db
      .update(changeRequests)
      .set({ status: 'cancelled', body: null })
      .where(and(issueRows(tenantId), eq(changeRequests.status, 'pending'), sql`${changeRequests.payload}->>'connectionId' = ${connectionId}`))
      .returning()
    for (const row of rows) await notify(row)
    return rows.length
  }

  return { required, requiredSet, setRequired, hold, apply, settle, cancelForConnection, notify, issueRows }
}
