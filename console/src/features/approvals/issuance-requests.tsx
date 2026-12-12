/**
 * Approval before issuing (implement/36, MTB row 6.100): the Approvals page's Credentials tab.
 *
 * Offers of a credential definition that needs approval wait here. The list carries no values; a person
 * with "Approve credentials" opens one to check the values and the reference photo (platform-api records
 * the read), then approves it (the offer goes to the holder at once) or rejects it with a reason (the
 * backend receives it). Several can be decided at once: each is decided on its own and the outcome of
 * each is reported.
 */
import { type QueryKey, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { type RowSelectionState, createColumnHelper } from '@tanstack/react-table'
import { CheckIcon, FileSearchIcon, XIcon } from 'lucide-react'
import { useId, useState } from 'react'
import { toast } from 'sonner'

import { ConfirmDialog } from '@/components/confirm-dialog'
import { DataTable } from '@/components/data-table/data-table'
import type { DataTableFeatures } from '@/components/data-table/data-table-features'
import { SelectFilter } from '@/components/data-table/list-toolbar'
import { RowAction, RowActions } from '@/components/row-action'
import { StateBadge } from '@/components/state-badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { formatDateTime } from '@/lib/format'
import type { Page } from '@/lib/list-search'

import type { IssuanceApproval, IssuanceRequestRow } from './approvals.queries'
import { portalIssuanceRequestQuery } from './approvals.queries'
import type { ApprovalSearch } from './approvals.schemas'
import { decidePortalIssuance } from './issuance.functions'
import { type IssuanceStatus, issuanceStatusOptions, issuanceStatusText, photoSource } from './issuance.schemas'

interface IssuanceRequestsProps {
  orgSlug: string
  organizationId: string
  data: Page<IssuanceRequestRow>
  approval: IssuanceApproval
  search: ApprovalSearch
  onSearch: (patch: Partial<ApprovalSearch>) => void
  fetching: boolean
  /** The viewer holds "Approve credentials": opens values, decides. */
  canDecide: boolean
  invalidateKey: QueryKey
}

type Decision = { action: 'approve' } | { action: 'reject'; reason: string }

const column = createColumnHelper<DataTableFeatures, IssuanceRequestRow>()
const credentialName = (row: Pick<IssuanceRequestRow, 'schemaName' | 'schemaVersion'>) => `${row.schemaName} ${row.schemaVersion}`
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

export function IssuanceRequests({ orgSlug, organizationId, data, approval, search, onSearch, fetching, canDecide, invalidateKey }: IssuanceRequestsProps) {
  const queryClient = useQueryClient()
  const [selected, setSelected] = useState<RowSelectionState>({})
  const [opened, setOpened] = useState<string | null>(null)
  const status: IssuanceStatus = search.status ?? 'pending'
  const selectable = canDecide && status === 'pending'
  const ids = Object.keys(selected)

  const decide = useMutation({
    mutationFn: async ({ ids, decision }: { ids: string[]; decision: Decision }) => decidePortalIssuance({ data: { organizationId, ids, action: decision.action, reason: decision.action === 'reject' ? decision.reason : undefined } }),
    onSuccess: async (results, { decision }) => {
      const done = results.filter((result) => result.ok)
      const failed = results.filter((result) => !result.ok)
      const verb = decision.action === 'approve' ? 'Approved and sent' : 'Rejected'
      if (done.length > 0) toast.success(`${verb}: ${plural(done.length, 'credential')}.`)
      // A request decided a moment ago by someone else, or withdrawn, is reported and left alone.
      if (failed.length > 0) toast.error(`${plural(failed.length, 'credential')} not ${decision.action === 'approve' ? 'approved' : 'rejected'}: ${[...new Set(failed.map((result) => result.error ?? 'refused'))].join('; ')}`)
      setSelected({})
      await queryClient.invalidateQueries({ queryKey: invalidateKey })
    },
  })
  const decideIds = (ids: string[], decision: Decision) => decide.mutateAsync({ ids, decision })

  const columns = column.columns([
    ...(selectable
      ? [
          column.display({
            id: 'select',
            header: ({ table }) => (
              <Checkbox
                checked={table.getIsAllPageRowsSelected()}
                indeterminate={table.getIsSomePageRowsSelected() && !table.getIsAllPageRowsSelected()}
                onCheckedChange={(value) => table.toggleAllPageRowsSelected(Boolean(value))}
                aria-label="Select all on this page"
              />
            ),
            cell: ({ row }) => <Checkbox checked={row.getIsSelected()} disabled={!row.getCanSelect()} onCheckedChange={(value) => row.toggleSelected(Boolean(value))} aria-label="Select this credential" />,
          }),
        ]
      : []),
    column.accessor('requestedAt', { header: 'Asked', cell: ({ getValue }) => formatDateTime(getValue()) }),
    column.accessor((row) => credentialName(row), { id: 'credential', header: 'Credential' }),
    column.accessor('externalId', { header: 'Reference', cell: ({ getValue }) => getValue() ?? '—' }),
    column.accessor((row) => row.requestedByLabel ?? '', { id: 'by', header: 'Asked by', cell: ({ getValue }) => getValue() || '—' }),
    column.accessor('status', {
      header: 'State',
      cell: ({ row }) => (
        <span className="block">
          <StateBadge state={row.original.status} />
          <span className="mt-0.5 block max-w-xs text-xs whitespace-normal text-muted-foreground">{row.original.reason ?? issuanceStatusText(row.original.status)}</span>
        </span>
      ),
    }),
    status === 'pending'
      ? column.accessor('expiresAt', { header: 'Expires', cell: ({ getValue }) => formatDateTime(getValue()) })
      : column.accessor('decidedAt', { header: 'Decided', cell: ({ getValue }) => (getValue() ? formatDateTime(getValue()) : '—') }),
    column.display({
      id: 'actions',
      header: '',
      cell: ({ row }) => {
        const request = row.original
        if (!canDecide) return null
        return (
          <RowActions>
            <RowAction label="Open" icon={FileSearchIcon} onClick={() => setOpened(request.id)} />
            {request.status === 'pending' && (
              <RowAction
                label="Approve"
                icon={CheckIcon}
                confirm={{
                  title: `Approve: ${credentialName(request)}?`,
                  description: `For ${request.externalId ?? 'this connection'}. The offer is sent to the holder at once. Open it first to check the values.`,
                  confirmLabel: 'Approve and send',
                  pendingLabel: 'Sending…',
                  onConfirm: () => decideIds([request.id], { action: 'approve' }),
                }}
              />
            )}
            {request.status === 'pending' && <RejectAction title={`Reject: ${credentialName(request)}?`} onReject={(reason) => decideIds([request.id], { action: 'reject', reason })} />}
          </RowActions>
        )
      },
    }),
  ])

  const definitionOptions = approval.definitions.map((definition) => ({ value: definition.id, label: definition.label }))

  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        {approval.credentialDefinitionIds.length === 0
          ? 'No credential definition needs approval: every offer is sent at once. Switch it on per definition on the Catalogue page.'
          : `Offers of ${plural(approval.credentialDefinitionIds.length, 'credential definition')} wait here until a person approves them; nothing reaches the holder before. A request nobody decides expires after 7 days.`}
      </p>
      {selectable && ids.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border bg-muted/50 px-3 py-2 text-sm" data-testid="issuance-bulk">
          <span className="font-medium">{plural(ids.length, 'credential')} selected</span>
          <ConfirmDialog
            trigger={<Button size="sm">Approve selected</Button>}
            title={`Approve ${plural(ids.length, 'credential')}?`}
            description="Each offer is sent to its holder at once. One that someone else decided a moment ago is left as it is and reported."
            confirmLabel="Approve and send"
            pendingLabel="Sending…"
            onConfirm={() => decideIds(ids, { action: 'approve' })}
          />
          <RejectAction title={`Reject ${plural(ids.length, 'credential')}?`} onReject={(reason) => decideIds(ids, { action: 'reject', reason })} trigger={<Button size="sm" variant="outline">Reject selected</Button>} />
          <Button size="sm" variant="ghost" onClick={() => setSelected({})}>
            Clear
          </Button>
        </div>
      )}
      <DataTable
        columns={columns}
        data={data.items}
        selection={selectable ? { value: selected, onChange: setSelected, getRowId: (row) => row.id, canSelect: (row) => row.status === 'pending' } : undefined}
        paging={{ page: data.page, pageSize: data.pageSize, total: data.total, onChange: (next) => { setSelected({}); onSearch({ page: next.page && next.page > 1 ? next.page : undefined, pageSize: next.pageSize }) } }}
        search={{ value: search.q, placeholder: 'Search reference (externalId)', onChange: (q) => { setSelected({}); onSearch({ q, page: undefined }) } }}
        toolbar={
          <>
            <SelectFilter label="State" options={issuanceStatusOptions} value={search.status} onChange={(next) => { setSelected({}); onSearch({ status: next, page: undefined }) }} testId="issuance-status" />
            {definitionOptions.length > 1 && <SelectFilter label="Credential" options={definitionOptions} value={search.definition} onChange={(definition) => { setSelected({}); onSearch({ definition, page: undefined }) }} />}
          </>
        }
        onReset={search.q || search.status || search.definition ? () => { setSelected({}); onSearch({ q: undefined, status: undefined, definition: undefined, page: undefined }) } : undefined}
        emptyMessage={status === 'pending' ? 'No credential waits for approval.' : 'No credential matches.'}
        testId="issuance-requests"
        fetching={fetching}
      />
      {opened && <IssuanceRequestDialog orgSlug={orgSlug} id={opened} onClose={() => setOpened(null)} onDecide={(decision) => decideIds([opened], decision)} />}
    </div>
  )
}

