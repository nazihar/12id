import { useQuery, useSuspenseQuery } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'

import { useListPending } from '@/components/data-table/use-list-pending'
import { RouteError } from '@/components/route-error'
import { ApprovalsBody } from '@/features/approvals/approvals-body'
import { applyPortalChange, cancelPortalChange, decidePortalChange, setPortalApprovals } from '@/features/approvals/approvals.functions'
import { portalApprovalsKey, portalApprovalsQuery, portalChangeRequestsQuery, portalIssuanceApprovalQuery, portalIssuanceRequestsQuery } from '@/features/approvals/approvals.queries'
import { IssuanceRequests } from '@/features/approvals/issuance-requests'
import { type ApprovalSearch, approvalSearch } from '@/features/approvals/approvals.schemas'
import { parseListSearch, searchPatcher } from '@/lib/list-search'
import { canDo } from '@/lib/permissions'

// Approval by a second person (implement/22-console-feedback.md C19), for an organization: the
// switch, what waits and what was decided. Members read; owners and admins decide. The Credentials tab
// (implement/36) lists offers that wait before they are sent; "Approve credentials" decides them.
export const Route = createFileRoute('/_authed/t/$orgSlug/approvals')({
  validateSearch: parseListSearch(approvalSearch),
  loaderDeps: ({ search }): ApprovalSearch => search,
  loader: ({ context, params, deps }) =>
    Promise.all([
      context.queryClient.ensureQueryData(portalApprovalsQuery(params.orgSlug)),
      context.queryClient.ensureQueryData(portalIssuanceApprovalQuery(params.orgSlug)),
      deps.tab === 'credentials' ? context.queryClient.ensureQueryData(portalIssuanceRequestsQuery(params.orgSlug, issuanceSearch(deps))) : context.queryClient.ensureQueryData(portalChangeRequestsQuery(params.orgSlug, deps)),
    ]),
  errorComponent: RouteError,
  component: PortalApprovalsPage,
})

const issuanceSearch = ({ page, pageSize, q, status, definition }: ApprovalSearch) => ({ page, pageSize, q, status, definition })

function PortalApprovalsPage() {
  const { orgSlug } = Route.useParams()
  const { organization } = Route.useRouteContext()
  const search = Route.useSearch()
  const onSearch = searchPatcher<ApprovalSearch>(Route.useNavigate())
  const fetching = useListPending()
  const { data: overview } = useSuspenseQuery(portalApprovalsQuery(orgSlug))
  const onCredentials = search.tab === 'credentials'
  // Only the open tab's list is read; the other stays empty.
  const { data } = useQuery({ ...portalChangeRequestsQuery(orgSlug, search), enabled: !onCredentials })
  const { data: issuance } = useQuery({ ...portalIssuanceRequestsQuery(orgSlug, issuanceSearch(search)), enabled: onCredentials })
  const { data: issuanceApproval } = useSuspenseQuery(portalIssuanceApprovalQuery(orgSlug))
  const organizationId = organization.id
  const EMPTY = { items: [], total: 0, page: 1, pageSize: 25 }
  const canDecide = canDo(organization.permissions, { approval: ['decide'] })
  // A member can ask for nothing that is held, so has nothing of their own to cancel or apply.
  const canAsk = organization.role !== 'member'

  return (
    <ApprovalsBody
      scope="organization"
      overview={overview}
      data={data ?? EMPTY}
      search={search}
      onSearch={onSearch}
      fetching={fetching}
      invalidateKey={portalApprovalsKey(orgSlug)}
      credentials={
        <IssuanceRequests
          orgSlug={orgSlug}
          organizationId={organizationId}
          data={issuance ?? EMPTY}
          approval={issuanceApproval}
          search={search}
          onSearch={onSearch}
          fetching={fetching}
          canDecide={canDo(organization.permissions, { credentialIssue: ['decide'] })}
          invalidateKey={portalApprovalsKey(orgSlug)}
        />
      }
      actions={{
        setRequired: canDo(organization.permissions, { approval: ['configure'] }) ? (required) => setPortalApprovals({ data: { organizationId, required } }) : undefined,
        decide: canDecide ? (id, action, reason) => decidePortalChange({ data: { organizationId, id, action, reason } }) : undefined,
        cancel: canAsk ? (id) => cancelPortalChange({ data: { organizationId, id } }) : undefined,
        apply: canAsk ? (id) => applyPortalChange({ data: { organizationId, id } }) : undefined,
      }}
    />
  )
}
