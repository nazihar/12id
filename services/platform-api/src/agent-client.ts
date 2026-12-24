/**
 * Typed client for agent-service's internal API (Phase 2 command routes + Phase 3 outbox feed).
 * Every call is scoped by the agent tenant id; the platform never talks to Credo directly.
 *
 * 4xx answers from the agent carry `{ error, reason }` and are surfaced as AgentError with the
 * same status, so customer-facing routes can pass the reason through. 5xx and network failures
 * become generic 502s.
 */
import { INTERNAL_TOKEN_HEADER } from '@12id/credo-base/internal-token.ts'

export class AgentError extends Error {
  public readonly status: number
  public readonly code: string

  public constructor(status: number, code: string, reason: string) {
    super(reason)
    this.name = 'AgentError'
    this.status = status
    this.code = code
  }
}

export interface AgentTenant {
  tenantId: string
  label?: string
  status: string
  did: string | null
  lastError?: string | null
}

export interface AgentLedgerObject {
  id: string
  kind: 'schema' | 'credential_definition'
  name: string
  version: string
  tag: string
  status: string
  qualifiedId: string | null
  unqualifiedId: string | null
  lastError: string | null
  schemaObjectId?: string | null
  attributes?: string[] | null
  /** Cred defs: published with revocation support (implement/32). */
  revocable?: boolean
  /** Revocable cred defs: their registries, oldest first. */
  registries?: AgentRegistry[] | null
}

export interface AgentRegistry {
  tag: string
  status: string
  size: number
  used: number
  lastError: string | null
}

export const REVOCATION_OPS = ['revoke', 'suspend', 'reinstate'] as const
export type RevocationOp = (typeof REVOCATION_OPS)[number]

/** agent-service's view of a revocable credential (implement/32 R2). */
export interface AgentRevocation {
  credentialExchangeId: string
  status: 'active' | 'suspended' | 'revoked'
  ledgerStatus: 'active' | 'suspended' | 'revoked'
  pending: boolean
  ledgerTimestamp: number | null
  revocationRegistryId: string
  index: number
}

export const LEDGER_OBJECT_STATUSES = ['pending', 'awaiting_endorsement', 'endorsed', 'published', 'deprecated', 'failed'] as const

export interface CataloguePageQuery {
  kind: AgentLedgerObject['kind']
  status?: (typeof LEDGER_OBJECT_STATUSES)[number]
  q?: string
  page: number
  pageSize: number
}

export interface AgentConnection {
  id: string
  state: string
  theirLabel: string | null
  outOfBandId: string | null
  createdAt: string
}

export interface AgentCredential {
  id: string
  state: string
  threadId: string
  connectionId: string | null
  errorMessage: string | null
  credentialDefinitionId: string | null
  attributes: Record<string, string>
}

export interface AgentProof {
  id: string
  state: string
  threadId: string
  connectionId: string | null
  isVerified: boolean | null
  errorMessage: string | null
  disclosed: Record<string, Record<string, string>>
}

export interface AgentProofGroup {
  key: string
  attributes: string[]
  credentialDefinitionIds: string[]
  predicates?: Array<{ name: string; type: '>=' | '>' | '<=' | '<'; value: number }>
}

export interface OutboxRow {
  id: number
  tenantId: string
  recordType: 'connection' | 'credential' | 'proof' | 'revocation'
  recordId: string
  threadId: string | null
  state: string
  previousState: string | null
  correlationId: string | null
  payload: Record<string, unknown>
  createdAt: string
}

export interface AgentClientOptions {
  baseUrl: string
  token: string
  timeoutMs?: number
  /**
   * Calls that wait on ledger writes: tenant onboarding and catalogue publishing. They go through
   * the endorser and the pool and can take far longer than a normal command (trap 44, review M5).
   */
  ledgerTimeoutMs?: number
  /**
   * How long a tenant's full catalogue is reused (review L14). Every offer and proof request reads
   * it, and it changes only when the console publishes or deprecates, which clears the entry through
   * this client. 0 turns the cache off. A second replica would see another replica's change after
   * at most this long.
   */
  catalogueTtlMs?: number
  fetch?: typeof fetch
}

