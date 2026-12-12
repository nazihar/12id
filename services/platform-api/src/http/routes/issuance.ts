/**
 * Approval before issuing (implement/36): the offers that wait, and the switch per credential definition.
 *
 *   /v1/issuance-requests                     API key or console: list, one, cancel
 *   /v1/issuance-requests/:id/details|photo   console: the values and the photo, for the person who decides
 *   /v1/credential-definitions/:id/issuance-approval   read: API key or console; write: console
 *
 * Deciding is done through the change-request routes (`/v1/change-requests/:id/approve|reject`, or
 * `…/decide` for several): an issuance request is a change request of type `credential.issue`.
 */
import { type SQL, and, eq, inArray, or, sql } from 'drizzle-orm'
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { z } from 'zod'

import type { AgentClient } from '../../agent-client.ts'
import { cancel, findRequest } from '../../approvals/requests.ts'
import { held } from '../../approvals/requests.ts'
import type { Database } from '../../db/client.ts'
import { changeRequests, connections } from '../../db/schema.ts'
import { maskValue } from '../../erasure.ts'
import { ISSUANCE_STATUSES, ISSUE_TYPE, type IssuanceService, issuanceRequestDetailView, issuanceRequestView, toIssuanceRequestDetailView, toIssuanceRequestView } from '../../issuance.ts'
import { type TenantContext, assertTenantReady, requireConsolePrincipal } from '../auth.ts'
import { PlatformError, notFound } from '../errors.ts'
import { containsI, listPage, many, newestFirst, oneOrMany, pageOf, pageQuery } from '../list.ts'
import { MASK, masked } from '../personal-data.ts'
import { resolveCredentialDefinition } from './catalogue.ts'
import { CONSOLE_ONLY_TAG } from './console.ts'

export interface IssuanceRouteDeps {
  db: Database
  agent: AgentClient
  issuance: IssuanceService
}

const errorBody = z.object({ error: z.string(), reason: z.string() })
const idParams = z.object({ id: z.uuid() })
const listQuery = pageQuery.extend({
  status: oneOrMany(z.string().max(20)).describe(`One or more of: ${ISSUANCE_STATUSES.join(', ')}.`),
  credentialDefinitionId: z.string().min(1).max(300).optional().describe('The catalogue id or the ledger id.'),
  connectionId: z.string().min(1).max(100).optional(),
  externalId: z.string().trim().min(1).max(200).optional().describe('Case-insensitive contains match.'),
})
const settingView = z.object({ credentialDefinitionId: z.string(), required: z.boolean() })

