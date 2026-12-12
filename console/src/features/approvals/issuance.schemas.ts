/**
 * Approval before issuing (implement/36, MTB row 6.100): the Credentials tab's URL state and wording.
 * Client-safe.
 */
import { z } from 'zod'

import { listSearch } from '@/lib/list-search'

/** The change-request type platform-api stores a held offer as. */
export const ISSUE_TYPE = 'credential.issue'

export const ISSUANCE_STATUSES = ['pending', 'approved', 'rejected', 'cancelled', 'expired', 'failed'] as const
export type IssuanceStatus = (typeof ISSUANCE_STATUSES)[number]

export const issuanceStatusOptions = [
  { value: 'pending', label: 'Waiting' },
  { value: 'approved', label: 'Approved and sent' },
  { value: 'rejected', label: 'Rejected' },
  { value: 'cancelled', label: 'Withdrawn' },
  { value: 'expired', label: 'Expired' },
  { value: 'failed', label: 'Could not be sent' },
] as const satisfies ReadonlyArray<{ value: IssuanceStatus; label: string }>

/** The Credentials tab's filters; `status` absent means waiting. */
export const issuanceFilters = z.object({
  status: z.enum(ISSUANCE_STATUSES).optional(),
  /** A catalogue id. */
  definition: z.string().min(1).max(300).optional(),
})

export const issuanceListSearch = listSearch.extend(issuanceFilters.shape)

export const issuanceDecisionInput = z.object({
  ids: z.array(z.uuid()).min(1).max(100),
  action: z.enum(['approve', 'reject']),
  reason: z.string().trim().min(3).max(500).optional(),
})

/** What a status means for the person who decides. */
export function issuanceStatusText(status: IssuanceStatus): string {
  switch (status) {
    case 'pending':
      return 'waiting for approval; nothing has been sent'
    case 'approved':
      return 'approved and offered to the holder'
    case 'rejected':
      return 'rejected; nothing was sent'
    case 'cancelled':
      return 'withdrawn by your backend, or the connection was erased'
    case 'expired':
      return 'nobody decided within 7 days; nothing was sent'
    case 'failed':
      return 'approved, but the offer could not be sent'
  }
}

/** A reference photo as an image source: platform-api keeps the base64 JPEG or PNG the backend sent. */
export const photoSource = (image: string) => (image.startsWith('data:') ? image : `data:image/${image.startsWith('iVBOR') ? 'png' : 'jpeg'};base64,${image}`)
