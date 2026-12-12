/**
 * Connections, credentials and proofs (P4). Commands go to agent-service and return 202 with the
 * record id; the mirror row is written immediately so GET works before the first outbox event
 * arrives, and progress reaches the customer through webhooks or polling.
 *
 * Ids exposed here are the agent's Credo record ids, always scoped by tenant.
 */
import { type SQL, and, eq, inArray, isNotNull, or } from 'drizzle-orm'
import type { AnyPgColumn } from 'drizzle-orm/pg-core'
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { z } from 'zod'

import { credentialValuesSchema } from '@12id/credo-base/credential-values.ts'

import { type AgentClient, AgentError, type AgentLedgerObject, type RevocationOp } from '../../agent-client.ts'
import type { BiometricClient } from '../../biometric-client.ts'
import { type GateEngine, biometricLogView, gateLog, gatesFor } from '../../biometric/gate.ts'
import { effectivePolicy, runGated } from '../../biometric/gating.ts'
import { conditionParam } from '../../biometric/policy.ts'
import type { Database } from '../../db/client.ts'
import { connections, credentials, proofTemplates, proofs } from '../../db/schema.ts'
import { type ErasureDeps, type Requester, eraseConnection, eraseExchange } from '../../erasure.ts'
import { expandTemplate, templateDefinition } from '../../templates.ts'
import { type CredentialView, connectionView, credentialView, expiryOf, proofView, toConnectionView, toCredentialView, toProofView } from '../../views.ts'
import { type IssuanceRequester, type IssuanceService, heldOfferView } from '../../issuance.ts'
import { heldView } from '../../approvals/requests.ts'
import { assertTenantReady, type TenantContext } from '../auth.ts'
import { cleanReason, maskConnection, maskCredential, maskProof, masked } from '../personal-data.ts'
import { containsI, createdBetween, createdRange, listPage, many, newestFirst, oneOrMany, pageOf, pageQuery, searchQuery } from '../list.ts'
import { PlatformError, badRequest, conflict, notFound } from '../errors.ts'
import { resolveCredentialDefinition } from './catalogue.ts'

export interface ExchangeDeps {
  db: Database
  agent: AgentClient
  /** Phase 6; absent when biometric-service is not configured (nothing is gated). */
  biometric?: BiometricClient
  gates?: GateEngine
  /** Phase 7 H1: agent, biometric-service and the webhook queue, for erasure. */
  erasure: ErasureDeps
  /** implement/36: offers of a definition that needs approval wait as `credential.issue` requests. */
  issuance?: IssuanceService
}

const errorBody = z.object({ error: z.string(), reason: z.string() })
const externalId = z.string().min(1).max(200).optional()
const recordId = z.string().min(1).max(100)

/** List filters shared by the three exchange kinds (Phase 4 C9). `q` and `externalId` are contains matches. */
const exchangeListQuery = pageQuery.extend(createdRange.shape).extend(searchQuery.shape).extend({
  state: oneOrMany(z.string().min(1).max(50)).describe('One or more states; repeat the parameter for several.'),
  externalId: z.string().trim().min(1).max(200).optional().describe('Case-insensitive contains match on the external id.'),
})
type ExchangeListQuery = z.infer<typeof exchangeListQuery>
const listDescription = 'Newest first (`createdAt` descending), paged with `page` and `pageSize`.'
type ExchangeTable = typeof connections | typeof credentials | typeof proofs

function exchangeFilters(table: ExchangeTable, tenantId: string, query: ExchangeListQuery, searchColumns: AnyPgColumn[]): SQL[] {
  const filters: SQL[] = [eq(table.tenantId, tenantId), ...createdBetween(table.createdAt, query)]
  const states = many(query.state)
  if (states.length) filters.push(inArray(table.state, states))
  if (query.externalId) filters.push(containsI(table.externalId, query.externalId))
  const q = query.q
  if (q) filters.push(or(...searchColumns.map((col) => containsI(col, q)))!)
  return filters
}

/** Phase 6: the tenant's reference face image for a biometric-gated exchange. Used once, never returned. */
const biometricInput = z
  .object({ referenceImage: z.string().min(100).max(7_000_000).describe('Base64 JPEG or PNG, at most 5 MB decoded, one face.') })
  .optional()
  .describe('Required when the biometric policy for this credential definition or proof template applies; ignored otherwise.')
