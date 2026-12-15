// @vitest-environment jsdom
/** Browser type, Slot, locale, and HMR disposal through the real registries. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ShortcutRegistry } from '@ocean/ocean-client-shortcuts/src/client/registry.ts'
import type { ShortcutCommand, ShortcutPlatform } from '@ocean/ocean-client-shortcuts/client'
import { Context } from '@deepseek-ai/cordis'
import { createSnapshotStore } from '@ocean/ocean-client-store'
import { SidebarRightTabRegistry } from '@ocean/ocean-client-ui-sidebar-right/src/client/tab-registry.ts'
import { BrowserBody } from '../src/client/browser/view/BrowserBody.tsx'
import { BrowserTitle } from '../src/client/browser/view/BrowserTitle.tsx'
import type { BrowserInjected } from '../src/client/browser/BrowserController.ts'
import { BROWSER_ID, BROWSER_KIND } from '../src/client/definition.tsx'
import { apply, inject } from '../src/client/index.ts'
import { en, ja, zh, es, fr, de, ru, pt } from '../src/client/locales.ts'
import { createBrowserStore } from '../src/client/browser/store.ts'
import type { TabId } from '@ocean/ocean-client-ui-dockkit'
import type { DesktopBrowserBridge, DesktopBrowserLeaseId } from '../src/types.ts'

const contexts: Context[] = []

afterEach(async () => {
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
  localStorage.removeItem('ocean.browser.profiles.v1')
  vi.unstubAllGlobals()
})

interface Recorded {
  name: string
  key: string
  locale?: string
  store?: unknown
  inject?: unknown
  component: unknown
}

async function boot(platform: ShortcutPlatform = 'macos', runtime: 'desktop' | 'web' = 'desktop', workspaces: readonly { path: string }[] = []) {
  const ctx = new Context()
  contexts.push(ctx)
  const tabs = new SidebarRightTabRegistry(ctx)
  const registered: Recorded[] = []
  const slots = {
    inject: vi.fn((_name: string, register: () => () => void) => register()),
    register: vi.fn((options: Omit<Recorded, 'component'>, component: unknown) => {
      const entry: Recorded = { ...options, component }
      registered.push(entry)
      return () => { registered.splice(registered.indexOf(entry), 1) }
    }),
  }
  const dictionaries = new Map<string, unknown>()
  const locale = {
    bind: vi.fn(() => (key: string) => key),
    register: vi.fn((namespace: string, value: unknown) => {
      dictionaries.set(namespace, value)
      return () => { dictionaries.delete(namespace) }
    }),
  }
  const commands: { name: string; label?: () => string; available(session: never): boolean; ui: unknown }[] = []
  const commandUi = {
    register: vi.fn((contribution: { name: string; label?: () => string; available(session: never): boolean; ui: unknown }) => {
      commands.push(contribution)
      return () => { commands.splice(commands.indexOf(contribution), 1) }
    }),
  }
  const openTabs = createSnapshotStore<readonly { sessionId: string; tabId: TabId }[]>([])
  const target = { sessionId: 'session', paneId: 'pane' }
  const sidebar = { openTabs, commandTarget: vi.fn<() => typeof target | undefined>(() => target),
    openTabFromTarget: vi.fn(), openTabIn: vi.fn() }
  const registry = new ShortcutRegistry(runtime, platform)
  ctx.provide('sidebarRight', sidebar as never)
  ctx.provide('shortcuts', { register: (command: ShortcutCommand) => registry.register(command) } as never)
  ctx.provide('sidebarRightTabs', tabs as never)
  ctx.provide('workspaces', { list: createSnapshotStore({ phase: 'ready', items: workspaces }) } as never)
  ctx.provide('slots', slots as never)
  ctx.provide('locale', locale as never)
  ctx.provide('commandUi', commandUi as never)
  const fiber = ctx.plugin({ inject: [...inject], apply })
  await fiber.await()
  return { tabs, registered, dictionaries, fiber, openTabs, registry, sidebar, target, commands, commandUi }
}

describe('ui-sidebar-browser apply', () => {
  it.each([
    { protocolVersion: 0, hasBridge: true },
    { protocolVersion: 1, hasBridge: true },
    { protocolVersion: 1, hasBridge: true, selected: 'project' },
    { protocolVersion: 1, hasBridge: true, selected: 'profile:user:QA' },
    { protocolVersion: 1, hasBridge: false },
  ])('binds a session controller under Desktop protocol $protocolVersion with native guests $hasBridge', async ({ protocolVersion, hasBridge, selected }) => {
    if (selected) localStorage.setItem('ocean.browser.profiles.v1', JSON.stringify({ selected, names: ['QA'] }))
    const acquire = vi.fn(async () => ({ lease: 'test-lease' as DesktopBrowserLeaseId, partition: 'test-partition' }))
    const bridge: DesktopBrowserBridge = {
      acquire,
      release: vi.fn(async () => {}),
      onOpenRequested: vi.fn(() => () => {}),
      runProfile: vi.fn<DesktopBrowserBridge['runProfile']>(),
      bindAgent: vi.fn(async () => {}),
      unbindAgent: vi.fn(async () => {}),
      onHandoff: vi.fn(() => () => {}),
      resumeAgent: vi.fn(async () => {}),
    }
    vi.stubGlobal('oceanDesktop', { protocolVersion, ...(hasBridge ? { browser: bridge } : {}) })
    const native = hasBridge && protocolVersion === 1
    const h = await boot()
    expect(h.tabs.get(BROWSER_KIND)?.keepMounted).toBe(native)
    const injectFace = h.registered.find(entry => entry.name === 'sidebar.right.pane.tab')!.inject as
      (sessionId: string, actions: Parameters<BrowserInjected['rebind']>[0]) => BrowserInjected
    const firstStore = createBrowserStore().create(`apply-first-${protocolVersion}`)
    const replacementStore = createBrowserStore().create(`apply-replacement-${protocolVersion}`)
    const controller = injectFace('session', firstStore.actions)
    expect(injectFace('session', replacementStore.actions)).toBe(controller)
    const host = document.createElement('div')
    host.id = `browser-apply-${protocolVersion}`
    document.body.append(host)
    const signal = new AbortController()
    const tabId = 'apply-tab' as TabId
    try {
      controller.mount({ tabId, signal: signal.signal, viewportId: host.id, applicationOrigin: 'https://ocean.example',
        initial: undefined, initialUrl: 'https://example.test/', openTab: vi.fn() })
      expect(replacementStore.getSnapshot().byTab[tabId]).toBeDefined()
      expect(firstStore.getSnapshot().byTab[tabId]).toBeUndefined()
      if (native) await vi.waitFor(() => { expect(acquire).toHaveBeenCalledWith(selected === 'project' ? 'session:session' : selected ?? 'profile:default') })
      else expect(host.querySelector('iframe')).not.toBeNull()
      h.openTabs.set([{ sessionId: 'other', tabId }, { sessionId: 'session', tabId: 'other-tab' as TabId }])
      signal.abort()
      expect(replacementStore.getSnapshot().byTab[tabId]).toBeUndefined()
      const reopened = new AbortController()
      controller.mount({ tabId, signal: reopened.signal, viewportId: host.id, applicationOrigin: 'https://ocean.example',
        initial: undefined, initialUrl: 'https://retained.example/', openTab: vi.fn() })
      h.openTabs.set([{ sessionId: 'session', tabId }])
      reopened.abort()
      expect(replacementStore.getSnapshot().byTab[tabId]).toBeDefined()
      const active = new AbortController()
      controller.mount({ tabId, signal: active.signal, viewportId: host.id, applicationOrigin: 'https://ocean.example',
        initial: undefined, initialUrl: undefined, openTab: vi.fn() })
      await h.fiber.dispose()
      expect(controller.keyedHooks.browserState(tabId)).toBeUndefined()
    } finally {
      await h.fiber.dispose()
      host.remove()
    }
  })

  it('registers a multi-instance builtin and its body and title', async () => {
    const { tabs, registered, dictionaries } = await boot()
    const definition = tabs.get(BROWSER_KIND)
    expect(definition).toMatchObject({ id: BROWSER_ID, kind: BROWSER_KIND, multiple: true, priority: 'builtin' })
    expect(definition?.title('sidebar://browser')).toBe('type.label')
    expect(definition?.guide?.map(entry => [entry.order, entry.title(), entry.description?.()]))
      .toEqual([[30, 'guide.title', 'guide.description']])
    expect(dictionaries.get('sidebarBrowser')).toEqual({ zh, en, ja, es, fr, de, ru, pt })
    expect(dictionaries.get('sidebarBrowser')).toMatchObject({
      zh: { 'guide.description': '浏览网页' },
      en: { 'guide.description': 'Browse web pages' },
    })
    expect(registered.map(entry => [entry.name, entry.key, entry.locale, entry.component])).toEqual([
      ['sidebar.right.pane.tab', BROWSER_ID, 'sidebarBrowser', BrowserBody],
      ['sidebar.right.pane.tab.title', BROWSER_ID, undefined, BrowserTitle],
    ])
    expect(registered[0]?.store).toBeDefined()
    expect(registered[0]?.inject).toBeTypeOf('function')
    const injectFace = registered[0]?.inject as ((sessionId: string, actions: unknown) => unknown)
    const browser = injectFace('session', { replace: vi.fn(), forget: vi.fn() }) as BrowserInjected
    expect(browser.keyedHooks.browserState('missing')).toBeUndefined()
    expect(typeof browser.mount).toBe('function')
  })

  it.each(['macos', 'windows'] as const)('opens the resolved Browser target with the %s default and releases the shortcut', async (platform) => {
    const h = await boot(platform)
    try {
      expect(h.registry.catalog.getSnapshot()[0]?.keys).toEqual(platform === 'macos' ? ['⌘', 'T'] : ['Ctrl', '+', 'T'])
      expect(h.tabs.get(BROWSER_KIND)?.guide?.[0]?.commandId).toBe('browser.new')
      const gesture = { code: 'KeyT', control: platform === 'windows', meta: platform === 'macos',
        alt: false, shift: false, repeat: false, composing: false, defaultPrevented: false }
      const context = { region: 'page' as const, modal: null, target: null }
      const consume = vi.fn()
      expect(h.registry.dispatch(gesture, context, consume).status).toBe('handled')
      expect(h.sidebar.openTabFromTarget).toHaveBeenCalledExactlyOnceWith('browser', h.target)
      h.registry.dispatch({ ...gesture, repeat: true }, context, consume)
      expect(h.sidebar.openTabFromTarget).toHaveBeenCalledOnce()
      h.sidebar.commandTarget.mockReturnValue(undefined)
      expect(h.registry.dispatch(gesture, context, consume).status).toBe('blocked')
    } finally { await h.fiber.dispose() }
    expect(h.registry.catalog.getSnapshot()).toEqual([])
  })

  it('publishes the macOS Web Browser default', async () => {
    const h = await boot('macos', 'web')
    try { expect(h.registry.catalog.getSnapshot()[0]?.binding).toEqual({ code: 'KeyT', modifiers: ['alt', 'meta'] }) }
    finally { await h.fiber.dispose() }
  })

  it('offers the Host ports Desktop forwards to this computer and opens one in a Browser tab', async () => {
    vi.stubGlobal('__OCEAN_TRANSPORT__', { forwardedPorts: [3000, 5173] })
    const h = await boot()
    try {
      const command = h.commands.find(entry => entry.name === 'ports')!
      expect(command.label?.()).toBe('ports.label')
      expect(command.available(null as never)).toBe(true)
      const ui = command.ui as {
        searchLabels(): { placeholder: string; empty: string; noResults: string }
        options(session: unknown): Promise<readonly { id: string; label: string; detail?: string }[]>
        onSelect(option: { id: string }, session: { sessionId: string }): void
      }
      expect(ui.searchLabels()).toEqual({ placeholder: 'ports.heading', empty: 'ports.empty', noResults: 'ports.empty' })
      expect(await ui.options({})).toEqual([
        { id: '3000', label: 'localhost:3000', detail: 'http://localhost:3000' },
        { id: '5173', label: 'localhost:5173', detail: 'http://localhost:5173' },
      ])
      ui.onSelect({ id: '5173' }, { sessionId: 'session' })
      expect(h.sidebar.openTabIn).toHaveBeenCalledExactlyOnceWith('session', 'browser', { params: { url: 'http://localhost:5173' } })
    } finally { await h.fiber.dispose() }
  })

  it('hides the forwarded-ports command when nothing is forwarded', async () => {
    vi.stubGlobal('__OCEAN_TRANSPORT__', { forwardedPorts: [] })
    const h = await boot()
    try {
      expect(h.commands.find(entry => entry.name === 'ports')!.available(null as never)).toBe(false)
    } finally { await h.fiber.dispose() }
  })

  it('hides the forwarded-ports command outside Desktop, where no transport exists', async () => {
    const h = await boot()
    try {
      expect(h.commands.find(entry => entry.name === 'ports')!.available(null as never)).toBe(false)
    } finally { await h.fiber.dispose() }
  })

  it('registers the desktop browser settings section with its label and workspace projects', async () => {
    const bridge: DesktopBrowserBridge = {
      acquire: vi.fn(async () => ({ lease: 'test-lease' as DesktopBrowserLeaseId, partition: 'test-partition' })),
      release: vi.fn(async () => {}), onOpenRequested: vi.fn(() => () => {}),
      runProfile: vi.fn<DesktopBrowserBridge['runProfile']>(),
      bindAgent: vi.fn(async () => {}), unbindAgent: vi.fn(async () => {}),
      onHandoff: vi.fn(() => () => {}), resumeAgent: vi.fn(async () => {}),
    }
    vi.stubGlobal('oceanDesktop', { protocolVersion: 1, browser: bridge })
    const h = await boot('macos', 'desktop', [{ path: '/repo' }, { path: '/work' }])
    const section = h.registered.find(entry => entry.name === 'settings.section') as
      (Recorded & { label: () => string }) | undefined
    expect(section).toBeDefined()
    expect(section!.label()).toBe('type.label')
    const injected = (section!.inject as () => { desktop: DesktopBrowserBridge; active: string; projects: string[] })()
    expect(injected.desktop).toBe(bridge)
    expect(injected.active).toBe('profile:default')
    expect(injected.projects).toEqual(['/repo', '/work'])
    await h.fiber.dispose()
  })

  it('removes every registration when the plugin is disposed', async () => {
    const { tabs, registered, dictionaries, fiber } = await boot()
    await fiber.dispose()
    expect(tabs.get(BROWSER_KIND)).toBeUndefined()
    expect(registered).toEqual([])
    expect(dictionaries.size).toBe(0)
  })
})
