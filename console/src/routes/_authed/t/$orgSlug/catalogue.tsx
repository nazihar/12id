import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { createColumnHelper } from '@tanstack/react-table'
import { ArchiveIcon, ArchiveRestoreIcon, FileBadgeIcon } from 'lucide-react'
import { toast } from 'sonner'

import { DataTable } from '@/components/data-table/data-table'
import type { DataTableFeatures } from '@/components/data-table/data-table-features'
import { IdentifierPair } from '@/components/identifier-pair'
import { PageHeader } from '@/components/page-header'
import { RouteError } from '@/components/route-error'
import { RowAction, RowActions } from '@/components/row-action'
import { StateBadge } from '@/components/state-badge'
import { Badge } from '@/components/ui/badge'
import { publishCredentialDefinition, setSchemaDeprecated } from '@/features/portal/portal-data.functions'
import { portalCataloguePageQuery, portalKey } from '@/features/portal/portal.queries'
import { CredentialDefinitionPolicyAction } from '@/features/portal/biometric-policy-dialog'
import { PublishSchemaDialog } from '@/features/portal/publish-schema-dialog'
import { SelectFilter } from '@/components/data-table/list-toolbar'
import { useListPending } from '@/components/data-table/use-list-pending'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { type CatalogueSearch, catalogueSearch, catalogueStatusOptions } from '@/features/tenant-data/list.schemas'
import { RegistryCell } from '@/features/tenant-data/revocation'
import type { CredentialDefinitionRow, SchemaRow } from '@/features/tenant-data/types'
import { isFiltered, pagingFor, resetFor, parseListSearch, searchPatcher } from '@/lib/list-search'
import { canDo } from '@/lib/permissions'
import { announceHeld } from '@/lib/held'
import { PortalPendingChanges } from '@/features/approvals/pending-changes'
import { portalIssuanceApprovalQuery } from '@/features/approvals/approvals.queries'
import { IssuanceApprovalAction, IssuanceApprovalBadge } from '@/features/approvals/issuance-approval-switch'

export const Route = createFileRoute('/_authed/t/$orgSlug/catalogue')({
  validateSearch: parseListSearch(catalogueSearch),
  loaderDeps: ({ search }) => search,
  loader: ({ context, params, deps }) => context.queryClient.ensureQueryData(portalCataloguePageQuery(params.orgSlug, deps)),
  errorComponent: RouteError,
  component: PortalCataloguePage,
})

const schemaColumn = createColumnHelper<DataTableFeatures, SchemaRow>()
const definitionColumn = createColumnHelper<DataTableFeatures, CredentialDefinitionRow>()
const definitionColumns = definitionColumn.columns([
  definitionColumn.accessor((row) => `${row.schemaName} ${row.schemaVersion}`, { id: 'schema', header: 'Schema' }),
  definitionColumn.accessor('tag', { header: 'Tag' }),
  definitionColumn.accessor('status', { header: 'Status', cell: ({ getValue }) => <StateBadge state={getValue()} /> }),
  definitionColumn.display({ id: 'revocation', header: 'Revocation', cell: ({ row }) => <RegistryCell definition={row.original} /> }),
  definitionColumn.display({ id: 'ids', header: 'Identifiers', cell: ({ row }) => <IdentifierPair unqualified={row.original.credentialDefinitionId} qualified={row.original.qualifiedId} /> }),
])