/**
 * Proof requests may also carry the numbers a template's conditional rule is decided from. The image
 * is optional here: a request the rule does not gate needs none.
 */
const proofBiometricInput = z
  .object({
    referenceImage: z.string().min(100).max(7_000_000).optional().describe('Base64 JPEG or PNG, at most 5 MB decoded, one face. Required when the check applies.'),
    params: z
      .record(conditionParam, z.number())
      .refine((params) => Object.keys(params).length <= 10, { message: 'at most 10 parameters' })
      .optional()
      .describe('Numbers the template\'s conditional biometric rule is decided from, by parameter name, e.g. `{ "amount": 7200 }`. Every parameter the rule names is required (422 `biometric_param_required` otherwise); others are ignored.'),
  })
  .optional()
  .describe('`referenceImage` is required when the biometric policy of the proof template applies; `params` when that policy is conditional. Ignored otherwise.')
// A 5 MB image is about 6.7 MB of base64.
const GATED_BODY_LIMIT = 8 * 1024 * 1024

const same = <T>(view: T) => view

/** Erasure body (Phase 7 H1). Operators must give a reason; the tenant's own people may. */
const eraseBody = z.object({ reason: z.string().max(500).optional().describe('Why the data is erased; recorded in the audit log. Required from operators.') }).nullish()
const eraseDescription = (what: string) =>
  `Removes the personal data of ${what} everywhere the platform holds it (the exchange record in the agent, webhook delivery bodies, biometric scores) and keeps the record itself with its ids, state and timestamps, so lists and history stay whole. Only finished exchanges (\`done\`, \`abandoned\`, \`declined\`) can be erased; a running one answers 409. Repeating the call is harmless. A \`record.erased\` webhook follows. The credential in the holder's wallet is not affected.`

/** Who is erasing: an API key, or a console owner, admin or operator (never a member). */
function requesterOf(request: { tenant?: TenantContext; body?: unknown; auditReason?: string }): Requester {
  const principal = (request.tenant as TenantContext).principal
  if (principal.kind === 'apiKey') return { via: 'api_key', actor: principal.apiKeyId }
  if (principal.role === 'member') throw new PlatformError(403, 'forbidden', 'members cannot erase personal data')
  const reason = cleanReason((request.body as { reason?: unknown } | undefined)?.reason)
  if (principal.role === 'operator' && !reason) throw new PlatformError(400, 'reason_required', "operators must give a reason to erase a tenant's data")
  if (reason) request.auditReason = `erase: ${reason}`
  return { via: 'console', actor: principal.actor, role: principal.role, reason }
}

/** An offer as the API takes it (`POST /v1/credentials/offer`), also as an approval request stores it (implement/36). */
export interface OfferInput {
  connectionId: string
  credentialDefinitionId: string
  attributes: Record<string, string>
  externalId?: string
  biometric?: { referenceImage: string }
}

/**
 * Sends a credential offer to the holder and writes the mirror row: the route's own work, and what an
 * approved `credential.issue` request does (implement/36). `credDef` is resolved by the caller.
 */
export async function sendOffer(deps: Pick<ExchangeDeps, 'db' | 'agent' | 'biometric'>, t: { id: string; agentTenantId: string }, credDef: AgentLedgerObject, input: OfferInput): Promise<CredentialView> {
  const policy = deps.biometric ? (await effectivePolicy(deps.db, t.id, { kind: 'credentialDefinition', id: credDef.id })).policy : null
  const result = await runGated(deps, { tenantId: t.id, recordType: 'credential', policy, referenceImage: input.biometric?.referenceImage }, {
    send: (hold) =>
      deps.agent.offerCredential(t.agentTenantId, {
        connectionId: input.connectionId,
        credentialDefinitionObjectId: credDef.id,
        values: input.attributes,
        correlationId: input.externalId,
        ...(hold ? { hold } : {}),
      }),
    recordOf: (r) => ({ recordId: r.credentialExchangeId, threadId: r.threadId }),
    mirror: async (tx, r) => {
      await tx
        .insert(credentials)
        .values({ tenantId: t.id, recordId: r.credentialExchangeId, connectionId: input.connectionId, state: r.state, threadId: r.threadId, externalId: input.externalId ?? null, credentialDefinitionId: credDef.unqualifiedId, attributes: input.attributes, expiresAt: expiryOf(input.attributes) })
        .onConflictDoUpdate({ target: [credentials.tenantId, credentials.recordId], set: { credentialDefinitionId: credDef.unqualifiedId, attributes: input.attributes, expiresAt: expiryOf(input.attributes) } })
    },
  })
  const [row] = await deps.db.select().from(credentials).where(and(eq(credentials.tenantId, t.id), eq(credentials.recordId, result.credentialExchangeId)))
  const gates = await gatesFor(deps.db, t.id, 'credential', [row!.recordId])
  return toCredentialView(row!, gates.get(row!.recordId))
}

