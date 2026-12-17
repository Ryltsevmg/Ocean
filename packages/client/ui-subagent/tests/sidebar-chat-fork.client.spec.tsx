// @vitest-environment jsdom
import type { ComponentType } from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { SidebarRightTabDefinition } from '@ocean/ocean-client-ui-sidebar-right/client'
import type { SessionId } from '@ocean/ocean-session/types'
import { registerSidebarChat } from '../src/client/sidebar-chat/index.tsx'

const PARENT = 'parent' as SessionId
const CHILD = 'child#1' as SessionId
const PREFIX = 'dsh-resource://forkchat/session/'
const FORK_ADDRESS = PREFIX + encodeURIComponent(CHILD)

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

interface FakeTab {
  signal: AbortSignal
  actions: { openResource: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn> }
}

interface ForkCardProps {
  title: string
  kind: string
  useTabInfo: () => { tab: FakeTab }
  parentSessionId: SessionId
  fork: () => Promise<SessionId>
  t: (key: string) => string
}

function setup() {
  const released = vi.fn()
  // The registration reads a retained reference by id and releases it; the binding is never touched here.
  const reference = { sessionId: CHILD, ready: Promise.resolve(undefined), release: released, [Symbol.dispose]: released }
  const retain = vi.fn(() => reference)
  const sessionsFork = vi.fn(async () => CHILD)
  const providers: unknown[] = []
  let definition: SidebarRightTabDefinition | undefined
  const registrations: { options: Record<string, unknown>; component: unknown }[] = []
  const list = {
    getSnapshot: () => ({ ids: [PARENT], byId: { [PARENT]: { displayTitle: 'Parent' } }, phase: 'ready', projectionsBySession: {}, jobsBySession: {} }),
    subscribe: () => () => {},
  }
  const ctx = Object.assign(new Context(), {
    sidebarRight: { openResource: vi.fn() },
    sessions: { retain, fork: sessionsFork, refreshProjections: vi.fn(), list },
    uiConversation: { interactions: { register: () => () => {} } },
    resources: { register: (value: unknown) => { providers.push(value); return () => {} } },
    sidebarRightTabs: { register: (value: SidebarRightTabDefinition) => { definition = value; return () => {} } },
    slots: {
      inject: (_name: string, install: () => unknown) => install(),
      register: (options: Record<string, unknown>, component: unknown) => {
        registrations.push({ options, component })
        return () => {}
      },
    },
    effect: (install: () => unknown) => { install(); return () => {} },
  })
  const t = vi.fn((key: string, params?: Record<string, string>) => key === 'sidebar.chat' ? 'Chat' : key === 'sidebar.fork' ? 'Fork' : key === 'sidebar.failed' ? 'Failed' : key === 'sidebar.forkParent' ? `${params?.parent ?? ''} · Fork` : key)
  registerSidebarChat(ctx, t as never)
  return { ctx, providers, definition, registrations, sessionsFork, released, t, reference, retain }
}

function guideEntry(registrations: ReturnType<typeof setup>['registrations']) {
  const entry = registrations.find(item => item.options.name === 'sidebar.right.tab.guide.entry')!
  const inject = entry.options.inject as (sessionId: SessionId) => { parentSessionId: SessionId; fork: () => Promise<SessionId> }
  return { entry, inject }
}

describe('Sidebar chat fork addresses', () => {
  it('opens only the initiating window’s acknowledged /side child without another fork', () => {
    const { ctx, sessionsFork } = setup()
    const other = setup()
    const result = { kind: 'success', createdSessionId: CHILD } as const
    ctx.emit('command/executed', PARENT, 'other', result)
    ctx.emit('command/executed', PARENT, 'side', { kind: 'error', text: 'failed' })
    ctx.emit('command/executed', PARENT, 'side', { kind: 'success', text: `Side chat started: ${CHILD}` })
    expect(ctx.sidebarRight.openResource).not.toHaveBeenCalled()
    ctx.emit('command/executed', PARENT, 'side', result)
    expect(ctx.sidebarRight.openResource).toHaveBeenCalledExactlyOnceWith(`${FORK_ADDRESS}?parent=${PARENT}`)
    expect(other.ctx.sidebarRight.openResource).not.toHaveBeenCalled()
    expect(sessionsFork).not.toHaveBeenCalled()
  })

  it.each([
    [PREFIX + encodeURIComponent('a/b'), 'Fork'],
    [PREFIX, 'Chat'],
    [PREFIX + 'child%2f1', 'Chat'],
    [PREFIX + '%', 'Chat'],
    [PREFIX + encodeURIComponent('a%20b'), 'Fork'],
  ])('maps %s to the tab title %s', (address, expected) => {
    const { definition } = setup()
    expect(definition?.title(address)).toBe(expected)
    expect(definition?.canOpen?.(address)).toBe(expected === 'Fork')
  })

  it('titles a parent-scoped fork with its parent name', () => {
    const { definition } = setup()
    expect(definition?.title(FORK_ADDRESS + '?parent=' + encodeURIComponent(PARENT))).toBe('Parent · Fork')
  })

  it('opens a valid canonical fork and releases it after the tab aborts', async () => {
    const { providers, retain, released, reference } = setup()
    const provider = providers[0] as {
      open: (address: string, options: { signal: AbortSignal }) => AsyncIterable<unknown>
    }
    const controller = new AbortController()
    const stream = provider.open(FORK_ADDRESS, { signal: controller.signal })[Symbol.asyncIterator]()
    expect(await stream.next()).toEqual({ done: false, value: { ok: true, value: { reference } } })
    expect(retain).toHaveBeenCalledWith(CHILD, { source: 'sidebarChat', signal: controller.signal })
    const completion = stream.next()
    controller.abort()
    expect(await completion).toEqual({ done: true, value: undefined })
    expect(released).toHaveBeenCalledOnce()
  })

  it('rejects an invalid fork address and honors an already-aborted signal', async () => {
    const { providers, retain } = setup()
    const provider = providers[0] as {
      open: (address: string, options: { signal: AbortSignal }) => AsyncIterable<unknown>
    }
    const invalid = provider.open(PREFIX + '%', { signal: new AbortController().signal })[Symbol.asyncIterator]()
    await expect(invalid.next()).rejects.toThrow('Invalid side chat address')
    const aborted = new AbortController()
    aborted.abort()
    const stopped = provider.open(FORK_ADDRESS, { signal: aborted.signal })[Symbol.asyncIterator]()
    expect(await stopped.next()).toEqual({ done: true, value: undefined })
    expect(retain).not.toHaveBeenCalled()
  })
})