function PortalCataloguePage() {
  const { orgSlug } = Route.useParams()
  const { organization } = Route.useRouteContext()
  const search = Route.useSearch()
  const onSearch = searchPatcher<CatalogueSearch>(Route.useNavigate())
  const fetching = useListPending()
  const { data } = useSuspenseQuery(portalCataloguePageQuery(orgSlug, search))
  const tab = search.tab ?? 'schemas'
  const canPublish = canDo(organization.permissions, { catalogue: ['publish'] })
  const canDeprecate = canDo(organization.permissions, { catalogue: ['deprecate'] })
  const canBiometrics = canDo(organization.permissions, { biometrics: ['update'] })
  // implement/36: which definitions' offers wait for approval before they are sent.
  const { data: issuanceApproval } = useQuery({ ...portalIssuanceApprovalQuery(orgSlug), enabled: tab === 'definitions' })
  const approvalRequired = new Set(issuanceApproval?.credentialDefinitionIds ?? [])
  const definitionColumnsWithPolicy = [
    ...definitionColumns,
    definitionColumn.display({ id: 'issuing', header: 'Issuing', cell: ({ row }) => (issuanceApproval ? <IssuanceApprovalBadge required={approvalRequired.has(row.original.id)} /> : null) }),
    ...(canBiometrics || canPublish
      ? [
          definitionColumn.display({
            id: 'actions',
            header: '',
            cell: ({ row }) => {
              const label = `${row.original.schemaName} ${row.original.schemaVersion}`
              return (
                <RowActions>
                  {/* Phase 6: a face-check policy per credential definition. */}
                  {canBiometrics && <CredentialDefinitionPolicyAction credentialDefinitionId={row.original.id} label={label} organizationId={organization.id} orgSlug={orgSlug} />}
                  {canPublish && issuanceApproval && row.original.status === 'published' && (
                    <IssuanceApprovalAction credentialDefinitionId={row.original.id} label={label} required={approvalRequired.has(row.original.id)} organizationId={organization.id} orgSlug={orgSlug} />
                  )}
                </RowActions>
              )
            },
          }),
        ]
      : []),
  ]
  const withDefinition = new Set(data.tab === 'schemas' ? data.withDefinition : [])
  const withRevocable = new Set(data.tab === 'schemas' ? data.withRevocableDefinition : [])
  // A schema with no definition gets its first ('default'); one whose definitions all predate revocation gets a
  // revocable one next to them (implement/32 decision 4). Otherwise there is nothing to publish.
  const publishTag = (schema: SchemaRow): 'default' | 'revocable' | null =>
    !canPublish || schema.status !== 'published' ? null : !withDefinition.has(schema.id) ? 'default' : !withRevocable.has(schema.id) ? 'revocable' : null

  const schemaColumns = schemaColumn.columns([
    schemaColumn.accessor('name', { header: 'Schema' }),
    schemaColumn.accessor('version', { header: 'Version' }),
    schemaColumn.accessor('status', { header: 'Status', cell: ({ getValue }) => <StateBadge state={getValue()} /> }),
    schemaColumn.display({
      id: 'attributes',
      header: 'Attributes',
      cell: ({ row }) => (
        <div className="flex max-w-sm flex-wrap gap-1">
          {(row.original.attributes ?? []).map((attribute) => (
            <Badge key={attribute} variant="outline">
              {attribute}
            </Badge>
          ))}
        </div>
      ),
    }),
    schemaColumn.display({ id: 'ids', header: 'Identifiers', cell: ({ row }) => <IdentifierPair unqualified={row.original.schemaId} qualified={row.original.qualifiedId} /> }),
    schemaColumn.display({
      id: 'actions',
      header: '',
      cell: ({ row }) => (
        <SchemaActions
          schema={row.original}
          organizationId={organization.id}
          orgSlug={orgSlug}
          publishTag={publishTag(row.original)}
          canDeprecate={canDeprecate && (row.original.status === 'published' || row.original.status === 'deprecated')}
        />
      ),
    }),
  ])

  const common = {
    paging: pagingFor(data.page, onSearch),
    onReset: resetFor(search, onSearch),
    search: { value: search.q, placeholder: tab === 'schemas' ? 'Search schema name' : 'Search schema name or tag', onChange: (q: string | undefined) => onSearch({ q }) },
    toolbar: <SelectFilter label="Status" options={catalogueStatusOptions} value={search.status} onChange={(status) => onSearch({ status })} />,
    fetching,
  }

  return (
    <section className="space-y-4">
      <PageHeader
        title="Catalogue"
        description="The schemas and credential definitions this organization has published on the ledger, newest first. Offers and proof requests use the wire identifier. One credential definition per schema, plus a revocable one next to a definition published before credentials could be revoked; publishing it lets your backend issue credentials of that schema."
        actions={canPublish && <PublishSchemaDialog organizationId={organization.id} orgSlug={orgSlug} />}
      />
      <PortalPendingChanges orgSlug={orgSlug} types={['catalogue.', 'biometrics.cred_def_policy']} />
      <Tabs value={tab} onValueChange={(next) => onSearch({ tab: next === 'schemas' ? undefined : 'definitions', q: undefined, status: undefined })}>
        <TabsList>
          <TabsTrigger value="schemas">Schemas</TabsTrigger>
          <TabsTrigger value="definitions">Credential definitions</TabsTrigger>
        </TabsList>
      </Tabs>
      {data.tab !== tab ? (
        <p className="text-sm text-muted-foreground">Loading…</p>
      ) : data.tab === 'schemas' ? (
        <DataTable columns={schemaColumns} data={data.page.items} emptyMessage={isFiltered(search) ? 'No schemas match.' : 'No schemas published.'} testId="schemas-table" {...common} />
      ) : (
        <DataTable columns={definitionColumnsWithPolicy} data={data.page.items} emptyMessage={isFiltered(search) ? 'No credential definitions match.' : 'No credential definitions published.'} testId="definitions-table" {...common} />
      )}
    </section>
  )
}

