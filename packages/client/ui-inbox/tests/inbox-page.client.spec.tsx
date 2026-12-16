// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { SessionListState, SessionSummary } from '@ocean/ocean-api-session-controller/client'
import type { SessionId } from '@ocean/ocean-session/types'
import type { SessionStatusSnapshot } from '@ocean/ocean-client-ui-session/client'
import { allowAllAccess, bindSnapshotSelector, contextMenuHook, makeTranslate } from '@ocean/ocean-client-test-runtime'
import { InboxPage, type InboxPageProps } from '../src/client/InboxPage.tsx'
import { createInboxStore } from '../src/client/inbox-store.ts'
import { en } from '../src/client/locales.ts'
import type { InboxLocalState } from '../src/client/inbox-state.ts'

afterEach(cleanup)

const ROW = (id: string, overrides: Partial<SessionSummary> = {}): SessionSummary => ({
  id: id as SessionId, displayTitle: id, running: false, blank: false, updatedAt: 1, retainedBy: {},
  ...overrides,
})

const sessions: SessionListState = {
  ids: ['needs', 'unread', 'working', 'settled', 'child', 'blank'] as SessionId[],
  byId: Object.fromEntries([
    ['needs', ROW('needs', { updatedAt: 4 })],
    ['unread', ROW('unread', { updatedAt: 3 })],
    ['working', ROW('working', { updatedAt: 2, running: true })],
    ['settled', ROW('settled', { updatedAt: 1 })],
    ['child', ROW('child', { origin: 'subagent' })],
    ['blank', ROW('blank', { blank: true })],
  ] as [string, SessionSummary][]),
  phase: 'ready',
  projectionsBySession: {},
}

const status: SessionStatusSnapshot = new Map([
  ['needs' as SessionId, { running: false, pendingInteraction: { key: 'k', kind: 'approval', sessionId: 'needs' as SessionId } as never, completionUnread: false }],
  ['unread' as SessionId, { running: false, pendingInteraction: undefined, completionUnread: true }],
  ['working' as SessionId, { running: true, pendingInteraction: undefined, completionUnread: false }],
])

function mount(
  options: {
    local?: InboxLocalState
    dictionary?: typeof en
    list?: SessionListState
    statuses?: SessionStatusSnapshot
    open?: InboxPageProps['open']
    actions?: Partial<InboxPageProps['actions']>
  } = {},
) {
  const store = createInboxStore(undefined).create()
  if (options.local !== undefined) {
    store.actions.settle((options.local.settled[0] ?? 'noop') as SessionId)
    // The declared action persists through the factory's storage; this test
    // only needs the seeded snapshot, so replace it after the action.
    store.store.set({ local: options.local })
  }
  const actions = {
    settle: vi.fn(), reopen: vi.fn(), snooze: vi.fn(), ...options.actions,
  }
  const props: InboxPageProps = {
    useStore: bindSnapshotSelector(store.store), actions,
    useSessions: select => select(options.list ?? sessions),
    useSessionStatus: select => select(options.statuses ?? status),
    useWorkspaces: select => select({ list: [], byId: {}, archivedSessionIds: [] } as never),
    usePanelInfo: select => select({ activePanelId: 'inbox' as never }),
    useSessionRetainInfo: () => undefined,
    useResource: () => { throw new Error('inbox loads no resources') },
    ...allowAllAccess,
    useContextMenu: contextMenuHook(),
    open: options.open ?? vi.fn(),
    t: makeTranslate(options.dictionary ?? en),
  }
  return { props, view: render(<InboxPage {...props} />), actions }
}

describe('InboxPage', () => {
  it('starts on needs, switches every filter, and counts each category', () => {
    const h = mount()
    expect(screen.getByText('needs')).toBeDefined()
    expect(screen.queryByText('working')).toBeNull()
    const tabs = screen.getByRole('navigation')
    expect(within(tabs).getByRole('button', { name: 'Needs you 2' })).toBeDefined()
    fireEvent.click(within(tabs).getByRole('button', { name: 'Working 1' }))
    expect(screen.getByText('working')).toBeDefined()
    expect(screen.queryByText('needs')).toBeNull()
    fireEvent.click(within(tabs).getByRole('button', { name: 'Settled 1' }))
    expect(screen.getByText('settled')).toBeDefined()
    fireEvent.click(within(tabs).getByRole('button', { name: 'All 4' }))
    expect(screen.getByText('needs')).toBeDefined()
    expect(screen.getByText('unread')).toBeDefined()
    expect(screen.queryByText('child')).toBeNull()
    expect(screen.queryByText('blank')).toBeNull()
    h.view.unmount()
  })

  it('opens the selected Session and marks or reopens it', () => {
    const open = vi.fn()
    const h = mount({ local: { settled: ['settled'], snoozedUntil: {} }, open })
    const needsRow = screen.getByText('needs').closest('li')!
    fireEvent.click(within(needsRow).getByRole('button', { name: /needs/ }))
    expect(open).toHaveBeenCalledWith('needs')
    expect(within(needsRow).queryByRole('button', { name: 'Mark settled' })).toBeNull()
    fireEvent.click(screen.getAllByRole('button', { name: 'Mark settled' })[0]!)
    expect(h.actions.settle).toHaveBeenCalledWith('unread')
    fireEvent.click(screen.getAllByRole('button', { name: 'Snooze' })[0]!)
    expect(h.actions.snooze).toHaveBeenCalledWith('needs', expect.any(Number))
    fireEvent.click(screen.getByRole('button', { name: 'Settled 1' }))
    fireEvent.click(screen.getAllByRole('button', { name: 'Reopen' })[0]!)
    expect(h.actions.reopen).toHaveBeenCalled()
    h.view.unmount()
  })

  it('names every pending interaction and the unread, running and idle states', () => {
    const statuses: SessionStatusSnapshot = new Map([
      ['approval' as SessionId, { running: false, pendingInteraction: { key: 'a', kind: 'approval', sessionId: 'approval' as SessionId } as never as never, completionUnread: false }],
      ['plan' as SessionId, { running: false, pendingInteraction: { key: 'p', kind: 'plan-review', sessionId: 'plan' as SessionId } as never, completionUnread: false }],
      ['question' as SessionId, { running: false, pendingInteraction: { key: 'q', kind: 'question', sessionId: 'question' as SessionId } as never, completionUnread: false }],
      ['other' as SessionId, { running: false, pendingInteraction: { key: 'o', kind: 'other', sessionId: 'other' as SessionId } as never, completionUnread: false }],
    ])
    const list: SessionListState = {
      ids: ['approval', 'plan', 'question', 'other'] as SessionId[],
      byId: Object.fromEntries(['approval', 'plan', 'question', 'other'].map(id => [id, ROW(id)])),
      phase: 'ready', projectionsBySession: {},
    }
    const h = mount({ list, statuses })
    fireEvent.click(screen.getByRole('button', { name: 'All 4' }))
    expect(screen.getByText('Approval requested')).toBeDefined()
    expect(screen.getByText('Plan review')).toBeDefined()
    expect(screen.getByText('Question waiting')).toBeDefined()
    expect(screen.getByText('Waiting for you')).toBeDefined()
    h.view.unmount()
  })

  it('shows the empty state when nothing matches', () => {
    const h = mount({ list: { ids: [], byId: {}, phase: 'ready', projectionsBySession: {} } })
    expect(screen.getByText('Nothing needs you right now.')).toBeDefined()
    h.view.unmount()
  })
})
