// @vitest-environment jsdom
import 'fake-indexeddb/auto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, waitFor, within } from '@testing-library/react'
import { useSyncExternalStore } from 'react'
import type { SessionId } from '@ocean/ocean-session/types'
import type { PaneId, TabId } from '@ocean/ocean-client-ui-dockkit'
import { createBrowserControllers, type BrowserControllerState, type BrowserInjected } from '../src/client/browser/BrowserController.ts'
import { createBrowserStore } from '../src/client/browser/store.ts'
import type { BrowserBodyProps } from '../src/client/browser/view/BrowserBody.tsx'
import { BrowserBody } from '../src/client/browser/view/BrowserBody.tsx'
import { WEB_BROWSER_SANDBOX } from '../src/client/browser/view/IframePresentation.ts'
import { createIframePage } from '../src/client/browser/pages.ts'
import { zh } from '../src/client/locales.ts'
import { browserAddressCheckpoint, type BrowserTabState } from '../src/client/browser/BrowserPersistence.ts'
import type { BrowserPageFactory, BrowserPageOptions } from '../src/client/browser/BrowserPage.ts'
import { createSnapshotStore } from '@ocean/ocean-client-store'
import { emptyBrowserFrame, type BrowserFrameState } from '../src/client/browser/BrowserFrame.ts'

const SESSION = 'session' as SessionId
const TAB = 'tab' as TabId
const messages: Readonly<Record<string, string>> = zh
const lifetimes = new Set<AbortController>()
const controllers: BrowserInjected[] = []
let mountSequence = 0

function hookOf<T>(store: { subscribe(listener: () => void): () => void; getSnapshot(): T }) {
  return function useSelector<S>(select: (state: T) => S): S {
    return select(useSyncExternalStore(
      listener => store.subscribe(listener),
      () => store.getSnapshot(),
    ))
  }
}

const absentState = {
  subscribe: (_listener: () => void): (() => void) => () => {},
  getSnapshot: (): BrowserControllerState | undefined => undefined,
}

function mountBrowser(navigation?: { readonly url?: string },
  options: { initial?: BrowserTabState; createPage?: BrowserPageFactory; refreshShortcut?: ReturnType<BrowserBodyProps['useTabInfo']>['tab']['refreshShortcut'] } = {}) {
  const scope = `browser-body-test-${String(++mountSequence)}`
  const store = createBrowserStore().create(scope)
  if (options.initial !== undefined) store.actions.replace(TAB, options.initial)
  const lifetime = new AbortController()
  lifetimes.add(lifetime)
  const injected = createBrowserControllers(scope, store.actions, options.createPage ?? createIframePage, () => true)
  controllers.push(injected)
  const { hooks, keyedHooks, ...commands } = injected
  const tabActions = { bindCommands: vi.fn<ReturnType<BrowserBodyProps['useTabInfo']>['tab']['actions']['bindCommands']>(() => vi.fn()), openResource: vi.fn(), openTab: vi.fn(), close: vi.fn() }
  const props: Pick<BrowserBodyProps, 'sessionId' | 'useTabInfo' | 'useStore' | 'actions' | 't' | 'useBrowserState' | 'useBrowserVisits'>
    & Omit<BrowserInjected, 'keyedHooks' | 'hooks'> = {
      sessionId: SESSION,
      useTabInfo: () => ({
        sidebar: { expanded: true, fullscreen: false }, panel: { id: 'pane' as PaneId, isFloating: false },
        tab: {
          id: TAB, kind: 'browser', title: 'Browser', contentId: 'sidebar://browser/1', visible: true,
          navigation: { address: 'sidebar://browser/1', params: navigation, revision: 0 },
          signal: lifetime.signal,
          actions: tabActions, refreshShortcut: options.refreshShortcut,
        },
      }),
      useStore: hookOf(store),
      actions: store.actions,
      t: (key, params) => {
        const template = messages[key] ?? key
        return params === undefined ? template : template.replace(/\{(\w+)\}/g, (_match, name: string) => String(params[name]))
      },
      ...commands,
      useBrowserVisits: hookOf(hooks.browserVisits),
      useBrowserState: (key: string) => {
        const state = keyedHooks.browserState(key) ?? absentState
        return useSyncExternalStore(state.subscribe, state.getSnapshot)
      },
    }
  const appendNote = vi.fn(() => true)
  const inputActions = { appendNote, captureInsertion: () => ({ draftRev: 4, start: 0, end: 0 }) }
  const renderBody = () => render(<BrowserBody {...{ ...props, inputActions } as BrowserBodyProps} />)
  return {
    view: renderBody(), appendNote, remount: renderBody, store, lifetime, injected, tabActions,
  }
}