function SchemaActions({ schema, organizationId, orgSlug, publishTag, canDeprecate }: { schema: SchemaRow; organizationId: string; orgSlug: string; publishTag: 'default' | 'revocable' | null; canDeprecate: boolean }) {
  const queryClient = useQueryClient()
  const refresh = () => queryClient.invalidateQueries({ queryKey: portalKey(orgSlug, 'catalogue') })
  const define = useMutation({
    mutationFn: () => publishCredentialDefinition({ data: { organizationId, schemaId: schema.id, tag: publishTag ?? 'default' } }),
    onSuccess: async (published) => {
      if (announceHeld(published, queryClient)) return
      toast.success(`Credential definition for ${schema.name} ${schema.version} published.`)
      await refresh()
    },
  })
  const deprecate = useMutation({
    mutationFn: (deprecated: boolean) => setSchemaDeprecated({ data: { organizationId, schemaId: schema.id, deprecated } }),
    onSuccess: async (_, deprecated) => {
      toast.success(deprecated ? `${schema.name} ${schema.version} no longer accepts new offers.` : `${schema.name} ${schema.version} is active again.`)
      await refresh()
    },
  })
  const label = `${schema.name} ${schema.version}`
  return (
    <RowActions>
      {publishTag && (
        <RowAction
          label={publishTag === 'revocable' ? 'Publish a revocable credential definition' : 'Publish credential definition'}
          icon={FileBadgeIcon}
          confirm={{
            title: publishTag === 'revocable' ? `Publish a revocable credential definition for ${label}?` : `Publish the credential definition for ${label}?`,
            description:
              publishTag === 'revocable'
                ? 'This schema’s definition was published before credentials could be revoked. The new one (tag "revocable") sits next to it: point your backend’s offers at it, and issue holders their credentials again. Proof templates that name the schema accept both until the old credentials expire. Writing on the ledger cannot be undone.'
                : 'Writes the definition and its first revocation registry on the ledger, which cannot be undone. Credentials of this schema can be issued afterwards, and revoked or suspended.',
            confirmLabel: 'Publish on the ledger',
            pendingLabel: 'Publishing…',
            onConfirm: () => define.mutateAsync(),
          }}
        />
      )}
      {canDeprecate &&
        (schema.status === 'deprecated' ? (
          <RowAction
            label="Reactivate"
            icon={ArchiveRestoreIcon}
            confirm={{
              title: `Reactivate ${label}?`,
              description: 'New credential offers with this schema are accepted again.',
              confirmLabel: 'Reactivate',
              onConfirm: () => deprecate.mutateAsync(false),
            }}
          />
        ) : (
          <RowAction
            label="Deprecate"
            icon={ArchiveIcon}
            confirm={{
              title: `Deprecate ${label}?`,
              description: 'New credential offers with this schema are refused. Credentials already issued stay valid, and proof templates that accept all versions keep working. You can reactivate it later.',
              confirmLabel: 'Deprecate',
              destructive: true,
              onConfirm: () => deprecate.mutateAsync(true),
            }}
          />
        ))}
    </RowActions>
  )
}
