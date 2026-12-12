/**
 * Approval before issuing (implement/36): the switch per credential definition, on the Catalogue page.
 * On: every later offer of the definition waits on the Approvals page's Credentials tab. Off: offers are
 * sent at once again. Switching off waits for a second person when the organization requires approvals.
 */
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { ShieldCheckIcon, ShieldOffIcon } from 'lucide-react'
import { toast } from 'sonner'

import { RowAction } from '@/components/row-action'
import { Badge } from '@/components/ui/badge'
import { announceHeld } from '@/lib/held'

import { portalApprovalsKey } from './approvals.queries'
import { setPortalIssuanceApproval } from './issuance.functions'

/** Shown in the definition's row when its offers wait for approval. */
export function IssuanceApprovalBadge({ required }: { required: boolean }) {
  return required ? (
    <Badge variant="outline" data-testid="issuance-approval-on">
      approved before sending
    </Badge>
  ) : (
    <span className="text-muted-foreground">sent at once</span>
  )
}

export function IssuanceApprovalAction({ credentialDefinitionId, label, required, organizationId, orgSlug }: { credentialDefinitionId: string; label: string; required: boolean; organizationId: string; orgSlug: string }) {
  const queryClient = useQueryClient()
  const change = useMutation({
    mutationFn: (next: boolean) => setPortalIssuanceApproval({ data: { organizationId, credentialDefinitionId, required: next } }),
    onSuccess: async (result, next) => {
      if (!announceHeld(result, queryClient)) toast.success(next ? `Offers of ${label} now wait for approval.` : `Offers of ${label} are sent at once again.`)
      await queryClient.invalidateQueries({ queryKey: portalApprovalsKey(orgSlug) })
    },
  })

  return required ? (
    <RowAction
      label="Stop approving each credential"
      icon={ShieldOffIcon}
      confirm={{
        title: `Send offers of ${label} at once again?`,
        description: 'Later offers go straight to the holder. Requests already waiting stay on the Approvals page and are decided as before. When your organization requires a second person, this waits for one.',
        confirmLabel: 'Send at once',
        destructive: true,
        onConfirm: () => change.mutateAsync(false),
      }}
    />
  ) : (
    <RowAction
      label="Approve each credential before it is sent"
      icon={ShieldCheckIcon}
      confirm={{
        title: `Approve each credential of ${label} before it is sent?`,
        description:
          'From now on every offer of this definition waits on the Approvals page (Credentials tab) until a person with "Approve credentials" approves it; one nobody decides expires after 7 days. Your backend gets { status: "awaiting-approval" } instead of a credential exchange, and the outcome later by webhook (credential.issuance_request_changed): make sure it handles both first.',
        confirmLabel: 'Approve each credential',
        onConfirm: () => change.mutateAsync(true),
      }}
    />
  )
}