describe('ForkCard', () => {
  function renderCard(fork: () => Promise<SessionId>, signal = new AbortController().signal) {
    const { entry } = guideEntry(setup().registrations)
    const tab: FakeTab = { signal, actions: { openResource: vi.fn(), close: vi.fn() } }
    const Card = entry.component as ComponentType<ForkCardProps>
    render(<Card
      title="Fork chat"
      kind="fork"
      useTabInfo={() => ({ tab })}
      parentSessionId={PARENT}
      fork={fork}
      t={(key: string, params?: Record<string, string>) => key === 'sidebar.failed' ? 'Fork failed' : params?.parent ?? key}
    />)
    return { tab }
  }

  it('runs the injected fork action, disables while pending, and opens the retained fork tab', async () => {
    const pending = Promise.withResolvers<SessionId>()
    const { tab } = renderCard(() => pending.promise)
    const button = screen.getByRole('button', { name: 'Fork chat' })
    expect(button.getAttribute('aria-busy')).toBe('false')
    fireEvent.click(button)
    expect(button.getAttribute('aria-busy')).toBe('true')
    expect(button).toHaveProperty('disabled', true)
    pending.resolve(CHILD)
    await waitFor(() => { expect(tab.actions.openResource).toHaveBeenCalledExactlyOnceWith(
      PREFIX + encodeURIComponent(CHILD) + '?parent=' + encodeURIComponent(PARENT), { replaceTab: true },
    ) })
    expect(tab.actions.close).toHaveBeenCalledOnce()
  })

  it('shows an alert when the fork fails while the tab is still open', async () => {
    const pending = Promise.withResolvers<SessionId>()
    const { tab } = renderCard(() => pending.promise)
    fireEvent.click(screen.getByRole('button', { name: 'Fork chat' }))
    pending.reject(new Error('fork failed'))
    await waitFor(() => { expect(screen.getByRole('alert').textContent).toBe('Fork failed') })
    expect(tab.actions.openResource).not.toHaveBeenCalled()
    expect(tab.actions.close).not.toHaveBeenCalled()
  })

  it('ignores a fork failure that settles after the tab aborts', async () => {
    const failed = Promise.withResolvers<SessionId>()
    const controller = new AbortController()
    const { tab } = renderCard(() => failed.promise, controller.signal)
    fireEvent.click(screen.getByRole('button', { name: 'Fork chat' }))
    controller.abort()
    failed.reject(new Error('late'))
    await Promise.resolve()
    await Promise.resolve()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(tab.actions.close).not.toHaveBeenCalled()
  })

  it('ignores a fork success that settles after the tab aborts', async () => {
    const succeeded = Promise.withResolvers<SessionId>()
    const controller = new AbortController()
    const { tab } = renderCard(() => succeeded.promise, controller.signal)
    fireEvent.click(screen.getByRole('button', { name: 'Fork chat' }))
    controller.abort()
    succeeded.resolve(CHILD)
    await Promise.resolve()
    await Promise.resolve()
    expect(tab.actions.openResource).not.toHaveBeenCalled()
    expect(tab.actions.close).not.toHaveBeenCalled()
  })

  it('wires the guide entry inject and title to the Sessions service', async () => {
    const { registrations, sessionsFork, definition } = setup()
    const { inject } = guideEntry(registrations)
    const actions = inject(PARENT)
    expect(actions.parentSessionId).toBe(PARENT)
    expect(await actions.fork()).toBe(CHILD)
    expect(sessionsFork).toHaveBeenCalledExactlyOnceWith({ sessionId: PARENT, allowMigration: false })
    expect(definition?.guide?.[0]?.title()).toBe('Fork')
  })
})