export function createAgentClient(options: AgentClientOptions) {
  const doFetch = options.fetch ?? fetch
  const timeoutMs = options.timeoutMs ?? 30_000
  const ledgerTimeoutMs = options.ledgerTimeoutMs ?? 90_000

  async function call<T>(method: 'GET' | 'POST' | 'PATCH', path: string, body?: unknown, timeout = timeoutMs): Promise<T> {
    let response: Response
    try {
      response = await doFetch(new URL(path, options.baseUrl), {
        method,
        // No content-type without a body: Fastify rejects an empty JSON body outright.
        headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), [INTERNAL_TOKEN_HEADER]: options.token },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(timeout),
      })
    } catch (error) {
      throw new AgentError(502, 'agent_unreachable', `agent-service unreachable: ${(error as Error).message}`)
    }
    const json = (await response.json().catch(() => ({}))) as { error?: string; reason?: string }
    if (response.ok) return json as T
    if (response.status >= 400 && response.status < 500) {
      throw new AgentError(response.status, json.error ?? 'agent_error', json.reason ?? `agent-service answered ${response.status}`)
    }
    throw new AgentError(502, 'agent_error', `agent-service ${method} ${path} failed with HTTP ${response.status}`)
  }

  const t = (tenantId: string) => `/tenants/${encodeURIComponent(tenantId)}`

  // Concurrent readers share one request; a failed read is not kept.
  const catalogueTtlMs = options.catalogueTtlMs ?? 30_000
  const catalogues = new Map<string, { expiresAt: number; value: Promise<AgentLedgerObject[]> }>()
  const listCatalogue = (tenantId: string) => {
    if (catalogueTtlMs <= 0) return call<AgentLedgerObject[]>('GET', `${t(tenantId)}/catalogue`)
    const cached = catalogues.get(tenantId)
    if (cached && cached.expiresAt > Date.now()) return cached.value
    const value = call<AgentLedgerObject[]>('GET', `${t(tenantId)}/catalogue`)
    const entry = { expiresAt: Date.now() + catalogueTtlMs, value }
    catalogues.set(tenantId, entry)
    value.catch(() => {
      if (catalogues.get(tenantId) === entry) catalogues.delete(tenantId)
    })
    return value
  }
  /** Catalogue writes clear the tenant's entry whether they succeed or not: a timed-out publish may still land. */
  const changesCatalogue = async <T>(tenantId: string, write: Promise<T>) => {
    try {
      return await write
    } finally {
      catalogues.delete(tenantId)
    }
  }

  return {
    createTenant: (label: string) => call<{ tenantId: string; status: string }>('POST', '/tenants', { label }),
    onboardTenant: (tenantId: string) => call<AgentTenant>('POST', `${t(tenantId)}/onboard`, undefined, ledgerTimeoutMs),
    getTenant: (tenantId: string) => call<AgentTenant>('GET', t(tenantId)),
    /** implement/34: the label new connection invitations carry. */
    renameTenant: (tenantId: string, label: string) => call<{ tenantId: string; label: string }>('PATCH', t(tenantId), { label }),

    publishSchema: (tenantId: string, input: { name: string; version: string; attributes: string[] }) =>
      changesCatalogue(tenantId, call<AgentLedgerObject>('POST', `${t(tenantId)}/schemas`, input, ledgerTimeoutMs)),
    publishCredentialDefinition: (tenantId: string, input: { schemaObjectId: string; tag: string }) =>
      changesCatalogue(tenantId, call<AgentLedgerObject>('POST', `${t(tenantId)}/credential-definitions`, input, ledgerTimeoutMs)),
    /** The full catalogue, cached per tenant for `catalogueTtlMs` (the paged list below is not cached). */
    listCatalogue,
    listCataloguePage: (tenantId: string, query: CataloguePageQuery) => {
      const params = new URLSearchParams({ kind: query.kind, page: String(query.page), pageSize: String(query.pageSize) })
      if (query.status) params.set('status', query.status)
      if (query.q) params.set('q', query.q)
      return call<{ items: AgentLedgerObject[]; total: number; page: number; pageSize: number }>('GET', `${t(tenantId)}/catalogue/page?${params}`)
    },
    setSchemaDeprecated: (tenantId: string, schemaObjectId: string, deprecated: boolean) =>
      changesCatalogue(tenantId, call<{ status: string }>('POST', `${t(tenantId)}/schemas/${schemaObjectId}/deprecation`, { deprecated })),

    createInvitation: (tenantId: string, input: { multiUse: boolean; correlationId?: string; alias?: string }) =>
      call<{ outOfBandId: string; invitationUrl: string; multiUse: boolean }>('POST', `${t(tenantId)}/invitations`, input),
    listConnections: (tenantId: string, outOfBandId?: string) =>
      call<AgentConnection[]>('GET', `${t(tenantId)}/connections${outOfBandId ? `?outOfBandId=${encodeURIComponent(outOfBandId)}` : ''}`),
    getConnection: (tenantId: string, id: string) => call<AgentConnection>('GET', `${t(tenantId)}/connections/${encodeURIComponent(id)}`),

    offerCredential: (tenantId: string, input: { connectionId: string; credentialDefinitionObjectId: string; values: Record<string, string>; correlationId?: string; hold?: boolean }) =>
      call<{ credentialExchangeId: string; threadId: string; state: string }>('POST', `${t(tenantId)}/credentials/offer`, input),
    getCredential: (tenantId: string, id: string) => call<AgentCredential>('GET', `${t(tenantId)}/credentials/${encodeURIComponent(id)}`),

    requestProof: (tenantId: string, input: { connectionId: string; name: string; groups: AgentProofGroup[]; correlationId?: string; hold?: boolean }) =>
      call<{ proofExchangeId: string; threadId: string; state: string }>('POST', `${t(tenantId)}/proofs/request`, input),
    getProof: (tenantId: string, id: string) => call<AgentProof>('GET', `${t(tenantId)}/proofs/${encodeURIComponent(id)}`),

    // Biometric gate hold points (Phase 6 B2): release or abandon an exchange created with hold: true.
    issueCredential: (tenantId: string, id: string) => call<{ id: string; state: string }>('POST', `${t(tenantId)}/credentials/${encodeURIComponent(id)}/issue`),
    abandonCredential: (tenantId: string, id: string, reason: string) => call<{ id: string; state: string }>('POST', `${t(tenantId)}/credentials/${encodeURIComponent(id)}/abandon`, { reason }),
    acceptPresentation: (tenantId: string, id: string) => call<{ id: string; state: string }>('POST', `${t(tenantId)}/proofs/${encodeURIComponent(id)}/accept`),
    abandonProof: (tenantId: string, id: string, reason: string) => call<{ id: string; state: string }>('POST', `${t(tenantId)}/proofs/${encodeURIComponent(id)}/abandon`, { reason }),

    // Revocation (implement/32): queued by the agent, written to the ledger by its worker, reported through the outbox.
    getRevocation: (tenantId: string, id: string) => call<AgentRevocation>('GET', `${t(tenantId)}/credentials/${encodeURIComponent(id)}/revocation`),
    changeRevocation: (tenantId: string, id: string, op: RevocationOp) => call<AgentRevocation>('POST', `${t(tenantId)}/credentials/${encodeURIComponent(id)}/revocation`, { op }),

    // Erasure (Phase 7 H1): finished exchange records with their DIDComm messages, and connection records.
    eraseCredential: (tenantId: string, id: string) => call<{ id: string; erased: boolean }>('POST', `${t(tenantId)}/credentials/${encodeURIComponent(id)}/erase`),
    eraseProof: (tenantId: string, id: string) => call<{ id: string; erased: boolean }>('POST', `${t(tenantId)}/proofs/${encodeURIComponent(id)}/erase`),
    eraseConnection: (tenantId: string, id: string) => call<{ id: string; erased: boolean }>('POST', `${t(tenantId)}/connections/${encodeURIComponent(id)}/erase`),

    /** `waitMs`: the agent answers as soon as there is a row, and with none after that time (implement/54). */
    readOutbox: (afterId: number, limit: number, waitMs = 0) => call<{ rows: OutboxRow[] }>('GET', `/outbox?afterId=${afterId}&limit=${limit}${waitMs > 0 ? `&waitMs=${waitMs}` : ''}`),
    ackOutbox: (upToId: number) => call<{ acknowledged: number }>('POST', '/outbox/ack', { upToId }),

    /** Reachability for /readyz. */
    healthy: async () => {
      try {
        const response = await doFetch(new URL('/readyz', options.baseUrl), { signal: AbortSignal.timeout(3_000) })
        return response.ok
      } catch {
        return false
      }
    },
  }
}

export type AgentClient = ReturnType<typeof createAgentClient>