/** Who asked for an offer that waits for approval: the API key, or the console person (implement/36). */
function requesterOfOffer(t: TenantContext): IssuanceRequester {
  const principal = t.principal
  if (principal.kind === 'apiKey') return { id: `api_key:${principal.apiKeyId}`, role: 'api_key' }
  return { id: principal.actor, label: principal.actorLabel, role: principal.role }
}

export const exchangeRoutes = (deps: ExchangeDeps): FastifyPluginAsyncZod => async (app) => {
  const tenant = (request: { tenant?: TenantContext }) => {
    const t = request.tenant as TenantContext
    assertTenantReady(t)
    return t
  }

  // --- connections -------------------------------------------------------------------
  app.post(
    '/v1/connections/invitations',
    {
      schema: {
        tags: ['connections'],
        summary: 'Create a connection invitation',
        description: 'Returns an out-of-band invitation URL for the holder app to open or scan (encode the URL in a QR code). `multiUse: true` serves kiosk and web-embed cases where many wallets connect through one invitation.',
        body: z.object({ multiUse: z.boolean().default(false), alias: z.string().max(200).optional(), externalId }),
        response: { 201: z.object({ invitationId: z.string(), invitationUrl: z.string(), multiUse: z.boolean() }), 409: errorBody },
      },
    },
    async (request, reply) => {
      const t = tenant(request)
      const result = await deps.agent.createInvitation(t.agentTenantId, { multiUse: request.body.multiUse, alias: request.body.alias, correlationId: request.body.externalId })
      return reply.code(201).send({ invitationId: result.outOfBandId, invitationUrl: result.invitationUrl, multiUse: result.multiUse })
    }
  )

  app.get(
    '/v1/connections',
    {
      schema: {
        tags: ['connections'],
        summary: 'List connections',
        description: `${listDescription} \`q\` matches the external id or the holder's label.`,
        querystring: exchangeListQuery.extend({ invitationId: z.string().optional() }),
        response: { 200: pageOf(connectionView) },
      },
    },
    async (request) => {
      const t = tenant(request)
      const filters = exchangeFilters(connections, t.id, request.query, [connections.externalId, connections.theirLabel])
      if (request.query.invitationId) filters.push(eq(connections.invitationId, request.query.invitationId))
      const page = await listPage(deps.db, { table: connections, where: filters, ...request.query }, (where, limit, offset) =>
        deps.db.select().from(connections).where(where).orderBy(...newestFirst(connections.createdAt, connections.recordId)).limit(limit).offset(offset)
      )
      const hide = masked(request)
      return { ...page, items: page.items.map((r) => (hide ? maskConnection(toConnectionView(r)) : toConnectionView(r))) }
    }
  )

  app.get('/v1/connections/:id', { schema: { tags: ['connections'], summary: 'Get a connection', params: z.object({ id: recordId }), response: { 200: connectionView, 404: errorBody } } }, async (request) => {
    const t = tenant(request)
    const [row] = await deps.db.select().from(connections).where(and(eq(connections.tenantId, t.id), eq(connections.recordId, request.params.id)))
    if (!row) throw notFound('connection')
    return masked(request) ? maskConnection(toConnectionView(row)) : toConnectionView(row)
  })

  // --- credentials -------------------------------------------------------------------
  app.post(
    '/v1/credentials/offer',
    {
      schema: {
        tags: ['credentials'],
        summary: 'Offer a credential',
        description: 'Asynchronous. Returns the exchange immediately in state `offer-sent`; `credential-issued` means the holder received it, `done` that it acknowledged. When the credential definition needs approval before issuing, nothing is sent yet: the answer is `{ status: "awaiting-approval", issuanceRequest }` with no exchange id, and `credential.issuance_request_changed` reports the decision (see `/v1/issuance-requests`). Attribute values are strings; `expiresOn` is the expiry date as `YYYYMMDD` (UTC), today or later: the credential is accepted through the end of that day. At most 125 attributes, names up to 100 characters, values up to 4 KB, and 64 KB in all. `credentialDefinitionId` accepts the catalogue id or the ledger id.',
        body: z.object({ connectionId: recordId, credentialDefinitionId: z.string().min(1).max(300), attributes: credentialValuesSchema, externalId, biometric: biometricInput }),
        response: { 202: z.union([credentialView, heldOfferView]), 400: errorBody, 404: errorBody, 409: errorBody, 422: errorBody },
      },
      bodyLimit: GATED_BODY_LIMIT,
    },
    async (request, reply) => {
      const t = tenant(request)
      const credDef = await resolveCredentialDefinition(deps.agent, t, request.body.credentialDefinitionId)
      // implement/36: a definition that needs approval stores the offer; nothing reaches the phone yet.
      if (deps.issuance && (await deps.issuance.required(t.id, credDef.id))) {
        const held = await deps.issuance.hold(t, credDef, request.body, requesterOfOffer(t))
        return reply.code(202).send(held)
      }
      return reply.code(202).send(await sendOffer(deps, t, credDef, request.body))
    }
  )

  app.get(
    '/v1/credentials',
    {
      schema: {
        tags: ['credentials'],
        summary: 'List credential exchanges',
        description: `${listDescription} \`q\` matches the external id.`,
        querystring: exchangeListQuery.extend({
          connectionId: z.string().optional(),
          revocation: z.enum(['active', 'suspended', 'revoked', 'pending']).optional().describe('Revocable credentials only: what verifiers see now, or `pending` for a change not on the ledger yet.'),
        }),
        response: { 200: pageOf(credentialView) },
      },
    },
    async (request) => {
      const t = tenant(request)
      const filters = exchangeFilters(credentials, t.id, request.query, [credentials.externalId])
      if (request.query.connectionId) filters.push(eq(credentials.connectionId, request.query.connectionId))
      if (request.query.revocation === 'pending') filters.push(isNotNull(credentials.revocationPending))
      else if (request.query.revocation) filters.push(eq(credentials.revocation, request.query.revocation))
      const page = await listPage(deps.db, { table: credentials, where: filters, ...request.query }, (where, limit, offset) =>
        deps.db.select().from(credentials).where(where).orderBy(...newestFirst(credentials.createdAt, credentials.recordId)).limit(limit).offset(offset)
      )
      const gates = await gatesFor(deps.db, t.id, 'credential', page.items.map((r) => r.recordId))
      const hide = masked(request)
      return { ...page, items: page.items.map((r) => (hide ? maskCredential : same)(toCredentialView(r, gates.get(r.recordId)))) }
    }
  )

  app.get('/v1/credentials/:id', { schema: { tags: ['credentials'], summary: 'Get a credential exchange', params: z.object({ id: recordId }), response: { 200: credentialView, 404: errorBody } } }, async (request) => {
    const t = tenant(request)
    const [row] = await deps.db.select().from(credentials).where(and(eq(credentials.tenantId, t.id), eq(credentials.recordId, request.params.id)))
    if (!row) throw notFound('credential exchange')
    const gates = await gatesFor(deps.db, t.id, 'credential', [row.recordId])
    return (masked(request) ? maskCredential : same)(toCredentialView(row, gates.get(row.recordId)))
  })

  // --- revocation (implement/32) -----------------------------------------------------
  const revocationBody = z
    .object({ reason: z.string().max(500).optional().describe('Why; kept with the credential and, from the console, in the audit log. Erased with the personal data.') })
    .nullish()
  const revocationRoutes: Array<{ op: RevocationOp; summary: string; description: string }> = [
    {
      op: 'revoke',
      summary: 'Revoke a credential',
      description: 'Final: a revoked credential cannot be reinstated. Proof requests stop accepting it once the change is on the ledger, usually within seconds; until then `revocation.status` is `revoking`, and `credential.revocation_changed` is sent when it is written. Works on an erased exchange too.',
    },
    {
      op: 'suspend',
      summary: 'Suspend a credential',
      description: 'Like `revoke`, but undone with `reinstate`. A verifier cannot tell a suspended credential from a revoked one. `revocation.status` is `suspending` until the change is on the ledger.',
    },
    {
      op: 'reinstate',
      summary: 'Reinstate a suspended credential',
      description: 'Proof requests accept it again once the change is on the ledger; `revocation.status` is `reinstating` until then. Refused for a revoked credential.',
    },
  ]
  for (const { op, summary, description } of revocationRoutes) {
    // Only reinstate reopens access, so only it waits for a second person (approvals/types.ts); both answers are 202.
    const heldToo = op === 'reinstate'
    app.post(
      `/v1/credentials/:id/${op}`,
      {
        ...(heldToo ? { config: { approval: 'credential.reinstate' as const } } : {}),
        schema: {
          tags: ['credentials'],
          summary,
          description: `${description} Only for an issued credential of a revocable definition (\`revocation\` is not null); asking for the state it is already in changes nothing.${heldToo ? ' From the console of an organisation that requires approval, the answer is `{ approval }` and the credential is reinstated once a second person approves.' : ''}`,
          params: z.object({ id: recordId }),
          body: revocationBody,
          response: { 202: heldToo ? z.union([credentialView, heldView]) : credentialView, 404: errorBody, 409: errorBody },
        },
      },
      async (request, reply) => {
        const t = tenant(request)
        const where = and(eq(credentials.tenantId, t.id), eq(credentials.recordId, request.params.id))
        const [row] = await deps.db.select().from(credentials).where(where)
        if (!row) throw notFound('credential exchange')
        if (!row.revocation) throw conflict('the credential is not revocable, or not issued yet')
        const reason = cleanReason(request.body?.reason)
        let result
        try {
          result = await deps.agent.changeRevocation(t.agentTenantId, row.recordId, op)
        } catch (error) {
          if (error instanceof AgentError && (error.status === 404 || error.status === 409)) throw conflict(error.message)
          throw error
        }
        const [updated] = await deps.db
          .update(credentials)
          .set({ revocationPending: result.pending ? result.status : null, revocationReason: reason ?? row.revocationReason, updatedAt: new Date() })
          .where(where)
          .returning()
        const gates = await gatesFor(deps.db, t.id, 'credential', [row.recordId])
        return reply.code(202).send((masked(request) ? maskCredential : same)(toCredentialView(updated!, gates.get(row.recordId))))
      }
    )
  }

  // --- proofs ------------------------------------------------------------------------
  app.post(
    '/v1/proofs/request',
    {
      schema: {
        tags: ['proofs'],
        summary: 'Request a proof',
        description: 'Asynchronous. Either a stored `templateId` or an inline `request` in the template shape. Every group automatically checks `expiresOn >= today` (UTC), and that a revocable credential is not revoked or suspended as of now. When the exchange reaches `done`, `verified` and the `disclosed` attributes are available. When the template\'s biometric policy is conditional, send the numbers its rule names in `biometric.params` with every request; `biometricCondition` in the answer says whether a check was required.',
        body: z
          .object({ connectionId: recordId, templateId: z.uuid().optional(), request: templateDefinition.optional(), externalId, biometric: proofBiometricInput })
          .refine((b) => (b.templateId ? 1 : 0) + (b.request ? 1 : 0) === 1, { message: 'provide exactly one of templateId or request' }),
        response: { 202: proofView, 400: errorBody, 404: errorBody, 409: errorBody, 422: errorBody },
      },
      bodyLimit: GATED_BODY_LIMIT,
    },
    async (request, reply) => {
      const t = tenant(request)
      let definition = request.body.request
      if (request.body.templateId) {
        const [template] = await deps.db.select().from(proofTemplates).where(and(eq(proofTemplates.tenantId, t.id), eq(proofTemplates.id, request.body.templateId)))
        if (!template) throw notFound('proof template')
        definition = templateDefinition.parse(template.definition)
      }
      if (!definition) throw badRequest('provide exactly one of templateId or request')
      const catalogue = await deps.agent.listCatalogue(t.agentTenantId)
      const groups = expandTemplate(definition, catalogue)
      const { policy, condition } = deps.biometric ? await effectivePolicy(deps.db, t.id, { kind: 'template', id: request.body.templateId ?? null }, request.body.biometric?.params) : { policy: null, condition: null }
      const result = await runGated(deps, { tenantId: t.id, recordType: 'proof', policy, referenceImage: request.body.biometric?.referenceImage }, {
        send: (hold) => deps.agent.requestProof(t.agentTenantId, { connectionId: request.body.connectionId, name: definition.name, groups, correlationId: request.body.externalId, ...(hold ? { hold } : {}) }),
        recordOf: (r) => ({ recordId: r.proofExchangeId, threadId: r.threadId }),
        mirror: async (tx, r) => {
          await tx
            .insert(proofs)
            .values({ tenantId: t.id, recordId: r.proofExchangeId, connectionId: request.body.connectionId, state: r.state, threadId: r.threadId, externalId: request.body.externalId ?? null, templateId: request.body.templateId ?? null, biometricCondition: condition })
            .onConflictDoUpdate({ target: [proofs.tenantId, proofs.recordId], set: { templateId: request.body.templateId ?? null, biometricCondition: condition } })
        },
      })
      const [row] = await deps.db.select().from(proofs).where(and(eq(proofs.tenantId, t.id), eq(proofs.recordId, result.proofExchangeId)))
      const gates = await gatesFor(deps.db, t.id, 'proof', [row!.recordId])
      return reply.code(202).send(toProofView(row!, gates.get(row!.recordId)))
    }
  )

  app.get(
    '/v1/proofs',
    {
      schema: {
        tags: ['proofs'],
        summary: 'List proof exchanges',
        description: `${listDescription} \`q\` matches the external id.`,
        querystring: exchangeListQuery.extend({ connectionId: z.string().optional() }),
        response: { 200: pageOf(proofView) },
      },
    },
    async (request) => {
      const t = tenant(request)
      const filters = exchangeFilters(proofs, t.id, request.query, [proofs.externalId])
      if (request.query.connectionId) filters.push(eq(proofs.connectionId, request.query.connectionId))
      const page = await listPage(deps.db, { table: proofs, where: filters, ...request.query }, (where, limit, offset) =>
        deps.db.select().from(proofs).where(where).orderBy(...newestFirst(proofs.createdAt, proofs.recordId)).limit(limit).offset(offset)
      )
      const gates = await gatesFor(deps.db, t.id, 'proof', page.items.map((r) => r.recordId))
      const hide = masked(request)
      return { ...page, items: page.items.map((r) => (hide ? maskProof : same)(toProofView(r, gates.get(r.recordId)))) }
    }
  )

  app.get('/v1/proofs/:id', { schema: { tags: ['proofs'], summary: 'Get a proof exchange', params: z.object({ id: recordId }), response: { 200: proofView, 404: errorBody } } }, async (request) => {
    const t = tenant(request)
    const [row] = await deps.db.select().from(proofs).where(and(eq(proofs.tenantId, t.id), eq(proofs.recordId, request.params.id)))
    if (!row) throw notFound('proof exchange')
    const gates = await gatesFor(deps.db, t.id, 'proof', [row.recordId])
    return (masked(request) ? maskProof : same)(toProofView(row, gates.get(row.recordId)))
  })

  // --- erasure (Phase 7 H1) ---------------------------------------------------------
  const agentTenant = (t: TenantContext) => ({ id: t.id, agentTenantId: t.agentTenantId })

  app.post(
    '/v1/credentials/:id/erase',
    {
      schema: { tags: ['credentials'], summary: 'Erase the personal data of a credential exchange', description: eraseDescription('this credential exchange (its attribute values)'), params: z.object({ id: recordId }), body: eraseBody, response: { 200: credentialView, 400: errorBody, 403: errorBody, 404: errorBody, 409: errorBody } },
    },
    async (request) => {
      const t = tenant(request)
      await eraseExchange(deps.erasure, agentTenant(t), 'credential', request.params.id, requesterOf(request))
      const [row] = await deps.db.select().from(credentials).where(and(eq(credentials.tenantId, t.id), eq(credentials.recordId, request.params.id)))
      const gates = await gatesFor(deps.db, t.id, 'credential', [row!.recordId])
      return toCredentialView(row!, gates.get(row!.recordId))
    }
  )

  app.post(
    '/v1/proofs/:id/erase',
    {
      schema: { tags: ['proofs'], summary: 'Erase the personal data of a proof exchange', description: eraseDescription('this proof exchange (its disclosed values)'), params: z.object({ id: recordId }), body: eraseBody, response: { 200: proofView, 400: errorBody, 403: errorBody, 404: errorBody, 409: errorBody } },
    },
    async (request) => {
      const t = tenant(request)
      await eraseExchange(deps.erasure, agentTenant(t), 'proof', request.params.id, requesterOf(request))
      const [row] = await deps.db.select().from(proofs).where(and(eq(proofs.tenantId, t.id), eq(proofs.recordId, request.params.id)))
      const gates = await gatesFor(deps.db, t.id, 'proof', [row!.recordId])
      return toProofView(row!, gates.get(row!.recordId))
    }
  )

  app.post(
    '/v1/connections/:id/erase',
    {
      schema: {
        tags: ['connections'],
        summary: 'Erase a connection and every exchange on it',
        description: `${eraseDescription('this connection (the holder\'s label) and of every credential and proof exchange on it')} The agent drops the connection, so the holder can no longer reach this tenant through it. \`erasedExchanges\` lists the exchanges erased along with it.`,
        params: z.object({ id: recordId }),
        body: eraseBody,
        response: { 200: connectionView.extend({ erasedExchanges: z.object({ credentials: z.array(z.string()), proofs: z.array(z.string()) }) }), 400: errorBody, 403: errorBody, 404: errorBody, 409: errorBody },
      },
    },
    async (request) => {
      const t = tenant(request)
      const erased = await eraseConnection(deps.erasure, agentTenant(t), request.params.id, requesterOf(request))
      const [row] = await deps.db.select().from(connections).where(and(eq(connections.tenantId, t.id), eq(connections.recordId, request.params.id)))
      return { ...toConnectionView(row!), erasedExchanges: erased }
    }
  )

  // --- biometric log (Phase 6) ------------------------------------------------------
  const logDescription = 'Every step of the biometric gate for this exchange, oldest first: attempts with liveness and match scores against the thresholds, decisions, and what the platform did with the exchange. Never contains images. `biometric` is null when the exchange was not gated.'

  app.get(
    '/v1/credentials/:id/biometric-log',
    { schema: { tags: ['credentials'], summary: 'Biometric log of a credential exchange', description: logDescription, params: z.object({ id: recordId }), response: { 200: biometricLogView, 404: errorBody } }, config: { auditRead: true } },
    async (request) => {
      const t = tenant(request)
      const [row] = await deps.db.select({ recordId: credentials.recordId }).from(credentials).where(and(eq(credentials.tenantId, t.id), eq(credentials.recordId, request.params.id)))
      if (!row) throw notFound('credential exchange')
      return { ...(await gateLog(deps.db, t.id, 'credential', row.recordId)), condition: null }
    }
  )

  app.get(
    '/v1/proofs/:id/biometric-log',
    {
      schema: {
        tags: ['proofs'],
        summary: 'Biometric log of a proof exchange',
        description: `${logDescription} \`condition\` is what the template's conditional rule decided, with the number sent for each condition (null once the exchange is erased); it is present whether or not a check followed, and null when the template has no rule.`,
        params: z.object({ id: recordId }),
        response: { 200: biometricLogView, 404: errorBody },
      },
      config: { auditRead: true },
    },
    async (request) => {
      const t = tenant(request)
      const [row] = await deps.db.select({ recordId: proofs.recordId, condition: proofs.biometricCondition }).from(proofs).where(and(eq(proofs.tenantId, t.id), eq(proofs.recordId, request.params.id)))
      if (!row) throw notFound('proof exchange')
      // The numbers sent are the customer's data about a person: masked for operators like disclosed values.
      const condition = row.condition && masked(request) ? { ...row.condition, conditions: row.condition.conditions.map((c) => ({ ...c, input: null })) } : row.condition
      return { ...(await gateLog(deps.db, t.id, 'proof', row.recordId)), condition }
    }
  )
}