/** Rejecting needs a reason: the backend receives it with the outcome. */
function RejectAction({ title, onReject, trigger }: { title: string; onReject: (reason: string) => Promise<unknown>; trigger?: React.ReactElement }) {
  const reasonId = useId()
  const [reason, setReason] = useState('')
  const confirm = {
    title,
    description: 'Nothing is sent to the holder. Your backend receives the reason with the outcome.',
    confirmLabel: 'Reject',
    pendingLabel: 'Rejecting…',
    destructive: true,
    onConfirm: async () => {
      const trimmed = reason.trim()
      if (trimmed.length < 3) throw new Error('Say why: your backend receives the reason.')
      await onReject(trimmed)
      setReason('')
    },
    children: (
      <div className="grid gap-1.5">
        <Label htmlFor={reasonId}>Reason (required)</Label>
        <Textarea id={reasonId} value={reason} maxLength={500} onChange={(event) => setReason(event.target.value)} placeholder="What is wrong with it" />
      </div>
    ),
  }
  return trigger ? <ConfirmDialog trigger={trigger} {...confirm} /> : <RowAction label="Reject" icon={XIcon} confirm={confirm} />
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="contents">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </div>
  )
}

/** One request with its values and photo, read when opened (platform-api records the read). */
function IssuanceRequestDialog({ orgSlug, id, onClose, onDecide }: { orgSlug: string; id: string; onClose: () => void; onDecide: (decision: Decision) => Promise<unknown> }) {
  const { data: request, error, isPending } = useQuery(portalIssuanceRequestQuery(orgSlug, id))
  const decideAndClose = async (decision: Decision) => {
    await onDecide(decision)
    onClose()
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[calc(100svh-2rem)] overflow-y-auto overscroll-contain sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{request ? credentialName(request) : 'Credential'}</DialogTitle>
          <DialogDescription>{request ? issuanceStatusText(request.status) : 'Loading…'}</DialogDescription>
        </DialogHeader>
        {error && <p className="text-sm text-destructive">{error.message}</p>}
        {isPending && <p className="text-sm text-muted-foreground">Loading…</p>}
        {request && (
          <div className="space-y-4 text-sm" data-testid="issuance-request">
            <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1">
              <Fact label="Holder">{request.connectionLabel ?? '—'}</Fact>
              <Fact label="Reference">{request.externalId ?? '—'}</Fact>
              <Fact label="Asked by">
                {request.requestedByLabel ?? request.requestedBy}, {formatDateTime(request.requestedAt)}
              </Fact>
              {request.decidedAt && (
                <Fact label="Decided">
                  {request.decidedByLabel ?? '—'}, {formatDateTime(request.decidedAt)}
                </Fact>
              )}
              {request.reason && <Fact label="Reason">{request.reason}</Fact>}
              {request.status === 'pending' && <Fact label="Expires">{formatDateTime(request.expiresAt)}</Fact>}
            </dl>
            {request.attributes ? (
              <div className="space-y-1">
                <h3 className="text-xs font-medium text-muted-foreground">Values to be issued</h3>
                <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 rounded-md bg-muted p-3" data-testid="issuance-attributes">
                  {Object.entries(request.attributes).map(([name, value]) => (
                    <Fact key={name} label={name}>
                      <span className="font-mono text-xs">{value}</span>
                    </Fact>
                  ))}
                </dl>
              </div>
            ) : (
              <p className="text-muted-foreground">The values were dropped when the request closed.</p>
            )}
            {request.photo && (
              <div className="space-y-1">
                <h3 className="text-xs font-medium text-muted-foreground">Reference photo for the face check</h3>
                <img src={photoSource(request.photo)} alt="Reference photo sent with the offer" className="max-h-64 rounded-md border" data-testid="issuance-photo" />
              </div>
            )}
          </div>
        )}
        {request?.status === 'pending' && !request.mine && (
          <DialogFooter>
            <RejectAction title={`Reject: ${credentialName(request)}?`} onReject={(reason) => decideAndClose({ action: 'reject', reason })} trigger={<Button variant="outline">Reject</Button>} />
            <ConfirmDialog
              trigger={<Button>Approve and send</Button>}
              title={`Approve: ${credentialName(request)}?`}
              description="The offer is sent to the holder at once, with these values."
              confirmLabel="Approve and send"
              pendingLabel="Sending…"
              onConfirm={() => decideAndClose({ action: 'approve' })}
            />
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  )
}
