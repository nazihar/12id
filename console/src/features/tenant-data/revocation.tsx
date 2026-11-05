/**
 * Credential revocation UI (implement/32), shared by the exchange lists and the customer page:
 *   - the revocation badge of an issued credential (nothing for one that is not revocable);
 *   - Suspend, Reinstate and Revoke on a row, each with a reason, through the caller's callback.
 *
 * A change takes effect once it is on the ledger, usually within seconds; until then the badge says
 * suspending / reinstating / revoking. Reinstate can be held for a second person (approvals on).
 */
import { type QueryKey, useMutation, useQueryClient } from '@tanstack/react-query'
import { BanIcon, PauseCircleIcon, PlayCircleIcon } from 'lucide-react'
import { useId, useState } from 'react'
import { toast } from 'sonner'

import { RowAction } from '@/components/row-action'
import { StateBadge } from '@/components/state-badge'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { formatDateTime } from '@/lib/format'
import { announceHeld } from '@/lib/held'

import type { CredentialDefinitionRow, CredentialRow } from './types'

export type RevocationOp = 'revoke' | 'suspend' | 'reinstate'
export type Revocation = NonNullable<CredentialRow['revocation']>

export interface Revoker {
  change: (op: RevocationOp, id: string, reason: string | undefined) => Promise<unknown>
  invalidateKey: QueryKey
}

/** What a verifier sees, in the console's words. */
const STATUS_LABEL: Record<Revocation['status'], string> = {
  active: 'valid',
  suspending: 'suspending',
  suspended: 'suspended',
  reinstating: 'reinstating',
  revoking: 'revoking',
  revoked: 'revoked',
}

export function RevocationBadge({ revocation }: { revocation: CredentialRow['revocation'] }) {
  if (!revocation) return <span className="text-muted-foreground">—</span>
  const title = [revocation.changedAt && `Changed on the ledger ${formatDateTime(revocation.changedAt)}`, revocation.reason && `Reason: ${revocation.reason}`].filter(Boolean).join('\n')
  return (
    <span title={title || undefined} data-testid="revocation-badge">
      <StateBadge state={STATUS_LABEL[revocation.status]} />
    </span>
  )
}

const COPY: Record<RevocationOp, { label: string; title: string; description: string; confirm: string; pending: string; done: string; destructive: boolean }> = {
  suspend: {
    label: 'Suspend credential',
    title: 'Suspend this credential?',
    description: 'Proof requests stop accepting it within seconds, until it is reinstated. A verifier cannot tell a suspended credential from a revoked one. The credential stays in the holder’s wallet.',
    confirm: 'Suspend',
    pending: 'Suspending…',
    done: 'Credential suspended; it takes effect once it is on the ledger.',
    destructive: true,
  },
  reinstate: {
    label: 'Reinstate credential',
    title: 'Reinstate this credential?',
    description: 'Proof requests accept it again within seconds. When your organisation requires approval, a second person has to approve this first.',
    confirm: 'Reinstate',
    pending: 'Reinstating…',
    done: 'Credential reinstated; it takes effect once it is on the ledger.',
    destructive: false,
  },
  revoke: {
    label: 'Revoke credential',
    title: 'Revoke this credential for good?',
    description: 'Proof requests stop accepting it within seconds. This cannot be undone: to give the holder a valid credential again, issue a new one.',
    confirm: 'Revoke',
    pending: 'Revoking…',
    done: 'Credential revoked; it takes effect once it is on the ledger.',
    destructive: true,
  },
}

const ICON = { suspend: PauseCircleIcon, reinstate: PlayCircleIcon, revoke: BanIcon } as const

function RevocationAction({ op, id, revoker }: { op: RevocationOp; id: string; revoker: Revoker }) {
  const queryClient = useQueryClient()
  const reasonId = useId()
  const [reason, setReason] = useState('')
  const copy = COPY[op]
  const mutation = useMutation({
    mutationFn: () => revoker.change(op, id, reason.trim() || undefined),
    onSuccess: async (result) => {
      setReason('')
      if (!announceHeld(result, queryClient)) toast.success(copy.done)
      await queryClient.invalidateQueries({ queryKey: revoker.invalidateKey })
    },
  })
  return (
    <RowAction
      label={copy.label}
      icon={ICON[op]}
      confirm={{
        title: copy.title,
        description: copy.description,
        confirmLabel: copy.confirm,
        pendingLabel: copy.pending,
        destructive: copy.destructive,
        onConfirm: () => mutation.mutateAsync(),
        children: (
          <div className="grid gap-1.5">
            <Label htmlFor={reasonId}>Reason (optional)</Label>
            <Textarea id={reasonId} value={reason} maxLength={500} onChange={(event) => setReason(event.target.value)} placeholder="e.g. account closed" />
            <p className="text-xs text-muted-foreground">Kept with the credential and in the audit log; erased with the personal data.</p>
          </div>
        ),
      }}
    />
  )
}

/** The actions that apply to the credential's state; none while a change is on its way, or once revoked. */
export function RevocationActions({ row, revoker }: { row: CredentialRow; revoker: Revoker }) {
  const status = row.revocation?.status
  if (status === 'active') return [<RevocationAction key="suspend" op="suspend" id={row.id} revoker={revoker} />, <RevocationAction key="revoke" op="revoke" id={row.id} revoker={revoker} />]
  if (status === 'suspended') return [<RevocationAction key="reinstate" op="reinstate" id={row.id} revoker={revoker} />, <RevocationAction key="revoke" op="revoke" id={row.id} revoker={revoker} />]
  return null
}

type Registries = NonNullable<CredentialDefinitionRow['registries']>

/**
 * A credential definition's revocation, for the catalogue: not revocable (published before implement/32), or how full
 * its registries are. A definition issues only while one of them is active with room; the next one is made at 80%.
 */
export function RegistryCell({ definition }: { definition: CredentialDefinitionRow }) {
  if (!definition.revocable) return <span className="text-muted-foreground">Not revocable</span>
  const registries: Registries = definition.registries ?? []
  const capacity = registries.reduce((sum, r) => sum + r.size - 1, 0)
  const used = registries.reduce((sum, r) => sum + r.used, 0)
  const room = registries.some((r) => r.status === 'active' && r.used < r.size - 1)
  const failing = registries.find((r) => r.lastError)
  const title = registries.map((r) => `registry ${r.tag}: ${r.status}, ${r.used} of ${r.size - 1} used${r.lastError ? ` (${r.lastError})` : ''}`).join('\n')
  return (
    <span className="flex items-center gap-1.5 text-sm" title={title || undefined} data-testid="registry-cell">
      {room ? <StateBadge state="valid" /> : <StateBadge state={failing ? 'failed' : 'pending'} />}
      <span className="text-muted-foreground">{room ? `${used.toLocaleString()} of ${capacity.toLocaleString()} issued` : failing ? 'Cannot issue: publish it again to resume its registry' : 'Registry being created'}</span>
    </span>
  )
}

/** Whether the row has any revocation action for this viewer. */
export const canChangeRevocation = (row: CredentialRow, revoker?: Revoker) => Boolean(revoker && (row.revocation?.status === 'active' || row.revocation?.status === 'suspended'))