afterEach(async () => {
  cleanup()
  await Promise.all(controllers.splice(0).map(controller => controller.dispose()))
  for (const lifetime of lifetimes) lifetime.abort()
  lifetimes.clear()
  localStorage.clear()
  vi.restoreAllMocks()
})

describe('BrowserBody', () => {
  it('shows a storage error when the history database cannot open and leaves the tab usable', async () => {
    vi.spyOn(indexedDB, 'open').mockImplementation(() => { throw new DOMException('Denied', 'SecurityError') })
    const { view } = mountBrowser({ url: 'https://storage.example/' })
    fireEvent.click(view.getByRole('button', { name: zh['menu.label'] }))
    fireEvent.click(view.getByRole('menuitem', { name: zh['menu.history'] }))
    const panel = view.getByRole('region', { name: zh['menu.history'] })
    await within(panel).findByText(zh['history.unavailable'])
    expect(view.container.querySelector('iframe')?.src).toBe('https://storage.example/')
  })

  it('only displays accounts from the committed private HTTPS page and keeps site data clearing explicit', async () => {
    const target = { kind: 'https' as const, url: 'https://login.example/account', title: 'Example' }
    const frame = createSnapshotStore<BrowserFrameState>({ ...emptyBrowserFrame(), agentEnabled: false, target, address: 'observed' })
    const runProfile = vi.fn(async () => ({ status: 'ok' as const, accounts: ['saved-account'] }))
    const { view } = mountBrowser(undefined, { createPage: () => ({
      presentation: { mount: () => () => {} },
      frame: { getSnapshot: () => frame.getSnapshot(), subscribe: listener => frame.subscribe(listener), runProfile,
        loadUrl: vi.fn(), goBack: vi.fn(), goForward: vi.fn(), reload: vi.fn(), dispose: async () => {} },
    }) })
    const menuButton = view.getByRole('button', { name: zh['menu.label'] })
    fireEvent.click(menuButton)
    fireEvent.click(view.getByRole('menuitem', { name: zh['menu.passwords'] }))
    await view.findByText('saved-account')
    expect(runProfile).toHaveBeenNthCalledWith(1, { action: 'detect-login', origin: 'https://login.example' })
    expect(runProfile).toHaveBeenNthCalledWith(2, { action: 'list-logins', origin: 'https://login.example' })
    act(() => { frame.set({ ...frame.getSnapshot(), loading: true }) })
    expect(view.queryByText('saved-account')).toBeNull()
    act(() => { frame.set({ ...frame.getSnapshot(), target: { ...target, kind: 'http', url: 'http://login.example/' }, loading: false }) })
    expect(view.getByText(zh['passwords.open'])).toBeDefined()
    expect(runProfile).toHaveBeenCalledTimes(2)
    act(() => { frame.set({ ...frame.getSnapshot(), agentEnabled: true }) })
    expect(view.queryByRole('region', { name: zh['menu.passwords'] })).toBeNull()
    fireEvent.click(menuButton)
    expect(view.getByRole('menuitem', { name: zh['menu.passwords'] })).toHaveProperty('disabled', true)
    fireEvent.click(view.getByRole('menuitem', { name: zh['menu.siteData'] }))
    expect(runProfile).toHaveBeenCalledTimes(2)
    fireEvent.click(view.getByRole('button', { name: zh['siteData.clear'] }))
    await view.findByText(zh['siteData.cleared'])
    expect(runProfile).toHaveBeenLastCalledWith({ action: 'clear-site-data' })
  })

  it('opens the history menu, searches and reopens a visit, then clears visits without disturbing the current page', async () => {
    const mounted = mountBrowser({ url: 'https://one.example/path?token=private#secret' })
    const { view } = mounted
    const frame = (): HTMLIFrameElement => view.container.querySelector('iframe')!
    const menuButton = view.getByRole('button', { name: zh['menu.label'] })
    fireEvent.click(menuButton)
    await waitFor(() => { expect(document.activeElement).toBe(view.getByRole('menuitem', { name: zh['menu.history'] })) })
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    expect(view.queryByRole('menuitem')).toBeNull()
    const openHistory = (): HTMLElement => {
      fireEvent.click(menuButton)
      const item = view.getByRole('menuitem', { name: zh['menu.history'] })
      expect(view.queryByRole('menuitem', { name: zh['menu.passwords'] })).toBeNull()
      fireEvent.click(item)
      return view.getByRole('region', { name: zh['menu.history'] })
    }
    const address = view.getByRole('textbox')
    fireEvent.load(frame())
    fireEvent.change(address, { target: { value: 'https://two.example/' } })
    fireEvent.submit(address.closest('form')!)
    fireEvent.load(frame())
    fireEvent.load(frame())
    let panel = openHistory()
    await waitFor(() => { expect(within(panel).getAllByRole('listitem')).toHaveLength(2) })
    const search = within(panel).getByRole('searchbox')
    fireEvent.keyDown(search, { key: 'a' })
    fireEvent.change(search, { target: { value: 'absent' } })
    expect(within(panel).getByRole('status').textContent).toBe(zh['history.noMatches'])
    fireEvent.change(search, { target: { value: 'ONE' } })
    expect(panel.textContent).not.toMatch(/two\.example|private|secret/)
    fireEvent.click(within(panel).getByRole('button', { name: /one\.example/ }))
    expect(frame().src).toBe('https://one.example/path')
    fireEvent.load(frame())
    panel = openHistory()
    fireEvent.click(within(panel).getByRole('button', { name: zh['history.clear'] }))
    fireEvent.click(within(panel).getByRole('button', { name: 'cancel' }))
    expect(within(panel).getAllByRole('listitem')).toHaveLength(2)
    fireEvent.click(within(panel).getByRole('button', { name: zh['history.clear'] }))
    fireEvent.click(within(panel).getByRole('button', { name: 'delete' }))
    await waitFor(() => { expect(within(panel).getByRole('status').textContent).toBe(zh['history.empty']) })
    expect(frame().src).toBe('https://one.example/path')
    fireEvent.load(frame())
    expect(mounted.injected.hooks.browserVisits.getSnapshot()).toEqual([])
    fireEvent.keyDown(within(panel).getByRole('button', { name: 'close' }), { key: 'Escape' })
    expect(view.queryByRole('region', { name: zh['menu.history'] })).toBeNull()
    expect(document.activeElement).toBe(menuButton)
  })

  it('shows the handoff banner without a message', () => {
    const state = createSnapshotStore<BrowserFrameState>({ ...emptyBrowserFrame(), agentEnabled: true, handoffActive: true })
    const mounted = mountBrowser(undefined, { createPage: () => ({
      presentation: { mount: () => () => {} },
      frame: { getSnapshot: () => state.getSnapshot(), subscribe: listener => state.subscribe(listener),
        loadUrl: vi.fn(), goBack: vi.fn(), goForward: vi.fn(), reload: vi.fn(), dispose: async () => {},
        agent: { setEnabled: vi.fn(), resume: vi.fn() } },
    }) })
    expect(mounted.view.getByRole('status').textContent).toBe(`${zh['handoff.waiting']}${zh['handoff.resume']}`)
  })

  it('shows the handoff banner and resumes the agent', () => {
    const state = createSnapshotStore<BrowserFrameState>({ ...emptyBrowserFrame(), agentEnabled: true,
      handoffActive: true, handoffMessage: 'log in please' })
    const resume = vi.fn()
    const mounted = mountBrowser(undefined, { createPage: () => ({
      presentation: { mount: () => () => {} },
      frame: { getSnapshot: () => state.getSnapshot(), subscribe: listener => state.subscribe(listener),
        loadUrl: vi.fn(), goBack: vi.fn(), goForward: vi.fn(), reload: vi.fn(), dispose: async () => {},
        agent: { setEnabled: vi.fn(), resume } },
    }) })
    expect(mounted.view.getByRole('status').textContent).toContain('log in please')
    expect(mounted.view.queryByText(zh['agent.notice'])).toBeNull()
    fireEvent.click(mounted.view.getByRole('button', { name: zh['handoff.resume'] }))
    expect(resume).toHaveBeenCalledOnce()
  })
  it('renders an Agent bind failure as an alert', () => {
    const state = createSnapshotStore<BrowserFrameState>({ ...emptyBrowserFrame(), agentEnabled: false, agentFailure: 'bind' })
    const mounted = mountBrowser(undefined, { createPage: () => ({
      presentation: { mount: () => () => {} },
      frame: { getSnapshot: () => state.getSnapshot(), subscribe: listener => state.subscribe(listener),
        loadUrl: vi.fn(), goBack: vi.fn(), goForward: vi.fn(), reload: vi.fn(), dispose: async () => {},
        agent: { setEnabled: vi.fn(), resume: vi.fn() } },
    }) })
    expect(mounted.view.getByRole('alert').textContent).toContain(zh['agent.bind'])
  })
  it('offers Agent sharing only when the carrier supports it', () => {
    const state = createSnapshotStore<BrowserFrameState>({ ...emptyBrowserFrame(), agentEnabled: false })
    const setEnabled = vi.fn()
    const mounted = mountBrowser(undefined, { createPage: () => ({
      presentation: { mount: () => () => {} },
      frame: { getSnapshot: () => state.getSnapshot(), subscribe: listener => state.subscribe(listener),
        loadUrl: vi.fn(), goBack: vi.fn(), goForward: vi.fn(), reload: vi.fn(), dispose: async () => {},
        agent: { setEnabled, resume: vi.fn() } },
    }) })
    expect(mounted.view.queryByRole('button', { name: zh['agent.enable'] })).not.toBeNull()
    fireEvent.click(mounted.view.getByRole('button', { name: zh['agent.enable'] }))
    expect(setEnabled).toHaveBeenCalledWith(true)
    act(() => { state.set({ ...state.getSnapshot(), agentEnabled: true }) })
    expect(mounted.view.getByRole('status').textContent).toContain(zh['agent.notice'])
    expect(mounted.view.getByRole('button', { name: zh['agent.disable'] })).toBeDefined()
  })
  it('displays the effective browser refresh accelerator', () => {
    const mounted = mountBrowser(undefined, { refreshShortcut: { id: 'page.refresh' as never,
      label: 'Refresh', aliases: [], binding: null, keys: ['Ctrl', 'R'], aria: 'Control+R',
      modified: true, conflicts: [], issue: null } })
    expect(mounted.view.getByRole('button', { name: zh.reload }).getAttribute('aria-keyshortcuts')).toBe('Control+R')
  })
  it('shows the saved title and URL without loading until Restore is clicked', async () => {
    const target = { kind: 'https' as const, url: 'https://saved.example/page', title: 'Saved title' }
    const mounted = mountBrowser(undefined, { initial: browserAddressCheckpoint(target, 1) })
    expect(mounted.view.getByText(target.title)).toBeDefined()
    expect(mounted.view.getByText(target.url)).toBeDefined()
    expect(mounted.view.container.querySelector('iframe')).toBeNull()
    expect(mounted.view.getByRole('button', { name: zh.reload })).toHaveProperty('disabled', false)
    fireEvent.click(mounted.view.getByRole('button', { name: zh['restore.action'] }))
    await waitFor(() => { expect(mounted.view.container.querySelector('iframe')?.src).toBe(target.url) })
    expect(mounted.view.queryByText(target.title)).toBeNull()
  })

  it('renders native error details and routes provider open requests through the source tab', () => {
    const state = createSnapshotStore<BrowserFrameState>({ ...emptyBrowserFrame(), error: { code: -105, description: 'DNS failure' } })
    const providers: BrowserPageOptions[] = []
    const mounted = mountBrowser(undefined, { createPage: (options) => {
      providers.push(options)
      return {
        presentation: { mount: () => () => {} },
        frame: { getSnapshot: () => state.getSnapshot(), subscribe: listener => state.subscribe(listener),
          loadUrl: vi.fn(), goBack: vi.fn(), goForward: vi.fn(), reload: vi.fn(), dispose: async () => {} },
      }
    } })
    expect(mounted.view.getByRole('status').textContent).toContain('DNS failure')
    expect(mounted.view.getByRole('status').textContent).toContain('-105')
    act(() => { state.set({ ...state.getSnapshot(), error: { code: -105, description: undefined } }) })
    expect(mounted.view.getByRole('status').textContent).toBe(zh['load.failed'])
    act(() => { providers[0]!.openRequested('https://new.example/') })
    expect(mounted.tabActions.openTab).toHaveBeenCalledExactlyOnceWith('browser', {
      params: { url: 'https://new.example/' }, revealIfOpened: false,
    })
  })

  it('opens the failed page externally from the load-failure recovery', () => {
    const open = vi.spyOn(window, 'open').mockImplementation(() => null)
    const target = { kind: 'https' as const, url: 'https://failed.example/page', title: 'Failed page' }
    const state = createSnapshotStore<BrowserFrameState>({
      ...emptyBrowserFrame(), target, address: 'observed', error: { code: -105, description: 'DNS failure' },
    })
    const mounted = mountBrowser(undefined, { createPage: () => ({
      presentation: { mount: () => () => {} },
      frame: { getSnapshot: () => state.getSnapshot(), subscribe: listener => state.subscribe(listener),
        loadUrl: vi.fn(), goBack: vi.fn(), goForward: vi.fn(), reload: vi.fn(), dispose: async () => {} },
    }) })
    // The toolbar and the recovery section both offer the external action; the recovery one is last.
    const external = mounted.view.getAllByRole('button', { name: zh.external }).at(-1)!
    expect(external).toHaveProperty('disabled', false)
    fireEvent.click(external)
    expect(open).toHaveBeenCalledExactlyOnceWith(target.url, '_blank', 'noopener,noreferrer')
  })

  it('routes address input to the controller and renders parser failures', async () => {
    const mounted = mountBrowser()
    const input = mounted.view.getByRole('textbox')
    fireEvent.change(input, { target: { value: 'javascript:alert(1)' } })
    fireEvent.submit(input.closest('form')!)
    await waitFor(() => { expect(mounted.view.getByRole('alert').textContent).toBe(zh['error.protocol']) })
    expect(input).toHaveProperty('value', 'javascript:alert(1)')
    expect(mounted.view.container.querySelector('iframe')).toBeNull()
    fireEvent.change(input, { target: { value: 'file:///work/index.html' } })
    fireEvent.submit(input.closest('form')!)
    expect(mounted.view.getByRole('alert').textContent).toBe(zh['error.protocol'])
  })

  it('renders HTTPS in the fixed sandbox and follows controller history', async () => {
    const mounted = mountBrowser()
    const input = mounted.view.getByRole('textbox')
    fireEvent.change(input, { target: { value: 'example.com/one' } })
    fireEvent.submit(input.closest('form')!)
    await waitFor(() => { expect(mounted.view.container.querySelector('iframe')).not.toBeNull() })
    expect(input).toHaveProperty('value', 'https://example.com/one')
    let frame = mounted.view.container.querySelector('iframe')!
    expect(frame.getAttribute('src')).toBe('https://example.com/one')
    expect(frame.getAttribute('sandbox')).toBe(WEB_BROWSER_SANDBOX)
    expect(frame.getAttribute('allow')).toBeNull()
    // jsdom does not reflect the iframe referrerPolicy property to its attribute.
    expect(frame.referrerPolicy).toBe('no-referrer')
    const disableSandbox = mounted.view.getByRole('button', { name: zh['sandbox.disable'] })
    const protectedMark = disableSandbox.querySelector('svg path:last-child')?.getAttribute('d')
    fireEvent.click(disableSandbox)
    await waitFor(() => { expect(mounted.view.container.querySelector('iframe')?.getAttribute('sandbox')).toBeNull() })
    expect(mounted.view.getByRole('status').textContent).toBe(zh['sandbox.warning'])
    const enableSandbox = mounted.view.getByRole('button', { name: zh['sandbox.enable'] })
    expect(enableSandbox.querySelector('svg path:last-child')?.getAttribute('d')).not.toBe(protectedMark)
    fireEvent.click(enableSandbox)
    await waitFor(() => { expect(mounted.view.container.querySelector('iframe')?.getAttribute('sandbox')).toBe(WEB_BROWSER_SANDBOX) })
    expect(mounted.view.getByRole('button', { name: zh['sandbox.disable'] }).querySelector('svg path:last-child')?.getAttribute('d')).toBe(protectedMark)

    fireEvent.change(input, { target: { value: 'https://example.com/two' } })
    fireEvent.submit(input.closest('form')!)
    await waitFor(() => { expect(mounted.view.container.querySelector('iframe')?.getAttribute('src')).toBe('https://example.com/two') })
    fireEvent.click(mounted.view.getByRole('button', { name: zh.back }))
    await waitFor(() => { expect(mounted.view.container.querySelector('iframe')?.getAttribute('src')).toBe('https://example.com/one') })
    expect(input).toHaveProperty('value', 'https://example.com/one')
    frame = mounted.view.container.querySelector('iframe')!
    expect(frame.getAttribute('src')).toBe('https://example.com/one')
    expect(mounted.store.getSnapshot().byTab[TAB]?.index).toBe(0)
    fireEvent.click(mounted.view.getByRole('button', { name: zh.forward }))
    await waitFor(() => { expect(mounted.view.container.querySelector('iframe')?.getAttribute('src')).toBe('https://example.com/two') })
    expect(input).toHaveProperty('value', 'https://example.com/two')

    const beforeReload = mounted.store.getSnapshot().byTab[TAB]!.request!.revision
    fireEvent.click(mounted.view.getByRole('button', { name: zh.reload }))
    expect(mounted.store.getSnapshot().byTab[TAB]!.request?.revision).toBe(beforeReload + 1)
    fireEvent.submit(input.closest('form')!)
    expect(mounted.store.getSnapshot().byTab[TAB]!.request?.revision).toBe(beforeReload + 2)
    act(() => { mounted.tabActions.bindCommands.mock.calls.at(-1)![0].refresh!() })
    expect(mounted.store.getSnapshot().byTab[TAB]!.request?.revision).toBe(beforeReload + 3)
  })

  it('marks later frame loads unknown and limits unsafe toolbar actions', async () => {
    const open = vi.spyOn(window, 'open').mockImplementation(() => null)
    const mounted = mountBrowser()
    const input = mounted.view.getByRole('textbox')
    fireEvent.change(input, { target: { value: 'https://example.com/one' } })
    fireEvent.submit(input.closest('form')!)
    await waitFor(() => { expect(mounted.view.container.querySelector('iframe')).not.toBeNull() })
    fireEvent.change(input, { target: { value: 'https://example.com/two' } })
    fireEvent.submit(input.closest('form')!)
    await waitFor(() => { expect(mounted.view.container.querySelector('iframe')?.getAttribute('src')).toBe('https://example.com/two') })
    const frame = mounted.view.container.querySelector('iframe')!
    const revision = mounted.store.getSnapshot().byTab[TAB]!.request!.revision

    fireEvent.load(frame)
    expect(mounted.store.getSnapshot().byTab[TAB]?.navigation).toEqual({ status: 'known', revision })
    expect(mounted.view.getByRole('button', { name: zh.back })).toHaveProperty('disabled', false)
    fireEvent.load(frame)
    expect(mounted.store.getSnapshot().byTab[TAB]?.navigation).toEqual({ status: 'unknown', revision })
    expect(mounted.view.getByText(zh['address.changed'])).toBeDefined()
    expect(mounted.view.getByRole('button', { name: zh.back })).toHaveProperty('disabled', true)
    expect(mounted.view.getByRole('button', { name: zh.forward })).toHaveProperty('disabled', true)
    expect(mounted.view.getByRole('button', { name: zh.external })).toHaveProperty('disabled', true)
    expect(mounted.view.getByRole('button', { name: zh.reload })).toHaveProperty('disabled', false)
    fireEvent.click(mounted.view.getByRole('button', { name: zh.external }))
    expect(open).not.toHaveBeenCalled()

    fireEvent.click(mounted.view.getByRole('button', { name: zh.reload }))
    expect(mounted.store.getSnapshot().byTab[TAB]?.navigation).toEqual({ status: 'loading', revision: revision + 1 })
  })

  it('shows a best-effort iframe error notice until the next controlled load', async () => {
    const mounted = mountBrowser()
    const input = mounted.view.getByRole('textbox')
    fireEvent.change(input, { target: { value: 'https://example.com/one' } })
    fireEvent.submit(input.closest('form')!)
    await waitFor(() => { expect(mounted.view.container.querySelector('iframe')).not.toBeNull() })
    const failedFrame = mounted.view.container.querySelector('iframe')!

    fireEvent.error(failedFrame)
    expect(mounted.injected.keyedHooks.browserState(TAB)?.getSnapshot().frame.error).toBeDefined()
    await waitFor(() => { expect(mounted.view.getByText(zh['load.failed'])).toBeDefined() })
    expect(mounted.view.getByRole('heading', { name: zh['load.failed.title'] })).toBeDefined()
    // The recovery surface and toolbar expose the same real reload operation.
    fireEvent.click(mounted.view.getAllByRole('button', { name: zh.reload }).at(-1)!)
    await waitFor(() => { expect(mounted.view.queryByText(zh['load.failed'])).toBeNull() })
    fireEvent.error(failedFrame)
    expect(mounted.view.queryByText(zh['load.failed'])).toBeNull()
  })

  it('loads loopback under the default sandbox and keeps it across sandbox changes', async () => {
    const mounted = mountBrowser()
    const input = mounted.view.getByRole('textbox')
    fireEvent.change(input, { target: { value: 'http://localhost:5173/' } })
    fireEvent.submit(input.closest('form')!)
    await waitFor(() => { expect(mounted.view.container.querySelector('iframe')?.getAttribute('src')).toBe('http://localhost:5173/') })
    expect(mounted.view.container.querySelector('iframe')?.getAttribute('sandbox')).toBe(WEB_BROWSER_SANDBOX)

    fireEvent.click(mounted.view.getByRole('button', { name: zh['sandbox.disable'] }))
    await waitFor(() => { expect(mounted.view.container.querySelector('iframe')?.getAttribute('sandbox')).toBeNull() })
    fireEvent.click(mounted.view.getByRole('button', { name: zh['sandbox.enable'] }))
    await waitFor(() => { expect(mounted.view.container.querySelector('iframe')?.getAttribute('sandbox')).toBe(WEB_BROWSER_SANDBOX) })
    expect(mounted.view.container.querySelector('iframe')?.getAttribute('src')).toBe('http://localhost:5173/')
  })

  it('opens known Web targets externally and consumes an initial typed navigation', async () => {
    const open = vi.spyOn(window, 'open').mockImplementation(() => null)
    const mounted = mountBrowser({ url: 'https://initial.example/path' })
    const input = mounted.view.getByRole('textbox') as HTMLInputElement
    await waitFor(() => { expect(input.value).toBe('https://initial.example/path') })
    await waitFor(() => { expect(mounted.view.container.querySelector('iframe')).not.toBeNull() })
    fireEvent.click(mounted.view.getByRole('button', { name: zh.external }))
    expect(open).toHaveBeenCalledWith('https://initial.example/path', '_blank', 'noopener,noreferrer')
  })

  it('keeps a rejected initial URL in the address input for editing', async () => {
    const mounted = mountBrowser({ url: 'file:/work/index.html' })
    const input = mounted.view.getByRole('textbox')
    await waitFor(() => { expect(mounted.view.getByRole('alert').textContent).toBe(zh['error.protocol']) })
    expect(input).toHaveProperty('value', 'file:/work/index.html')
    expect(mounted.view.container.querySelector('iframe')).toBeNull()
  })

  it('reloads the latest controlled URL instead of replaying the initial URL after remount', async () => {
    const mounted = mountBrowser({ url: 'https://initial.example/path' })
    const input = mounted.view.getByRole('textbox')
    await waitFor(() => { expect(mounted.view.container.querySelector('iframe')?.getAttribute('src')).toBe('https://initial.example/path') })
    fireEvent.change(input, { target: { value: 'https://latest.example/path' } })
    fireEvent.submit(input.closest('form')!)
    await waitFor(() => { expect(mounted.view.container.querySelector('iframe')?.getAttribute('src')).toBe('https://latest.example/path') })

    mounted.view.unmount()
    const remounted = mounted.remount()
    await waitFor(() => { expect(remounted.container.querySelector('iframe')?.getAttribute('src')).toBe('https://latest.example/path') })
    expect(remounted.getByRole('textbox')).toHaveProperty('value', 'https://latest.example/path')
    expect(mounted.store.getSnapshot().byTab[TAB]?.entries.at(-1)?.url).toBe('https://latest.example/path')
  })

})