export const issuanceRoutes = (deps: IssuanceRouteDeps): FastifyPluginAsyncZod => async (app) => {
  const tenant = (request: { tenant?: TenantContext }) => {
    const t = request.tenant as TenantContext
    assertTenantReady(t)
    return t
  }
  const consoleTenant = (request: { tenant?: TenantContext }) => tenant({ tenant: requireConsolePrincipal(request.tenant as TenantContext, 'this is managed from the console') })
  const load = async (t: TenantContext, id: string) => {
    const row = await findRequest(deps.db, t.id, id)
    if (row.type !== ISSUE_TYPE) throw notFound('issuance request')
    // Reading a request may close it (its time was up): drop its values now, not at the next sweep.
    if (row.status === 'expired' && row.body !== null) await deps.issuance.settle(t.id)
    return row
  }
  const tags = ['credentials']

  app.get(
    '/v1/issuance-requests',
    {
      schema: {
        tags,
        summary: 'List offers that wait for approval, and their outcomes',
        description: 'Newest first, paged. An offer of a credential definition that needs approval before issuing waits here until a person approves it in the console (it is then sent, and `credentialId` names the exchange), rejects it, or 7 days pass. The views carry no attribute values.',
        querystring: listQuery,
        response: { 200: pageOf(issuanceRequestView), 400: errorBody },
      },
    },
    async (request) => {
      const t = tenant(request)
      const q = request.query
      const filters: SQL[] = [eq(changeRequests.tenantId, t.id), eq(changeRequests.type, ISSUE_TYPE)]
      const asked = many(q.status)
      const unknown = asked.filter((s) => !(ISSUANCE_STATUSES as readonly string[]).includes(s))
      if (unknown.length > 0) throw new PlatformError(400, 'bad_request', `status must be one of ${ISSUANCE_STATUSES.join(', ')}`)
      // `approved` covers sent (`applied`) and the moment between approval and sending.
      const stored = asked.flatMap((s) => (s === 'approved' ? ['approved', 'applied'] : [s])) as (typeof changeRequests.status.enumValues)[number][]
      if (stored.length > 0) filters.push(inArray(changeRequests.status, stored))
      if (q.credentialDefinitionId) filters.push(or(sql`${changeRequests.payload}->>'credentialDefinitionId' = ${q.credentialDefinitionId}`, sql`${changeRequests.payload}->>'ledgerCredentialDefinitionId' = ${q.credentialDefinitionId}`)!)
      if (q.connectionId) filters.push(sql`${changeRequests.payload}->>'connectionId' = ${q.connectionId}`)
      if (q.externalId) filters.push(containsI(sql`${changeRequests.payload}->>'externalId'`, q.externalId))
      const page = await listPage(deps.db, { table: changeRequests, where: filters, page: q.page, pageSize: q.pageSize }, (where, limit, offset) =>
        deps.db.select().from(changeRequests).where(where).orderBy(...newestFirst(changeRequests.requestedAt, changeRequests.id)).limit(limit).offset(offset)
      )
      return { ...page, items: page.items.map(toIssuanceRequestView) }
    }
  )

  app.get(
    '/v1/issuance-requests/:id',
    { schema: { tags, summary: 'Get an offer that waits for approval', params: idParams, response: { 200: issuanceRequestView, 404: errorBody } } },
    async (request) => toIssuanceRequestView(await load(tenant(request), request.params.id))
  )

  app.post(
    '/v1/issuance-requests/:id/cancel',
    {
      schema: {
        tags,
        summary: 'Withdraw an offer that waits for approval',
        description: 'Only while it is `pending`. Any API key of the organisation may withdraw it; in the console, only the person who made the offer. `credential.issuance_request_changed` follows with `cancelled`.',
        params: idParams,
        response: { 200: issuanceRequestView, 403: errorBody, 404: errorBody, 409: errorBody },
      },
    },
    async (request) => {
      const t = tenant(request)
      const row = await load(t, request.params.id)
      if (row.status !== 'pending') throw new PlatformError(409, 'conflict', `this request is ${toIssuanceRequestView(row).status}, not pending`)
      // An API key acts for the backend, whichever key made the offer (keys are rotated).
      const actor = t.principal.kind === 'apiKey' ? { id: row.requestedBy, role: 'member' as const } : { id: t.principal.actor, label: t.principal.actorLabel, role: t.principal.role }
      await cancel(deps.db, row, actor)
      await deps.issuance.settle(t.id)
      return toIssuanceRequestView(await findRequest(deps.db, t.id, row.id))
    }
  )

  app.get(
    '/v1/issuance-requests/:id/details',
    {
      // Opening the values of a waiting offer is recorded, like a reveal.
      config: { auditRead: true },
      schema: {
        tags: [...tags, CONSOLE_ONLY_TAG],
        summary: 'The values of an offer that waits for approval',
        description: 'For the person who decides. The values are there while the request is open; they are dropped when it closes. Masked for operators unless a reason is given (`x-console-reveal-reason`), and always for auditors.',
        params: idParams,
        response: { 200: issuanceRequestDetailView, 403: errorBody, 404: errorBody },
      },
    },
    async (request) => {
      const t = consoleTenant(request)
      const row = await load(t, request.params.id)
      const connectionId = (row.payload as { connectionId?: string } | null)?.connectionId ?? ''
      const [connection] = await deps.db.select({ theirLabel: connections.theirLabel }).from(connections).where(and(eq(connections.tenantId, t.id), eq(connections.recordId, connectionId)))
      const view = toIssuanceRequestDetailView(row, connection?.theirLabel ?? null)
      return masked(request) ? { ...view, attributes: maskValue(view.attributes, MASK) as typeof view.attributes, connectionLabel: view.connectionLabel === null ? null : MASK } : view
    }
  )

  app.get(
    '/v1/issuance-requests/:id/photo',
    {
      config: { auditRead: true },
      schema: {
        tags: [...tags, CONSOLE_ONLY_TAG],
        summary: 'The reference photo of an offer that waits for approval',
        description: 'While the request is open. Not for auditors, and for operators only with a reason (`x-console-reveal-reason`).',
        params: idParams,
        response: { 200: z.object({ referenceImage: z.string() }), 403: errorBody, 404: errorBody },
      },
    },
    async (request) => {
      const t = consoleTenant(request)
      const row = await load(t, request.params.id)
      if (masked(request)) throw new PlatformError(403, 'reveal_required', 'give a reason to see the photo')
      const image = row.status === 'pending' || row.status === 'approved' ? (row.body as { biometric?: { referenceImage?: string } } | null)?.biometric?.referenceImage : undefined
      if (!image) throw notFound('photo')
      return { referenceImage: image }
    }
  )

  // --- the switch per credential definition ------------------------------------------------------
  app.get(
    '/v1/issuance-approval',
    {
      schema: {
        tags: ['catalogue'],
        summary: 'Credential definitions whose offers wait for approval',
        description: 'Catalogue ids. Offers of these definitions are not sent until a person approves each one.',
        response: { 200: z.object({ credentialDefinitionIds: z.array(z.string()) }) },
      },
    },
    async (request) => ({ credentialDefinitionIds: [...(await deps.issuance.requiredSet(tenant(request).id))].sort() })
  )

  app.get(
    '/v1/credential-definitions/:id/issuance-approval',
    { schema: { tags: ['catalogue'], summary: 'Whether offers of a credential definition wait for approval', params: z.object({ id: z.string().min(1).max(300) }), response: { 200: settingView, 404: errorBody } } },
    async (request) => {
      const t = tenant(request)
      const credDef = await resolveCredentialDefinition(deps.agent, t, request.params.id)
      return { credentialDefinitionId: credDef.id, required: await deps.issuance.required(t.id, credDef.id) }
    }
  )

  app.put(
    '/v1/credential-definitions/:id/issuance-approval',
    {
      config: { approval: 'catalogue.issuance_approval' },
      schema: {
        tags: ['catalogue', CONSOLE_ONLY_TAG],
        summary: 'Approve each credential of a definition before it is sent, or stop',
        description: 'On: every later offer of this definition waits for a person to approve it (`/v1/issuance-requests`); the backend gets `{ status: "awaiting-approval" }` instead of an exchange, so make sure it handles that first. Off: offers are sent at once again; requests already waiting stay and are decided as before. Switching off waits for a second person when the organisation requires approvals.',
        params: z.object({ id: z.string().min(1).max(300) }),
        body: z.object({ required: z.boolean() }),
        response: { 200: settingView, ...held, 403: errorBody, 404: errorBody },
      },
    },
    async (request) => {
      // Who may press it is the console's "Manage setup" action, as for the face-check policy.
      const t = consoleTenant(request)
      const credDef = await resolveCredentialDefinition(deps.agent, t, request.params.id)
      await deps.issuance.setRequired(t.id, credDef.id, request.body.required)
      return { credentialDefinitionId: credDef.id, required: request.body.required }
    }
  )
}
