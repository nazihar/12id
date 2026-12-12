/**
 * Approval before issuing (implement/36, MTB row 6.100), the portal's server functions.
 *
 * platform-api holds each offer as a `credential.issue` change request. Reading the list needs only
 * membership (it carries no values); opening one shows the values and the reference photo, so it needs
 * "Approve credentials", like deciding. Decisions go through the bulk route with the type named, so this
 * action never decides any other kind of change, and "Approve changes" never decides a credential
 * (`decide` in approvals.functions.ts refuses it).
 *
 * The switch per credential definition is "Manage setup" (`catalogue: ['publish']`), as the face-check
 * policy of a definition is.
 */
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'

import { assertSameOrganization, organizationInput } from '@/features/portal/organization-input'
import { allPages, pageParams } from '@/lib/list-search'
import { tenantMiddleware } from '@/server/middleware'
import { platformFor, unwrap, unwrapHeld } from '@/server/platform.server'

import { ISSUE_TYPE, issuanceDecisionInput, issuanceListSearch } from './issuance.schemas'

/** One page of offers that wait, or of their outcomes. `q` searches `externalId`. */
export const listPortalIssuanceRequests = createServerFn({ method: 'GET' })
  .middleware([tenantMiddleware()])
  .validator(issuanceListSearch)
  .handler(async ({ context, data }) => {
    const { page, pageSize, q } = pageParams(data)
    return unwrap(
      await platformFor(context.principal).GET('/v1/issuance-requests', {
        params: { query: { page, pageSize, status: [data.status ?? 'pending'], externalId: q, credentialDefinitionId: data.definition } },
      })
    )
  })

/**
 * The credential definitions whose offers wait for approval, with their names, for the switch on the
 * Catalogue page and the tab's filter.
 */
export const getPortalIssuanceApproval = createServerFn({ method: 'GET' })
  .middleware([tenantMiddleware()])
  .handler(async ({ context }) => {
    const platform = platformFor(context.principal)
    const [{ credentialDefinitionIds }, definitions] = await Promise.all([
      platform.GET('/v1/issuance-approval').then(unwrap),
      // The names come from agent-service's catalogue. The Approvals page must open while agent-service is
      // unreachable, so without them the tab only loses its definition filter.
      allPages(async (page) => unwrap(await platform.GET('/v1/credential-definitions', { params: { query: { page, pageSize: 100 } } }))).catch(() => []),
    ])
    const required = new Set(credentialDefinitionIds)
    return {
      credentialDefinitionIds,
      definitions: definitions.filter((d) => required.has(d.id)).map((d) => ({ id: d.id, label: `${d.schemaName} ${d.schemaVersion} · ${d.tag}` })),
    }
  })

/** Switching on is immediate; switching off waits for a second person when the organization requires approvals. */
export const setPortalIssuanceApproval = createServerFn({ method: 'POST' })
  .middleware([tenantMiddleware({ catalogue: ['publish'] })])
  .validator(organizationInput.extend({ credentialDefinitionId: z.string().min(1).max(300), required: z.boolean() }))
  .handler(async ({ context, data }) => {
    assertSameOrganization(context.organization.id, data.organizationId)
    return unwrapHeld(
      await platformFor(context.principal).PUT('/v1/credential-definitions/{id}/issuance-approval', { params: { path: { id: data.credentialDefinitionId } }, body: { required: data.required } })
    )
  })

/**
 * One offer with its values and, while it waits, its reference photo. platform-api records each read in
 * its audit log, as it does for every view of personal data.
 */
export const getPortalIssuanceRequest = createServerFn({ method: 'GET' })
  .middleware([tenantMiddleware({ credentialIssue: ['decide'] })])
  .validator(z.object({ id: z.uuid() }))
  .handler(async ({ context, data }) => {
    const platform = platformFor(context.principal)
    const at = { params: { path: { id: data.id } } }
    const request = unwrap(await platform.GET('/v1/issuance-requests/{id}/details', at))
    const photo = request.referenceImage && request.status === 'pending' ? unwrap(await platform.GET('/v1/issuance-requests/{id}/photo', at)).referenceImage : null
    return { ...request, mine: request.requestedBy === context.principal.actor, photo }
  })

/** Approve or reject one or several offers; each is decided on its own and the answer lists each outcome. */
export const decidePortalIssuance = createServerFn({ method: 'POST' })
  .middleware([tenantMiddleware({ credentialIssue: ['decide'] })])
  .validator(organizationInput.extend(issuanceDecisionInput.shape))
  .handler(async ({ context, data }) => {
    assertSameOrganization(context.organization.id, data.organizationId)
    if (data.action === 'reject' && !data.reason) throw new Error('Say why you reject it: your backend receives the reason.')
    const { results } = unwrap(
      await platformFor(context.principal).POST('/v1/change-requests/decide', { body: { ids: data.ids, decision: data.action, reason: data.reason, type: ISSUE_TYPE } })
    )
    return results.map((result) => ({ id: result.id, ok: result.ok, status: result.request?.status ?? null, error: result.error }))
  })
