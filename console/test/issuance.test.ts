import { describe, expect, it } from 'vitest'

import { approvalSearch } from '../src/features/approvals/approvals.schemas'
import { ISSUANCE_STATUSES, issuanceDecisionInput, issuanceStatusOptions, issuanceStatusText, photoSource } from '../src/features/approvals/issuance.schemas'
import { parseListSearch } from '../src/lib/list-search'

describe('approval before issuing (implement/36)', () => {
  it('reads the Credentials tab and its filters from the URL, dropping what is not valid', () => {
    const parse = parseListSearch(approvalSearch)
    expect(parse({ tab: 'credentials', status: 'rejected', q: 'emp-42', definition: 'cd-2', page: '2' })).toEqual({ tab: 'credentials', status: 'rejected', q: 'emp-42', definition: 'cd-2', page: 2 })
    expect(parse({ tab: 'credentials', status: 'applied' })).toEqual({ tab: 'credentials' })
    expect(parse({ tab: 'nope' })).toEqual({})
  })

  it('has a label and a meaning for every status platform-api answers', () => {
    expect(issuanceStatusOptions.map((option) => option.value)).toEqual([...ISSUANCE_STATUSES])
    for (const status of ISSUANCE_STATUSES) expect(issuanceStatusText(status)).not.toBe('')
  })

  it('decides at most 100 at once, and a reason has some substance', () => {
    const id = '7f1c1a8e-4a5b-4c3d-8e9f-0a1b2c3d4e5f'
    expect(issuanceDecisionInput.safeParse({ ids: [id], action: 'approve' }).success).toBe(true)
    expect(issuanceDecisionInput.safeParse({ ids: [], action: 'approve' }).success).toBe(false)
    expect(issuanceDecisionInput.safeParse({ ids: Array(101).fill(id), action: 'approve' }).success).toBe(false)
    expect(issuanceDecisionInput.safeParse({ ids: [id], action: 'reject', reason: 'no' }).success).toBe(false)
  })

  it('shows the reference photo as the image type the backend sent', () => {
    expect(photoSource('/9j/4AAQSkZJRg')).toBe('data:image/jpeg;base64,/9j/4AAQSkZJRg')
    expect(photoSource('iVBORw0KGgo')).toBe('data:image/png;base64,iVBORw0KGgo')
    expect(photoSource('data:image/png;base64,abc')).toBe('data:image/png;base64,abc')
  })
})