it('reviews the selected element, strips URL parameters and attaches a screenshot only on request', async () => {
  const target = { kind: 'https' as const, url: 'https://site.test/path?query=ignored#section', title: 'Demo' }
  const state = createSnapshotStore<BrowserFrameState>({ ...emptyBrowserFrame(), agentEnabled: true, target, address: 'observed' })
  const guest = document.createElement('webview')
  guest.dataset.sidebarBrowserFrame = 'webview'
  const capturePage = vi.fn(async () => ({ toDataURL: () => 'data:image/png;base64,AQID' }))
  const executeJavaScript = vi.fn(async () => ({ selector: 'button:nth-child(2)', left: 0.1, top: 0.2, width: 0.2, height: 0.1 }))
  Object.assign(guest, { getURL: () => target.url, executeJavaScript, capturePage })
  const { view, appendNote } = mountBrowser(undefined, { createPage: () => ({
    presentation: { mount: (id) => { document.getElementById(id)!.append(guest); return () => { guest.remove() } } },
    frame: { getSnapshot: () => state.getSnapshot(), subscribe: listener => state.subscribe(listener),
      loadUrl: vi.fn(), goBack: vi.fn(), goForward: vi.fn(), reload: vi.fn(), dispose: async () => {} },
  }) })
  const start = () => fireEvent.click(view.getByRole('button', { name: zh['note.start'] }))
  const pick = () => fireEvent.click(view.getByRole('button', { name: zh['note.pick'] }))
  for (const include of [false, true]) {
    start()
    pick()
    const field = await view.findByRole('textbox', { name: zh['note.comment'] })
    fireEvent.change(field, { target: { value: 'Move it' } })
    const checkbox = view.getByRole('checkbox')
    expect(checkbox).toHaveProperty('checked', false)
    if (include) fireEvent.click(checkbox)
    fireEvent.click(view.getByRole('button', { name: zh['note.add'] }))
    await waitFor(() => { expect(appendNote).toHaveBeenLastCalledWith('https://site.test/path\n`button:nth-child(2)`\nMove it', 4,
      include ? expect.objectContaining({ type: 'image/png', size: 3 }) : undefined) })
    expect(capturePage).toHaveBeenCalledTimes(Number(include))
  }
  expect(executeJavaScript).toHaveBeenCalledWith(expect.stringContaining('elementFromPoint'), false)
  start()
  executeJavaScript.mockResolvedValueOnce({ selector: 'untrusted text', left: 0, top: 0, width: 1, height: 1 })
  pick()
  await view.findByRole('alert')
  act(() => { state.set({ ...state.getSnapshot(), agentEnabled: false }) })
  expect(view.queryByRole('button', { name: zh['note.pick'] })).toBeNull()
  expect(appendNote).toHaveBeenCalledTimes(2)
})

