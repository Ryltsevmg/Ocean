// @vitest-environment jsdom
import type { ReactNode } from 'react'
import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type {
  SessionListState, SessionReference, SessionSnapshot,
} from '@ocean/ocean-api-session-controller/client'
import type { ResourceProvider } from '@ocean/ocean-client-resources/client'
import { sessionSnapshot } from '@ocean/ocean-client-test-runtime'
import type { ConversationViewsProps } from '@ocean/ocean-client-ui-conversation/client'
import type { SidebarRightTabDefinition } from '@ocean/ocean-client-ui-sidebar-right/client'
import type { SessionId } from '@ocean/ocean-session/types'
import type { SubagentAddress } from '@ocean/ocean-subagent/client'
import {
  ConversationSlotPanel, FixedChatConversationView, parseSubagentChatAddress,
  registerSidebarChat, subagentChatAddress, SUBAGENT_CHAT_ID, type ConversationSlotPanelProps, type SidebarChatTabProps,
} from '../src/client/sidebar-chat/index.tsx'
import { SidebarChatTab } from '../src/client/sidebar-chat/index.tsx'
import { setPendingQuote, takePendingQuote } from '../src/client/sidebar-chat/pending-quote.ts'
import { SideChatHeaderAction } from '../src/client/sidebar-chat/SideChatHeaderAction.tsx'
import { SideChatSelectionAction } from '../src/client/sidebar-chat/SideChatSelectionAction.tsx'

