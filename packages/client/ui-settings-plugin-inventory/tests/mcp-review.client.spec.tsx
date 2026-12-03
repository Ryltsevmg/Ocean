// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { McpContractReviewTab, type McpContractReviewTabInjected, type McpContractReviewTabProps } from '../src/client/McpContractReviewTab.tsx'
import { en } from '../src/client/locales.ts'

afterEach(cleanup)

async function openReview(approveReview: McpContractReviewTabInjected['approveReview'], includeReview = true) {
  const inspectReview = vi.fn(async () => includeReview ? {
    revision: 'fixed-revision',
    changes: [{ name: 'read-report', before: 'Old report', after: '<b>New report</b>' }],
  } : undefined)
  const props = {
    t: (key: keyof typeof en) => en[key],
    listReviews: async () => ['fixture'],
    inspectReview,
    approveReview,
  } as McpContractReviewTabProps
  const view = render(<McpContractReviewTab {...props} />)
  fireEvent.click(screen.getByRole('button', { name: en.mcpReviewRefresh }))
  fireEvent.click(await screen.findByRole('button', { name: 'fixture' }))
  return view
}

describe('MCP contract review settings', () => {
  it('renders the exact proposal as inert text and sends approval only on an explicit click', async () => {
    const approve = vi.fn(async () => {})
    const view = await openReview(approve)
    expect(await screen.findByText('<b>New report</b>')).toBeTruthy()
    expect(view.container.querySelector('b')).toBeNull()
    expect(approve).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: en.mcpReviewApprove }))
    await screen.findByText(en.mcpReviewApproved)
    expect(approve).toHaveBeenCalledExactlyOnceWith('fixture', 'fixed-revision')
  })

  it('never offers approval for incomplete reviews, and does not report rejected revisions as approved', async () => {
    const approve = vi.fn(async () => { throw new Error('Review changed') })
    const first = await openReview(approve, false)
    await screen.findByText(en.mcpReviewUnavailable)
    expect(screen.queryByRole('button', { name: en.mcpReviewApprove })).toBeNull()
    first.unmount()
    await openReview(approve)
    fireEvent.click(await screen.findByRole('button', { name: en.mcpReviewApprove }))
    await screen.findByRole('alert')
    expect(screen.queryByText(en.mcpReviewApproved)).toBeNull()
  })
})