it('toggles the phone preview menu and offers to save an entered login', async () => {
  const target = { kind: 'https' as const, url: 'https://login.example/account', title: 'Example' }
  const frame = createSnapshotStore<BrowserFrameState>({ ...emptyBrowserFrame(), agentEnabled: false, target, address: 'observed' })
  const runProfile = vi.fn(async (request: { action: string }) => request.action === 'detect-login'
    ? { status: 'ok' as const, formVisible: true }
    : { status: 'ok' as const })
  const { view } = mountBrowser(undefined, { createPage: () => ({
    presentation: { mount: () => () => {} },
    frame: { getSnapshot: () => frame.getSnapshot(), subscribe: listener => frame.subscribe(listener), runProfile,
      loadUrl: vi.fn(), goBack: vi.fn(), goForward: vi.fn(), reload: vi.fn(), dispose: async () => {} },
  }) })
  // Phone preview changes the content class and closes the menu.
  fireEvent.click(view.getByRole('button', { name: zh['menu.label'] }))
  fireEvent.click(view.getByRole('menuitem', { name: zh['menu.preview'] }))
  expect(view.container.querySelector('[class*="mobile"]')).not.toBeNull()
  fireEvent.click(view.getByRole('button', { name: zh['menu.label'] }))
  fireEvent.click(view.getByRole('menuitem', { name: zh['menu.full'] }))
  expect(view.container.querySelector('[class*="mobile"]')).toBeNull()

  // The offer appears only for an agent-off HTTPS page with a visible login form.
  const save = await view.findByRole('button', { name: zh['passwords.save'] })
  fireEvent.click(save)
  await view.findByRole('region', { name: zh['menu.passwords'] })
  expect(save.isConnected).toBe(false)

  // While a panel is open, a refreshed offer stays hidden; dismissing the panel reveals it.
  act(() => { frame.set({ ...frame.getSnapshot(), target: { ...target, url: 'https://login.example/account2' } }) })
  await waitFor(() => {
    expect(runProfile.mock.calls.filter(([request]) => request.action === 'detect-login')).toHaveLength(2)
  })
  expect(view.getAllByRole('button', { name: zh['passwords.save'] })).toHaveLength(1)
  const panelClose = [...view.getByRole('region', { name: zh['menu.passwords'] }).querySelectorAll('button')]
    .find(button => button.getAttribute('aria-label') === 'close')!
  fireEvent.click(panelClose)
  const offer = await view.findByRole('button', { name: zh['passwords.save'] })
  const offerClose = view.container.querySelector<HTMLButtonElement>('button[aria-label="close"]')!
  fireEvent.click(offerClose)
  expect(offer.isConnected).toBe(false)
  // Showing the offer again and then turning agent sharing on removes password access.
  act(() => { frame.set({ ...frame.getSnapshot(), target: { ...target, url: 'https://login.example/account3' } }) })
  const nextOffer = await view.findByRole('button', { name: zh['passwords.save'] })
  act(() => { frame.set({ ...frame.getSnapshot(), agentEnabled: true }) })
  await waitFor(() => { expect(nextOffer.isConnected).toBe(false) })
})