const PARENT = 'parent/a' as SessionId
const CHILD = 'child#1' as SessionId
const UNRELATED = 'unrelated' as SessionId
const ADDRESS: SubagentAddress = {
  parentSessionId: PARENT,
  childSessionId: CHILD,
  mode: 'continuable',
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('Sidebar chat address', () => {
  it('round-trips the child identity and direct-parent routing metadata', () => {
    const resource = subagentChatAddress(ADDRESS)
    expect(resource).toBe('dsh-resource://subagentchat/session/child%231?parent=parent%2Fa&mode=continuable')
    expect(parseSubagentChatAddress(resource)).toEqual(ADDRESS)
    expect(parseSubagentChatAddress(subagentChatAddress({ ...ADDRESS, mode: 'one-shot' })))
      .toEqual({ ...ADDRESS, mode: 'one-shot' })
    expect(parseSubagentChatAddress(subagentChatAddress({ ...ADDRESS, mode: 'unknown' })))
      .toEqual({ ...ADDRESS, mode: 'unknown' })
  })

  it.each([
    'not an address',
    'https://chat/session/child?parent=parent&mode=continuable',
    'dsh-resource://other/session/child?parent=parent&mode=continuable',
    'dsh-resource://subagentchat/other/child?parent=parent&mode=continuable',
    'dsh-resource://subagentchat/session/child?mode=continuable',
    'dsh-resource://subagentchat/session/child?parent=&mode=continuable',
    'dsh-resource://subagentchat/session/child?parent=parent&mode=invalid',
    'dsh-resource://subagentchat/session/%?parent=parent&mode=continuable',
  ])('rejects %s', (address) => {
    expect(parseSubagentChatAddress(address)).toBeUndefined()
  })
})

describe('Sidebar chat registration', () => {
  it('registers the resource, tab, and child slot and retains the child for the resource lifetime', async () => {
    const release = vi.fn()
    const reference = {
      sessionId: CHILD,
      ready: Promise.resolve(undefined),
      release,
      [Symbol.dispose]: release,
    } as unknown as SessionReference
    const retain = vi.fn(() => reference)
    const refreshProjections = vi.fn(() => Promise.resolve())
    const list = {
      getSnapshot: () => ({
        ids: [],
        byId: {
          [CHILD]: {
            displayTitle: 'Projected title',
            projectionValues: { subagent: { mode: 'continuable', label: 'Worker', seq: 1 } },
          },
        },
        phase: 'ready',
        projectionsBySession: {},
        jobsBySession: {},
      } as unknown as SessionListState),
      subscribe: () => () => {},
    }
    let provider: ResourceProvider<'subagentchat'> | undefined
    let definition: SidebarRightTabDefinition | undefined
    const registrations: { options: Record<string, unknown>; component: unknown }[] = []
    const fork = vi.fn(async () => CHILD)
    const binding = vi.fn(
      (): { eventSource: { getSnapshot(): { entries: unknown[] } } } | undefined => ({ eventSource: { getSnapshot: () => ({ entries }) } }),
    )
    const openResource = vi.fn()
    const entries: unknown[] = []
    const registeredInteractions: { onInteraction: (event: unknown) => void }[] = []
    const handlers: ((parent: SessionId, name: string, result: { kind: string; createdSessionId?: SessionId }) => void)[] = []
    const ctx = Object.assign(new Context(), {
      sessions: { retain, refreshProjections, list, fork, binding },
      resources: { register: (value: ResourceProvider<'subagentchat'>) => { provider = value; return () => {} } },
      sidebarRightTabs: { register: (value: SidebarRightTabDefinition) => { definition = value; return () => {} } },
      sidebarRight: { openResource },
      slots: {
        inject: (_name: string, install: () => () => void) => install(),
        register: (options: Record<string, unknown>, component: unknown) => {
          registrations.push({ options, component })
          return () => {}
        },
      },
      uiConversation: {
        interactions: {
          register: (value: { onInteraction: (event: unknown) => void }) => { registeredInteractions.push(value); return () => {} },
        },
      },
      effect: (install: () => unknown) => { install(); return () => {} },
      on: (_event: 'command/executed', listener: (parent: SessionId, name: string, result: { kind: string; createdSessionId?: SessionId }) => void) => {
        handlers.push(listener)
        return () => {}
      },
    })
    const injected = (name: string): Record<string, unknown> => {
      const found = registrations.find(entry => entry.options.name === name)
      if (found === undefined) throw new Error(`no ${name} registration`)
      return (found.options.inject as () => Record<string, unknown>)()
    }

    registerSidebarChat(ctx, (key: string) => key === 'sidebar.chat' ? 'Chat' : key)

    expect(definition?.id).toBe(SUBAGENT_CHAT_ID)
    expect(definition?.kind).toBe('subagentchat')
    expect(definition?.canOpen?.(subagentChatAddress(ADDRESS))).toBe(true)
    expect(definition?.canOpen?.('dsh-resource://subagentchat/invalid')).toBe(false)
    expect(definition?.title(subagentChatAddress(ADDRESS))).toBe('Worker')
    expect(definition?.title(subagentChatAddress({ ...ADDRESS, childSessionId: 'unknown' as SessionId }))).toBe('unknown')
    expect(definition?.title('invalid')).toBe('Chat')
    expect(registrations.map(entry => entry.options.name)).toEqual([
      'sidebar.right.tab.guide.entry',
      'conversation.session.header.actions',
      'conversation.chat.text-interaction',
      'sidebar.right.pane.tab',
      'sidebar.chat.conversation',
    ])

    const controller = new AbortController()
    const stream = provider!.open(subagentChatAddress(ADDRESS), { signal: controller.signal })[Symbol.asyncIterator]()
    expect(await stream.next()).toEqual({ done: false, value: { ok: true, value: { address: ADDRESS, reference } } })
    expect(refreshProjections).not.toHaveBeenCalled()
    expect(retain).toHaveBeenCalledWith(ADDRESS, { source: 'sidebarChat', signal: controller.signal })
    const completion = stream.next()
    await Promise.resolve()
    controller.abort()
    expect(await completion).toEqual({ done: true, value: undefined })
    expect(release).toHaveBeenCalledOnce()

    const abortedAfterYield = new AbortController()
    const yielded = provider!.open(subagentChatAddress(ADDRESS), { signal: abortedAfterYield.signal })[Symbol.asyncIterator]()
    expect((await yielded.next()).done).toBe(false)
    abortedAfterYield.abort()
    expect(await yielded.next()).toEqual({ done: true, value: undefined })
    expect(release).toHaveBeenCalledTimes(2)

    const alreadyAborted = new AbortController()
    alreadyAborted.abort()
    const stopped = provider!.open(subagentChatAddress(ADDRESS), { signal: alreadyAborted.signal })[Symbol.asyncIterator]()
    expect(await stopped.next()).toEqual({ done: true, value: undefined })
    expect(retain).toHaveBeenCalledTimes(2)
    expect(release).toHaveBeenCalledTimes(2)

    const invalid = provider!.open('invalid', { signal: new AbortController().signal })[Symbol.asyncIterator]()
    await expect(invalid.next()).rejects.toThrow('invalid chat resource address')

    // The header action forks a side chat and carries the selected text as the child's pending draft.
    const header = injected('conversation.session.header.actions') as {
      open: (parent: SessionId, quote: string | undefined) => Promise<void>
      openChat: (parent: SessionId, child: SessionId) => void
    }
    await header.open(PARENT, 'selected text')
    expect(fork).toHaveBeenCalledExactlyOnceWith({ sessionId: PARENT, allowMigration: false, origin: 'side-chat' })
    expect(openResource).toHaveBeenLastCalledWith(`dsh-resource://forkchat/session/${encodeURIComponent(CHILD)}?parent=${encodeURIComponent(PARENT)}`)
    expect(takePendingQuote(CHILD)).toBe('selected text')
    await header.open(PARENT, undefined)
    expect(takePendingQuote(CHILD)).toBeUndefined()
    // A completed `/side` command reveals the child it created; other outcomes change nothing.
    handlers[0]!(PARENT, 'other', { kind: 'success', createdSessionId: CHILD })
    handlers[0]!(PARENT, 'side', { kind: 'error' })
    handlers[0]!(PARENT, 'side', { kind: 'success' })
    expect(openResource).toHaveBeenCalledTimes(2)
    handlers[0]!(PARENT, 'side', { kind: 'success', createdSessionId: CHILD })
    expect(openResource).toHaveBeenCalledTimes(3)
    // The selection gesture opens only for a selection, and its action shares the header's opener.
    const open = vi.fn()
    registeredInteractions[0]!.onInteraction({ trigger: 'contextmenu', hasSelection: true, open })
    registeredInteractions[0]!.onInteraction({ trigger: 'selection', hasSelection: false, open })
    expect(open).not.toHaveBeenCalled()
    registeredInteractions[0]!.onInteraction({ trigger: 'selection', hasSelection: true, open })
    expect(open).toHaveBeenCalledOnce()
    expect(injected('conversation.chat.text-interaction').open).toBe(header.open)
    // The tab body quotes the child's last assistant reply, skipping entries without text.
    const childQuote = injected('sidebar.right.pane.tab').childQuote as (sessionId: SessionId) => string | undefined
    expect(childQuote(CHILD)).toBeUndefined()
    entries.push(
      { type: 'event', event: { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: ' earlier ' }, { type: 'text', text: 'answer' }] } } } },
      undefined,
      { type: 'other', event: { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'ignored' }] } } } },
      { type: 'event', event: { type: 'user/message', data: {} } },
      { type: 'event', event: { type: 'assistant/message', data: {} } },
      { type: 'event', event: { type: 'assistant/message', data: { message: { content: [{ type: 'tool', text: 'ignored' }, { type: 'text' }] } } } },
    )
    expect(childQuote(CHILD)).toBe('earlier \nanswer')
    // Every later reply without text leaves nothing to quote, and neither does an unbound Session.
    entries.splice(0, entries.length, { type: 'event', event: { type: 'assistant/message', data: {} } })
    expect(childQuote(CHILD)).toBeUndefined()
    binding.mockReturnValueOnce(undefined)
    expect(childQuote(CHILD)).toBeUndefined()
  })
})

