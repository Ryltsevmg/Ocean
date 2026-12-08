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

describe('MCP contract review states', () => {
  const props = (overrides: Partial<McpContractReviewTabProps> = {}): McpContractReviewTabProps => ({
    t: (key: keyof typeof en) => en[key],
    listReviews: async () => [],
    inspectReview: async () => undefined,
    approveReview: async () => {},
    ...overrides,
  }) as McpContractReviewTabProps

  it('reports an empty server list instead of an empty list element', async () => {
    render(<McpContractReviewTab {...props()} />)
    fireEvent.click(screen.getByRole('button', { name: en.mcpReviewRefresh }))
    await screen.findByText(en.mcpReviewEmpty)
    expect(screen.queryByRole('ul')).toBeNull()
  })

  it('renders a missing before or after side as the empty marker', async () => {
    render(<McpContractReviewTab {...props({
      listReviews: async () => ['fixture'],
      inspectReview: async () => ({ revision: 'r1', changes: [{ name: 'added', after: 'Fresh' }, { name: 'removed', before: 'Gone' }] }),
    })} />)
    fireEvent.click(screen.getByRole('button', { name: en.mcpReviewRefresh }))
    fireEvent.click(await screen.findByRole('button', { name: 'fixture' }))
    expect(await screen.findAllByText('∅')).toHaveLength(2)
    expect(screen.getByText('Fresh')).toBeTruthy()
  })

  it('disables the refresh control while a run is in flight', async () => {
    let release: (value: readonly string[]) => void = () => {}
    const listReviews = vi.fn(async () => new Promise<readonly string[]>((resolve) => { release = resolve }))
    render(<McpContractReviewTab {...props({ listReviews })} />)
    const refresh = screen.getByRole('button', { name: en.mcpReviewRefresh })
    fireEvent.click(refresh)
    await screen.findByText(en.mcpReviewLoading)
    expect(refresh.hasAttribute('disabled')).toBe(true)
    expect(listReviews).toHaveBeenCalledTimes(1)
    release(['fixture'])
    await screen.findByRole('button', { name: 'fixture' })
    expect(refresh.hasAttribute('disabled')).toBe(false)
  })
})