describe('Sidebar chat components', () => {
  const emptyList: SessionListState = { ids: [], byId: {}, phase: 'ready', projectionsBySession: {} }
  const sideChats: SessionListState = {
    ...emptyList,
    ids: [PARENT, CHILD, UNRELATED],
    byId: {
      [PARENT]: { id: PARENT, displayTitle: 'Root', running: false, blank: false, updatedAt: 0, retainedBy: {} },
      [CHILD]: {
        id: CHILD, displayTitle: 'Pricing question', running: true, blank: false, updatedAt: 1, parentId: PARENT, origin: 'side-chat', retainedBy: {},
      },
      [UNRELATED]: {
        id: UNRELATED, displayTitle: 'Other', running: false, blank: false, updatedAt: 2, parentId: PARENT, origin: 'subagent', retainedBy: {},
      },
    },
  }

  it('starts a side chat from the selection surface with the selected text and clears the selection', () => {
    const open = vi.fn(async () => {})
    const dismiss = vi.fn()
    const clearSelection = vi.fn()
    const props = {
      sessionId: PARENT, open, dismiss, clearSelection, readText: () => ' selected text ', t: (key: string) => key,
    } as import('react').ComponentProps<typeof SideChatSelectionAction>
    const view = render(<SideChatSelectionAction {...props} />)
    fireEvent.click(view.getByRole('button', { name: 'header.askInSideChat' }))
    expect(open).toHaveBeenCalledExactlyOnceWith(PARENT, 'selected text')
    expect(clearSelection).toHaveBeenCalledOnce()
    expect(dismiss).toHaveBeenCalledOnce()
  })

  it('starts a side chat without a quote when the selection surface has no text', () => {
    const open = vi.fn(async () => {})
    for (const readText of [() => undefined, () => '   ']) {
      const props = {
        sessionId: PARENT, open, dismiss: vi.fn(), clearSelection: vi.fn(), readText, t: (key: string) => key,
      } as import('react').ComponentProps<typeof SideChatSelectionAction>
      const view = render(<SideChatSelectionAction {...props} />)
      fireEvent.click(view.getByRole('button', { name: 'header.askInSideChat' }))
      view.unmount()
    }
    expect(open.mock.calls).toEqual([[PARENT, undefined], [PARENT, undefined]])
  })

  it('renders no header action without side chats, then lists them with a new side chat first', () => {
    const open = vi.fn(async () => {})
    const openChat = vi.fn()
    const t = (key: string, args?: Record<string, string>) => args?.count === undefined ? key : `${key}:${args.count}`
    const headerProps = (state: SessionListState) => ({
      sessionId: PARENT, open, openChat, t,
      useSessions: ((selector: (state: SessionListState) => unknown) => selector(state)) as never,
    } as import('react').ComponentProps<typeof SideChatHeaderAction>)
    expect(render(<SideChatHeaderAction {...headerProps(emptyList)} />).container.textContent).toBe('')
    const view = render(<SideChatHeaderAction {...headerProps(sideChats)} />)
    fireEvent.click(view.getByRole('button', { name: 'header.sideChats:1' }))
    fireEvent.click(view.getByText('header.sideChat'))
    expect(open).toHaveBeenCalledExactlyOnceWith(PARENT, undefined)
    fireEvent.click(view.getByRole('button', { name: 'header.sideChats:1' }))
    fireEvent.click(view.getByText('Pricing question'))
    expect(openChat).toHaveBeenCalledExactlyOnceWith(PARENT, CHILD)
    // Escape closes the list without opening anything; a settled side chat is marked idle.
    fireEvent.click(view.getByRole('button', { name: 'header.sideChats:1' }))
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
    expect(view.getByRole('button', { name: 'header.sideChats:1' }).getAttribute('aria-expanded')).toBe('false')
    expect(open).toHaveBeenCalledOnce()
    view.unmount()
    const settled: SessionListState = {
      ...sideChats,
      byId: { ...sideChats.byId, [CHILD]: { ...sideChats.byId[CHILD]!, running: false } },
    }
    const idle = render(<SideChatHeaderAction {...headerProps(settled)} />)
    fireEvent.click(idle.getByRole('button', { name: 'header.sideChats:1' }))
    expect(document.querySelector('[data-state="idle"]')).not.toBeNull()
    expect(document.querySelector('[data-state="ongoing"]')).toBeNull()
    idle.unmount()
  })

  it('binds a live resource reference around the child Session slot', () => {
    const reference = { sessionId: CHILD } as SessionReference
    let snapshot = { status: 'loading', value: undefined, failure: undefined } as const
    const SessionProvider = vi.fn(({ children }: { children: ReactNode }) => <>{children}</>)
    const renderSlot = vi.fn(() => <span>child conversation</span>)
    const props = {
      useTabInfo: () => ({ tab: { contentId: subagentChatAddress(ADDRESS) } }),
      useResource: () => snapshot,
      SessionProvider,
      renderSlot,
      t: (key: string) => key,
    } as SidebarChatTabProps
    const view = render(<SidebarChatTab {...props} />)
    expect(view.container.textContent).toBe('')

    snapshot = { status: 'live', value: { address: ADDRESS, reference }, failure: undefined } as never
    view.rerender(<SidebarChatTab {...props} />)
    expect(view.getByText('child conversation')).toBeTruthy()
    expect(SessionProvider).toHaveBeenCalledWith(expect.objectContaining({ session: reference }), {})
    expect(renderSlot).toHaveBeenCalledWith('sidebar.chat.conversation', {})
  })

  it('quotes the last assistant reply into the parent composer', () => {
    const reference = { sessionId: CHILD } as SessionReference
    const insertQuote = vi.fn(() => true)
    const props = {
      useTabInfo: () => ({ tab: { contentId: subagentChatAddress(ADDRESS) } }),
      useResource: () => ({ status: 'live', value: { address: ADDRESS, reference }, failure: undefined }),
      SessionProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
      renderSlot: () => <span>child conversation</span>,
      childQuote: () => 'the answer',
      inputActions: { insertQuote },
      t: (key: string) => key,
    } as SidebarChatTabProps
    const view = render(<SidebarChatTab {...props} />)
    fireEvent.click(view.getByRole('button', { name: 'sidebar.addToParent' }))
    expect(insertQuote).toHaveBeenCalledExactlyOnceWith('## Side chat\n\nthe answer')
  })

  it('seeds the child composer with the pending selection once its conversation mounts, and only once', () => {
    setPendingQuote(CHILD, 'queued question')
    const insertQuote = vi.fn(() => true)
    const panel = () => render(<ConversationSlotPanel {...({
      sessionId: CHILD,
      useSession: (select: (value: SessionSnapshot) => unknown) => select(sessionSnapshot(CHILD)),
      useConversation: (select: (value: { activeTargets: ReadonlySet<string> }) => unknown) => select({ activeTargets: new Set() }),
      useSessions: (select: (value: SessionListState) => unknown) => select(emptyList),
      renderFactorySlot: () => null,
      inputActions: { insertQuote },
    } as ConversationSlotPanelProps)} />)
    panel().unmount()
    expect(insertQuote).toHaveBeenCalledExactlyOnceWith('## Side chat\n\nqueued question')
    panel().unmount()
    expect(insertQuote).toHaveBeenCalledOnce()
  })

  it.each([
    {
      name: 'active',
      session: { blank: false, awaitingFirstTurn: false, running: false },
      summaryBlank: false,
      expected: { phase: 'active', hero: false },
    },
    {
      name: 'hero',
      session: { blank: true, awaitingFirstTurn: true, running: false, openState: 'open' },
      summaryBlank: true,
      expected: { phase: 'hero', hero: true },
    },
    {
      name: 'prompt attempted',
      session: { blank: true, awaitingFirstTurn: true, running: false, openState: 'open', promptAttempted: true },
      summaryBlank: false,
      expected: { phase: 'active', hero: false },
    },
    {
      name: 'loading',
      session: { blank: true, awaitingFirstTurn: true, running: false, openState: 'loading' },
      summaryBlank: false,
      expected: { phase: 'settling', hero: false },
    },
    {
      name: 'continuable child without parent availability',
      session: {
        blank: false,
        awaitingFirstTurn: false,
        running: false,
        subagent: { address: ADDRESS },
      },
      summaryBlank: false,
      expected: { phase: 'active', hero: false },
    },
  ])('derives the $name embedded phase and fixes the local view to Chat', ({ session: patch, summaryBlank, expected }) => {
    const snapshot = { ...sessionSnapshot(CHILD), ...patch } as SessionSnapshot
    const renderFactorySlot = vi.fn(() => null)
    render(<ConversationSlotPanel {...({
      sessionId: CHILD,
      useSession: (select: (value: SessionSnapshot) => unknown) => select(snapshot),
      useConversation: (select: (value: { activeTargets: ReadonlySet<string> }) => unknown) => select({ activeTargets: new Set() }),
      useSessions: (select: (value: SessionListState) => unknown) => select({
        ids: [], byId: { [CHILD]: { blank: summaryBlank } }, phase: 'ready', projectionsBySession: {}, jobsBySession: {},
      } as unknown as SessionListState),
      renderFactorySlot,
    } as unknown as Parameters<typeof ConversationSlotPanel>[0])} />)
    expect(renderFactorySlot).toHaveBeenCalledWith(
      'conversation.content',
      { variant: 'embedded', ...expected },
      { slots: { views: FixedChatConversationView } },
    )
  })

  it('routes the fixed local view through the ordinary Conversation Session slot', () => {
    const renderSlot = vi.fn(() => null)
    render(<FixedChatConversationView {...({ renderSlot } as unknown as ConversationViewsProps)} />)
    expect(renderSlot).toHaveBeenCalledWith('conversation.session', { view: 'chat' })
  })
})
