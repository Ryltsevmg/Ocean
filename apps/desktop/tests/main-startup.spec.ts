import { encode } from 'uqr'
import { parsePluginOperationRecord } from '@ocean/ocean-plugin-manager/diagnostic'
import type { DesktopHostProcess } from '../src/host-process.ts'
import type { AccountView } from '@ocean/ocean-deepseek-account/types'
import { WINDOWS_TITLEBAR_HEIGHT } from '../src/windows-layout.ts'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi, type Mock } from 'vitest'
import type { IpcMainInvokeEvent } from 'electron'
import { join } from 'node:path'
import { connect as netConnect, createServer as createNetServer } from 'node:net'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import * as files from 'node:fs/promises'
import { tmpdir } from 'node:os'
import type { MenuItemConstructorOptions, MessageBoxOptions } from 'electron'
import { DESKTOP_IPC, type DesktopUpdateState } from '../src/ipc.ts'
import { MANDATORY_IPC } from '../src/mandatory-update-ipc.ts'
import { DesktopHostFatalError, DesktopHostUncleanExitError } from '../src/host-process.ts'
import { en, zh } from '../src/locale.ts'
import { DesktopUpdatePreparationError } from '../src/update-error.ts'
import { writeCrashReport } from '../src/crash-report.ts'
import { RemoteConnectionStore } from '../src/remote-connection-store.ts'
import { DesktopPendingPrompts } from '../src/pending-prompts.ts'
import { runOperationReportJob } from '../src/operation-report-job.ts'
import type { DiscoveryRun } from '../src/remote-discovery.ts'

type InvokeEvent = { sender?: unknown; senderFrame: { url: string } | null }
type InvokeHandler = (event: InvokeEvent, ...args: unknown[]) => unknown

const fileDrag = vi.hoisted(() => ({ dispose: vi.fn<() => Promise<void>>(), install: vi.fn() }))
vi.mock('../src/file-drag.ts', () => ({ installDesktopFileDrag: () => { fileDrag.install(); return fileDrag.dispose } }))

vi.mock('../src/web-document.ts', () => ({
  authenticateWebHost: async () => 'test-cookie', serveWebDocument: vi.fn(), forwardWebRequest: vi.fn(),
  removeLegacyHostCookies: harness.removeLegacyHostCookies,
}))
vi.mock('../src/operation-report-job.ts', () => ({ runOperationReportJob: vi.fn(async () => ({ appended: false, timedOut: false, cancelled: false })) }))
// Machine discovery runs `tailscale` through the provisioning hook and labels a password-paired
// device with the hostname; both are replaced so no test spawns a process or reads this machine's name.
const sshRunner = vi.hoisted(() => ({ run: vi.fn<DiscoveryRun>(async () => ({ status: null, stdout: '', stderr: '', error: new Error('spawn ssh ENOENT') })) }))
const provision = vi.hoisted(() => vi.fn<typeof import('../src/remote-ssh.ts').provisionRemoteHost>())
const browseLanHosts = vi.hoisted(() => vi.fn<() => Promise<string[]>>(async () => []))
vi.mock('@ocean/ocean-client-connection/device', async importOriginal => ({
  ...await importOriginal<typeof import('@ocean/ocean-client-connection/device')>(),
  browseLanHosts,
}))
vi.mock('../src/remote-ssh.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../src/remote-ssh.ts')>(),
  remoteSsh: { run: sshRunner.run },
  provisionRemoteHost: provision,
}))
vi.mock('node:os', async importOriginal => ({ ...await importOriginal<typeof import('node:os')>(), hostname: harness.hostname }))
// Report persistence has its own unit tests; here it resolves within microtasks so the fatal
// dialog never outlives the test that triggered it.
vi.mock('../src/crash-report.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../src/crash-report.ts')>(),
  writeCrashReport: vi.fn<(...args: unknown[]) => Promise<string | undefined>>(),
  pruneCrashReports: vi.fn(async () => {}),
}))

const harness = await vi.hoisted(async () => {
  const { EventEmitter } = await import('node:events')
  function deferred() {
    let resolve!: () => void
    let reject!: (error: Error) => void
    const promise = new Promise<void>((accept, decline) => { resolve = accept; reject = decline })
    return { promise, resolve, reject }
  }
  const windows: FakeWindow[] = []
  let windowFailure: Error | undefined
  const powerMonitor = new EventEmitter()
  const hosts: FakeHost[] = []
  const handlers = new Map<string, InvokeHandler>()
  let pluginsEnabled = false
  let prepareUpdate: (() => Promise<boolean>) | undefined
  let publishUpdate: ((state: DesktopUpdateState) => DesktopUpdateState) | undefined
  let preparing = deferred()
  let prepared = deferred()
  let hostStarted = deferred()
  let navigated = deferred()
  let dialogShown = deferred()
  let quitCompleted = deferred()
  let policyBlocked = deferred()
  let embeddedPolicy: unknown
  let closeWindowsOnQuit = false
  let updateState: DesktopUpdateState = { phase: 'idle' }
  let platformDisposeDeferred: ReturnType<typeof deferred> | undefined
  // The native Platform view owns persistent browser storage; Desktop startup tests replace it so
  // each quit can control when that cleanup settles.
  const platformDispose = vi.fn(() => platformDisposeDeferred?.promise ?? Promise.resolve())
  let platformCloseDeferred: ReturnType<typeof deferred> | undefined
  const platformCloseAndWait = vi.fn(() => platformCloseDeferred?.promise ?? Promise.resolve())
  const readLoginShell = async (base: NodeJS.ProcessEnv) => ({
    environment: { ...base, OCEAN_TEST_LOGIN_SHELL: 'login' }, failures: [{ shell: '/account/shell', reason: 'timeout' }],
  })
  const loginShell = vi.fn((base: NodeJS.ProcessEnv, _config: unknown, _options: { signal?: AbortSignal }) => readLoginShell(base))
  const updateCheck = vi.fn(async (_manual?: boolean): Promise<DesktopUpdateState> => updateState)
  const updateDownload = vi.fn(async (_version: string, _revision?: number): Promise<DesktopUpdateState> => updateState)
  const updateInstall = vi.fn(async (_version: string, _revision?: number): Promise<DesktopUpdateState> => updateState)
  const popup = vi.fn<(options: { window: FakeWindow; x?: number; y?: number; callback?: () => void }) => void>()
  const menuBuilder = vi.fn<(template: MenuItemConstructorOptions[]) => { popup: typeof popup }>(() => ({ popup }))
  const menu = Object.assign(menuBuilder, { buildFromTemplate: menuBuilder, setApplicationMenu: vi.fn() })
  class FakeWindow extends EventEmitter {
    destroyed = false
    readonly contentView = { addChildView: vi.fn(), removeChildView: vi.fn() }
    readonly urls: string[] = []
    readonly webContents = Object.assign(new EventEmitter(), {
      id: 42,
      setWindowOpenHandler: vi.fn(),
      insertCSS: vi.fn(async () => 'blur'),
      removeInsertedCSS: vi.fn(async () => {}),
      openDevTools: vi.fn(),
      getURL: () => this.urls.at(-1) ?? '',
      mainFrame: { url: '' },
      getZoomFactor: () => 1,
      isDestroyed: () => this.destroyed,
      setIgnoreMenuShortcuts: vi.fn(),
      focus: vi.fn(),
      sendInputEvent: vi.fn(),
      send: vi.fn((channel: string, state: { policy?: { blocking: boolean } }) => {
        if (channel === 'ocean-desktop:mandatory-state' && state.policy?.blocking) policyBlocked.resolve()
      }),
    })
    readonly shown = deferred()
    readonly show = vi.fn(() => { this.shown.resolve() })
    readonly hide = vi.fn()
    readonly focus = vi.fn()
    readonly moveTop = vi.fn()
    readonly setAlwaysOnTop = vi.fn()
    readonly restore = vi.fn()
    readonly setSize = vi.fn()
    readonly getBounds = vi.fn(() => ({ x: 0, y: 0, width: 800, height: 700 }))
    readonly setMinimumSize = vi.fn()
    readonly setTitleBarOverlay = vi.fn()
    readonly setVibrancy = vi.fn()
    readonly setBackgroundColor = vi.fn()
    constructor(readonly options: { show: boolean; modal?: boolean; webPreferences?: { session?: object } }) {
      super(); if (windowFailure !== undefined) throw windowFailure; windows.push(this)
    }
    isDestroyed() { return this.destroyed }
    fullscreen = false
    isFullScreen() { return this.fullscreen }
    readonly setFullScreen = vi.fn((flag: boolean) => { this.fullscreen = flag; this.emit(flag ? 'enter-full-screen' : 'leave-full-screen') })
    minimized = false
    isMinimized() { return this.minimized }
    visible = true
    isVisible() { return this.visible }
    isFocused() { return true }
    async loadURL(url: string) {
      this.urls.push(url)
      this.webContents.mainFrame.url = url
      if (url === 'dsh-app://app/') navigated.resolve()
    }
    static getAllWindows() { return windows.filter(window => !window.destroyed) }
    setMenu() {}
    getContentBounds() { return { x: 0, y: 0, width: 900, height: 650 } }
    setBounds() {}
    setTitle = vi.fn()
    destroy() { this.destroyed = true; this.emit('closed') }
    close() {
      const event = { preventDefault: vi.fn() }
      this.emit('close', event)
      if (event.preventDefault.mock.calls.length === 0) this.destroy()
    }
  }
  const views: FakeView[] = []
  class FakeView extends FakeWindow {
    setVisible(visible: boolean) { this.visible = visible }
    constructor(options?: { webPreferences?: { session?: object } }) {
      super({ show: false, ...options })
      windows.pop()
      this.webContents.id = 43 + views.length
      views.push(this)
      Object.assign(this.webContents, {
        loadURL: (url: string) => this.loadURL(url),
        close: () => { this.destroy(); this.webContents.emit('destroyed') },
      })
    }
  }
  class FakeHost {
    readonly updateTasks = vi.fn(async (_action: 'inspect' | 'lock' | 'unlock') => false)
    readonly inspectQuit = vi.fn(async () => ({ activeTasks: false, scheduledTasks: false }))
    url = 'http://127.0.0.1:3080/?token=test'
    fetch = vi.fn(async () => Response.json({ hasApiKey: true, writable: true, localePreference: null, themePreference: 'system' }))
    readonly ready = deferred()
    readonly exited = deferred()
    readonly stopping = deferred()
    readonly start = vi.fn(() => { hostStarted.resolve(); return this.ready.promise.then(() => ({ url: this.url, injections: [] })) })
    readonly stop = vi.fn(() => {
      this.stopping.resolve()
      this.ready.reject(new Error('child stopped'))
      return this.exited.promise
    })
    readonly messageListeners = new Set<(message: unknown) => boolean>()
    readonly onMessage = vi.fn((listener: (message: unknown) => boolean) => {
      this.messageListeners.add(listener)
      return () => { this.messageListeners.delete(listener) }
    })
    readonly send = vi.fn(async (_message: object) => {})
    /** Deliver one Host message through the registered private-channel listeners. */
    emit(message: unknown): boolean {
      for (const listener of this.messageListeners) if (listener(message)) return true
      return false
    }
    constructor(
      readonly node: string, readonly runtime: string, readonly profile: string,
      readonly inspectPort?: number, readonly environment?: NodeJS.ProcessEnv, readonly onFailure?: (error: Error) => void,
      readonly primaryRuntime?: string,
      readonly packageManager?: { pnpm: string; nodeBin: string },
      readonly onPlatformSession?: ConstructorParameters<typeof DesktopHostProcess>[8],
      readonly onPluginOperation?: ConstructorParameters<typeof DesktopHostProcess>[9],
    ) { hosts.push(this) }
  }
  const app = Object.assign(new EventEmitter(), {
    isPackaged: true,
    name: 'Desktop test',
    whenReady: () => Promise.resolve(),
    getLocale: (): string => 'en-US',
    getPreferredSystemLanguages: () => ['en-US'],
    getVersion: () => '1.0.0',
    getAppPath: (): string => 'desktop-test-app',
    setAppLogsPath: vi.fn(),
    getPath: vi.fn<(name: string) => string>(),
    setAboutPanelOptions: vi.fn<(options: Electron.AboutPanelOptionsOptions) => void>(),
    requestSingleInstanceLock: () => true,
    setDesktopName: vi.fn(),
    commandLine: { appendSwitch: vi.fn() },
    setAsDefaultProtocolClient: vi.fn(),
    exit: vi.fn(),
    relaunch: vi.fn(),
    focus: vi.fn(),
    quit: vi.fn(() => {
      const event = { preventDefault: vi.fn() }
      app.emit('before-quit', event)
      if (event.preventDefault.mock.calls.length === 0) {
        if (closeWindowsOnQuit) for (const window of [...windows]) if (!window.isDestroyed()) window.close()
        if (!closeWindowsOnQuit || windows.every(window => window.isDestroyed())) quitCompleted.resolve()
      }
    }),
  })
  let accountListener: ((state: AccountView) => void) | undefined
  let analyticsEnabled = true
  let analyticsEnabledListener: ((enabled: boolean) => void) | undefined
  const analytics = vi.fn(async (_event: unknown) => {})
  const nativeTheme = new class extends EventEmitter {
    themeSource = 'system'
    systemDark = false
    get shouldUseDarkColors() { return this.themeSource === 'system' ? this.systemDark : this.themeSource === 'dark' }
    set shouldUseDarkColors(value: boolean) { this.systemDark = value }
  }()
  const trays: FakeTray[] = []
  class FakeTray extends EventEmitter {
    readonly setToolTip = vi.fn()
    readonly setContextMenu = vi.fn()
    readonly destroy = vi.fn()
    constructor(readonly image: unknown) { super(); trays.push(this) }
  }
  const backgroundNotice = { close: vi.fn((hide: () => void) => { hide() }), dispose: vi.fn(), markerPath: undefined as string | undefined }
  const shellDialog = { isOpen: false, focus: vi.fn() }
  return {
    failWindow(error: Error) { windowFailure = error },
    windows, views, hosts, handlers, app, FakeWindow, FakeView, FakeHost, powerMonitor, nativeTheme, analytics,
    trays, FakeTray, backgroundNotice, shellDialog,
    hostname: vi.fn((): string => 'desktop-test'),
    // Storage reports encryption as unavailable until a test turns it on to seed a saved machine.
    safeStorage: {
      isEncryptionAvailable: (): boolean => false,
      getSelectedStorageBackend: (): string => 'basic_text',
      encryptString: (plaintext: string): Buffer => Buffer.from(plaintext, 'utf8'),
      decryptString: (ciphertext: Buffer): string => ciphertext.toString('utf8'),
    },
    menu, popup, socketHeaders: vi.fn(), connectWelcome: vi.fn(), removeLegacyHostCookies: vi.fn(async () => {}), hostCookies: {},
    loginShell, readLoginShell, updateCheck, updateDownload, updateInstall,
    platformDispose,
    platformCloseAndWait,

    get analyticsEnabled() { return analyticsEnabled },
    set analyticsEnabled(value: boolean) { analyticsEnabled = value; analyticsEnabledListener?.(value) },
    watchAccount: (
      listener: (state: AccountView) => void, _failed: () => void, _expired: () => void,
      onAnalyticsEnabledChanged?: (enabled: boolean) => void,
    ) => {
      analyticsEnabledListener = onAnalyticsEnabledChanged
      accountListener = listener
      return () => { accountListener = undefined; analyticsEnabledListener = undefined }
    },
    publishAccount(state: AccountView) { accountListener?.(state) },
    ipcOn: vi.fn<(channel: string, listener: (event: { sender: unknown; senderFrame: unknown }, ...args: unknown[]) => void) => void>(),
    get updateState() { return updateState },
    set updateState(value: DesktopUpdateState) { updateState = value },
    get prepareUpdate() { return prepareUpdate! },
    set prepareUpdate(value: () => Promise<boolean>) { prepareUpdate = value },
    get publishUpdate() { return publishUpdate! },
    set publishUpdate(value: (state: DesktopUpdateState) => DesktopUpdateState) { publishUpdate = value },
    dialog: { showOpenDialog: vi.fn(), showErrorBox: vi.fn(), showMessageBox: vi.fn() },
    openExternal: vi.fn(async () => {}),
    showItemInFolder: vi.fn(),
    protocolHandle: vi.fn<(scheme: string, handler: (request: Request) => Response | Promise<Response>) => void>(),
    applyRelease: vi.fn(() => { preparing.resolve(); return prepared.promise }),
    disableAllPlugins: vi.fn(async () => {
      pluginsEnabled = false
      return 'desktop-test-profile/cordis.patch.yml.bak-1789555200000'
    }),
    get preparing() { return preparing }, get prepared() { return prepared },
    get hostStarted() { return hostStarted }, get navigated() { return navigated },
    get dialogShown() { return dialogShown }, get quitCompleted() { return quitCompleted },
    get policyBlocked() { return policyBlocked },
    get embeddedPolicy() { return embeddedPolicy },
    set embeddedPolicy(value: unknown) { embeddedPolicy = value },
    nextNavigation() { navigated = deferred(); return navigated.promise },
    nextHostStart() { hostStarted = deferred(); return hostStarted.promise },
    deferPlatformDispose() { platformDisposeDeferred = deferred(); return platformDisposeDeferred },
    deferPlatformClose() { platformCloseDeferred = deferred(); return platformCloseDeferred },
    get pluginsEnabled() { return pluginsEnabled },
    set pluginsEnabled(value: boolean) { pluginsEnabled = value },
    set closeWindowsOnQuit(value: boolean) { closeWindowsOnQuit = value },
    reset() {
      accountListener = undefined
      windows.length = 0
      views.length = 0; hosts.length = 0; handlers.clear(); app.removeAllListeners()
      trays.length = 0
      backgroundNotice.markerPath = undefined
      shellDialog.isOpen = false
      powerMonitor.removeAllListeners()
      app.isPackaged = true
      windowFailure = undefined
      pluginsEnabled = false
      closeWindowsOnQuit = false
      prepareUpdate = undefined
      publishUpdate = undefined
      updateState = { phase: 'idle' }
      updateCheck.mockReset().mockImplementation(async () => updateState)
      loginShell.mockReset().mockImplementation(base => readLoginShell(base))
      updateDownload.mockReset().mockImplementation(async () => updateState)
      updateInstall.mockReset().mockImplementation(async () => updateState)
      nativeTheme.removeAllListeners()
      nativeTheme.themeSource = 'system'; nativeTheme.shouldUseDarkColors = false
      preparing = deferred(); prepared = deferred(); hostStarted = deferred()
      navigated = deferred(); dialogShown = deferred(); quitCompleted = deferred()
      policyBlocked = deferred()
      embeddedPolicy = undefined
      fileDrag.install.mockReset()
      fileDrag.dispose.mockReset().mockResolvedValue(undefined)
      platformDisposeDeferred = undefined
      platformCloseDeferred = undefined
    },
  }
})

const testAuth = vi.hoisted(() => ({ login: vi.fn<() => Promise<'returned' | 'cancelled' | 'failed'>>(),
  focus: vi.fn(), dispose: vi.fn(async () => {}) }))
vi.mock('../src/policy-test-auth.ts', () => ({ DesktopPolicyTestAuth: class {
  readonly login = testAuth.login
  readonly focus = testAuth.focus
  readonly dispose = testAuth.dispose
  readonly request: typeof fetch = (input, init) => fetch(input, init)
} }))

const { remoteCarrier, makeRemoteCarrier, fromPartition } = vi.hoisted(() => {
  const makeRemoteCarrier = () => ({
    protocol: { handle: vi.fn<(scheme: string, serve: (request: Request) => Response | Promise<Response>) => void>(), unhandle: vi.fn() },
    webRequest: { onBeforeSendHeaders: vi.fn(), onHeadersReceived: vi.fn() },
    setPermissionCheckHandler: vi.fn(), setPermissionRequestHandler: vi.fn(),
    closeAllConnections: vi.fn(async () => {}), clearStorageData: vi.fn(async () => {}),
  })
  const remoteCarrier = makeRemoteCarrier()
  return { remoteCarrier, makeRemoteCarrier, fromPartition: vi.fn(() => remoteCarrier) }
})
vi.mock('electron', () => ({
  app: harness.app,
  BrowserWindow: harness.FakeWindow,
  WebContentsView: harness.FakeView,
  dialog: harness.dialog,
  shell: { openExternal: harness.openExternal, showItemInFolder: harness.showItemInFolder },
  nativeTheme: harness.nativeTheme,
  safeStorage: harness.safeStorage,
  ipcMain: {
    on: harness.ipcOn,
    handle: (channel: string, handler: InvokeHandler) => {
      if (harness.handlers.has(channel)) throw new Error(`duplicate IPC handler ${channel}`)
      harness.handlers.set(channel, handler)
    },
    removeHandler: (channel: string) => { harness.handlers.delete(channel) },
  },
  Menu: { setApplicationMenu: harness.menu.setApplicationMenu, buildFromTemplate: harness.menu },
  session: { fromPartition, defaultSession: {
    on: vi.fn(), cookies: harness.hostCookies,
    setPermissionCheckHandler: vi.fn(), setPermissionRequestHandler: vi.fn(), webRequest: { onBeforeSendHeaders: harness.socketHeaders },
  } },
  protocol: { registerSchemesAsPrivileged: vi.fn(), handle: harness.protocolHandle },
  powerMonitor: harness.powerMonitor,
  Tray: harness.FakeTray,
  nativeImage: { createFromPath: (path: string) => ({ path }) },
}))
vi.mock('../src/background-notice.ts', () => ({ DesktopBackgroundNotice: class {
  constructor(options: { markerPath: string }) { harness.backgroundNotice.markerPath = options.markerPath }
  readonly close = harness.backgroundNotice.close
  readonly dispose = harness.backgroundNotice.dispose
} }))
vi.mock('node:fs/promises', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:fs/promises')>()
  return { ...original, readFile: vi.fn((path: Parameters<typeof original.readFile>[0], encoding?: 'utf8') => {
    if (path === join('desktop-test-app', 'package.json')) {
      return Promise.resolve(JSON.stringify({ oceanDesktopAppId: 'com.deepseek.ocean', oceanMandatoryUpdatePolicy: harness.embeddedPolicy }))
    }
    return encoding === undefined ? original.readFile(path) : original.readFile(path, encoding)
  }) }
})
vi.mock('../src/login-shell-environment.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../src/login-shell-environment.ts')>(),
  readDesktopLoginShellEnvironment: harness.loginShell,
}))
vi.mock('../src/runtime-tree.ts', () => ({ readDesktopRuntime: () => ({ release: { version: '1.0.0' } }) }))
vi.mock('../src/paths.ts', () => ({ resolveDesktopPaths: () => ({ profile: 'desktop-test-profile' }) }))
vi.mock('../src/project-manager.ts', () => ({
  DesktopProjectManager: class {
    readonly applyRelease = harness.applyRelease
    disableAllPlugins = harness.disableAllPlugins

  },
}))
vi.mock('../src/host-process.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../src/host-process.ts')>(), DesktopHostProcess: harness.FakeHost,
}))
vi.mock('../src/update-dialog.ts', () => ({ DesktopUpdateDialog: class {
  get isOpen() { return harness.shellDialog.isOpen }
  input() { return { revision: 0, blocked: false } }
  show(owner: { options: { modal?: boolean } }, options: unknown) {
    return (owner.options.modal ? harness.dialog.showMessageBox(owner, options)
      : harness.dialog.showMessageBox(options)) as Promise<Electron.MessageBoxReturnValue>
  }
  cancel() {}
  readonly focus = harness.shellDialog.focus
  dispose() {}
} }))
vi.mock('../src/update-coordinator.ts', () => ({ DesktopUpdateCoordinator: class {
  selectedChannel: 'nightly' | 'stable' = 'nightly'
  revision = 0
  configurationFailure: 'startup' | 'cleanup' | undefined
  constructor(publish: (state: DesktopUpdateState) => DesktopUpdateState, beforeRestart: () => Promise<boolean>,
    _updater: unknown, _enabled: unknown, _version: unknown, _downloadResult: unknown, channel: 'nightly' | 'stable') {
    this.selectedChannel = channel
    harness.prepareUpdate = beforeRestart
    harness.publishUpdate = publish
  }
  async switchChannel(channel: 'nightly' | 'stable', persist: () => Promise<void>) {
    await persist()
    this.selectedChannel = channel
    this.configurationFailure = undefined
    this.revision++
    harness.updateState = { phase: 'idle' }
    return 'applied' as const
  }
  suspendConfiguration(detail: string, reason: 'startup' | 'cleanup' = 'startup') {
    this.configurationFailure = reason
    harness.updateState = { phase: 'error', failedOperation: 'configuration', message: detail }
    harness.publishUpdate(harness.updateState)
  }
  get state() { return harness.updateState }
  readonly check = harness.updateCheck
  readonly download = harness.updateDownload
  readonly install = harness.updateInstall
  readonly dispose = vi.fn()
} }))
vi.mock('../src/platform-view.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../src/platform-view.ts')>(),
  DesktopPlatformView: class {
    notifyLocaleChanged() {}
    setSession() {}
    setBounds() {}
    close() {}
    closeAndWait(): Promise<void> { return harness.platformCloseAndWait() }
    dispose(): Promise<void> { return harness.platformDispose() }
  },
}))
vi.mock('../src/welcome-backend.ts', () => ({
  connectDesktopWelcome: (...args: unknown[]) => {
    harness.connectWelcome(...args)
    return {
      analyticsEnabled: async () => harness.analyticsEnabled,
      report: harness.analytics,
      readAppearance: async (): Promise<unknown> => (await harness.hosts.at(-1)!.fetch()).json() as Promise<unknown>,
      read: async (): Promise<unknown> => (await harness.hosts.at(-1)!.fetch()).json() as Promise<unknown>,
      save: async () => ({ ok: true }),
      account: { watch: harness.watchAccount, state: async () => ({ status: 'signed-out', attempt: null }) },
    }
  },
}))

function configureTestAuthPopup(allow: boolean): void {
  const directory = join(harness.app.getPath('userData'), 'desktop')
  mkdirSync(directory, { recursive: true })
  writeFileSync(join(directory, 'settings.json'), JSON.stringify({ updates: { allowTestAuthPopupWindow: allow } }))
}

function invoke(channel: string, origin = channel === DESKTOP_IPC.boot ? 'app' : 'shell', ...args: unknown[]): unknown {
  const handler = harness.handlers.get(channel)
  if (handler === undefined) throw new Error(`missing handler ${channel}`)
  if (origin === 'app') {
    const sender = harness.windows[0]!.webContents
    return handler({ sender, senderFrame: sender.mainFrame }, ...args)
  }
  return handler({ senderFrame: { url: `dsh-app://${origin}/index.html` } }, ...args)
}

function applicationMenuItems(activeView?: (typeof harness.views)[number]): MenuItemConstructorOptions[] {
  const native = harness.menu.mock.calls.findLast(([items]) => Array.isArray(items[0]?.submenu))?.[0][0]?.submenu
  if (Array.isArray(native)) return native
  const sender = (activeView ?? harness.windows.findLast(window => !window.isDestroyed() && window.urls.includes('dsh-app://app/'))!).webContents
  void harness.handlers.get(DESKTOP_IPC.windowsMenu)!({ sender, senderFrame: sender.mainFrame }, 'application', 0, 0)
  return harness.menu.mock.lastCall![0]
}

beforeEach(() => {
  vi.resetModules()
  vi.clearAllMocks()
  harness.dialog.showMessageBox.mockReset()
  harness.dialog.showMessageBox.mockResolvedValue({ response: 1 })
  testAuth.login.mockReset()
  testAuth.login.mockResolvedValue('cancelled')
  vi.useFakeTimers()
  harness.reset()
  const userData = mkdtempSync(join(tmpdir(), 'ocean-main-user-data-'))
  onTestFinished(() => { rmSync(userData, { recursive: true, force: true }) })
  harness.app.getPath.mockImplementation(name => name === 'userData' ? userData : join(userData, `desktop-test-${name}`))
  vi.mocked(writeCrashReport).mockResolvedValue(join(harness.app.getPath('logs'), 'crash-test.log'))
  harness.dialog.showMessageBox.mockImplementation((options: { title?: string }) => {
    if (options.title !== en.startupFailed && options.title !== zh.startupFailed) return Promise.resolve({ response: 1 })
    harness.dialogShown.resolve()
    return new Promise(() => {})
  })
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'info').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.stubEnv('OCEAN_DESKTOP_PNPM_ENTRY', 'test-pnpm')
  vi.stubEnv('OCEAN_DESKTOP_OCEAN_DIR', 'test-runtime')
  vi.stubEnv('OCEAN_DESKTOP_PRIMARY_RUNTIME_DIR', 'test-primary-runtime')
  vi.stubGlobal('process', { ...process, platform: 'win32', arch: 'x64', resourcesPath: 'desktop-test-resources' })
  vi.stubEnv('OCEAN_DESKTOP_HOST_INSPECT_PORT', undefined)
  vi.stubEnv('OCEAN_DESKTOP_DEV_PROJECT_DIR', undefined)
  vi.stubEnv('OCEAN_DESKTOP_MANDATORY_UPDATE_CONFIG', undefined)
  vi.stubEnv('OCEAN_DESKTOP_UPDATE_JOURNAL_DIR', undefined)
  vi.stubEnv('OCEAN_CLIENT_VERSION', '1.2.3')
  vi.stubEnv('OCEAN_CLIENT_COMMIT_HASH', undefined)
  harness.analyticsEnabled = true
})

afterEach(async () => {
  harness.prepared.resolve()
  for (const host of harness.hosts) { host.ready.resolve(); host.exited.resolve() }
  harness.app.quit()
  // The quit decides asynchronously; a Host that starts meanwhile must still be released.
  await vi.advanceTimersByTimeAsync(0)
  for (const host of harness.hosts) { host.ready.resolve(); host.exited.resolve() }
  await harness.quitCompleted.promise
  vi.restoreAllMocks()
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('desktop main startup', () => {
  it.each([true, false])('uses bundled Node and physical runtime on Linux (packaged=%s)', async (packaged) => {
    vi.stubGlobal('process', { ...process, platform: 'linux', arch: 'arm64', resourcesPath: 'desktop-test-resources' })
    harness.app.isPackaged = packaged
    await readyForUpdate()
    const primary = packaged ? join('desktop-test-resources', 'runtime', 'primary-runtime') : 'test-primary-runtime'
    expect(harness.hosts[0]!.node).toBe(join(primary, 'dependencies', 'node', 'bin', 'node'))
    if (packaged) expect(harness.hosts[0]!.runtime).toBe(join('desktop-test-resources', 'ocean'))
    expect(harness.windows[0]!.options).toMatchObject({ webPreferences: { sandbox: true, contextIsolation: true } })
  })

  it.each(['darwin', 'win32'])('runs the unpackaged Host under the bundled Node on %s', async (platform) => {
    vi.stubGlobal('process', { ...process, platform, arch: 'arm64', resourcesPath: 'desktop-test-resources' })
    harness.app.isPackaged = false
    await readyForUpdate()
    expect(harness.hosts[0]!.node).toBe(join('test-primary-runtime', 'dependencies', 'node', 'bin', 'node'))
  })

  it.each([true, false])('selects the package manager before Host startup (packaged=%s)', async (packaged) => {
    harness.app.isPackaged = packaged
    await readyForUpdate()
    const host = harness.hosts[0]!
    // The unpackaged Host runs under the bundled plain Node on every platform: an unpackaged
    // Electron can be ahead of the internal-module addon's supported runtime matrix.
    expect(host.node).toBe(packaged ? process.execPath : join('test-primary-runtime', 'dependencies', 'node', 'bin', 'node'))
    expect(host.primaryRuntime).toBe(packaged
      ? join('desktop-test-resources', 'runtime', 'primary-runtime') : 'test-primary-runtime')
    expect(host.packageManager).toMatchObject({
      pnpm: packaged
        ? join('desktop-test-resources', 'runtime', 'primary-runtime', 'dependencies', 'pnpm', 'bin', 'pnpm.mjs')
        : 'test-pnpm',
      nodeBin: packaged ? join('desktop-test-resources', 'runtime', 'bin') : join('desktop-test-app', 'scripts', 'node-bin'),
    })
  })

  it('replaces a browser-sharing watcher on reload and ignores its late unsubscribe', async () => {
    await readyForUpdate()
    const { DesktopBrowserGuests } = await import('../src/browser-guests.ts')
    const stopFirst = vi.fn()
    const stopSecond = vi.fn()
    const observe = vi.spyOn(DesktopBrowserGuests.prototype, 'observeSharing')
      .mockImplementationOnce((listener) => { listener(['session']); return stopFirst })
      .mockReturnValueOnce(stopSecond)
    try {
      const host = harness.hosts[0]!
      const watch = (watcher: string, enabled: boolean) => host.emit({ type: 'browser-agent-watch-sharing', watcher, enabled })
      expect(watch('one', true)).toBe(true)
      expect(host.send).toHaveBeenCalledWith({ type: 'browser-agent-sharing', sessions: ['session'] })
      watch('two', true)
      expect(stopFirst).toHaveBeenCalledOnce()
      watch('one', false)
      expect(stopSecond).not.toHaveBeenCalled()
      watch('two', false)
      expect(stopSecond).toHaveBeenCalledOnce()
    } finally { observe.mockRestore() }
  })

  it('answers Agent browser commands over the private Host channel', async () => {
    await readyForUpdate()
    const host = harness.hosts[0]!
    expect(host.emit({ type: 'browser-agent-command', requestId: 7, sessionId: 'session-x', method: 'snapshot', args: {} })).toBe(true)
    await vi.waitFor(() => { expect(host.send).toHaveBeenCalled() })
    expect(host.send.mock.calls[0]![0]).toMatchObject({
      type: 'browser-agent-result', requestId: 7, ok: false, error: { code: 'BROWSER_NOT_SHARED' },
    })
    host.send.mockClear()
    expect(host.emit({ type: 'browser-agent-command', requestId: 8, sessionId: 'session-x', method: 'tabs', args: {} })).toBe(true)
    await vi.waitFor(() => { expect(host.send).toHaveBeenCalled() })
    expect(host.send.mock.calls[0]![0]).toMatchObject({
      type: 'browser-agent-result', requestId: 8, ok: false, error: { code: 'BROWSER_NOT_SHARED' },
    })
    expect(harness.handlers.has(DESKTOP_IPC.browserAgentResume)).toBe(true)
    expect(host.emit({ type: 'ready', url: 'http://127.0.0.1:1/' })).toBe(false)
  })

  it('persists a channel through product IPC and ignores external edits during the process', async () => {
    configureTestAuthPopup(true)
    await readyForUpdate()
    expect(await invoke(DESKTOP_IPC.updatesChannelGet, 'app')).toMatchObject({ channel: 'nightly', changing: false })
    expect(await invoke(DESKTOP_IPC.updatesChannelSet, 'app', 'stable')).toEqual({ kind: 'applied', state: { channel: 'stable', packagedChannel: 'nightly', changing: false } })
    const path = join(harness.app.getPath('userData'), 'desktop', 'settings.json')
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({ updates: { allowTestAuthPopupWindow: true, channel: 'stable' } })
    writeFileSync(path, JSON.stringify({ updates: { channel: 'nightly' } }))
    expect(await invoke(DESKTOP_IPC.updatesChannelGet, 'app')).toMatchObject({ channel: 'stable' })
    expect(harness.windows[0]!.webContents.send).toHaveBeenCalledWith(DESKTOP_IPC.updatesChannelChanged,
      { channel: 'stable', packagedChannel: 'nightly', changing: false })
    await expect(invoke(DESKTOP_IPC.updatesChannelSet, 'app', 'alpha')).rejects.toThrow('unsupported channel')
    expect(await invoke(DESKTOP_IPC.updatesChannelGet, 'app')).toMatchObject({ channel: 'stable' })
  })

  it('reports a corrupt document without replacing it or pretending a UI save succeeded', async () => {
    await readyForUpdate()
    const path = join(harness.app.getPath('userData'), 'desktop', 'settings.json')
    writeFileSync(path, '{broken')
    expect(await invoke(DESKTOP_IPC.updatesChannelSet, 'app', 'stable')).toMatchObject({ kind: 'failed', reason: 'format', state: { channel: 'nightly', changing: false } })
    expect(readFileSync(path, 'utf8')).toBe('{broken')
    expect(await invoke(DESKTOP_IPC.updatesStatus, 'app')).not.toHaveProperty('configurationError')
  })

  it('applies a committed selection even when storage lock release fails', async () => {
    await readyForUpdate()
    const { DesktopSettingsFile, DesktopSettingsFileError } = await import('../src/settings-file.ts')
    const save = vi.spyOn(DesktopSettingsFile.prototype, 'saveUpdates').mockRejectedValueOnce(
      new DesktopSettingsFileError({ kind: 'write', operation: 'save', effect: 'written' }, '/settings.json'))
    try {
      expect(await invoke(DESKTOP_IPC.updatesChannelSet, 'app', 'stable')).toMatchObject({
        kind: 'applied', state: { channel: 'stable', changing: false },
      })
      expect(save).toHaveBeenCalledTimes(1)
    } finally { save.mockRestore() }
  })

  it('suspends updates after an uncertain save and leaves recovery explicit', async () => {
    await readyForUpdate()
    harness.updateState = { phase: 'ready', version: '1.0.1' }
    const { DesktopUpdateSettings } = await import('../src/update-settings.ts')
    const { DesktopSettingsFileError } = await import('../src/settings-file.ts')
    const save = vi.spyOn(DesktopUpdateSettings.prototype, 'save').mockRejectedValueOnce(
      new DesktopSettingsFileError({ kind: 'write', operation: 'save', effect: 'unknown' }, '/settings.json'))
    try {
      expect(await invoke(DESKTOP_IPC.updatesChannelSet, 'app', 'stable')).toMatchObject({
        kind: 'failed', reason: 'uncertain', state: { channel: 'nightly', changing: false, error: 'read' },
      })
      expect(harness.updateState).toMatchObject({ phase: 'error', failedOperation: 'configuration' })
      expect(harness.updateInstall).not.toHaveBeenCalled()
      expect(save).toHaveBeenCalledTimes(1)
      const path = join(harness.app.getPath('userData'), 'desktop', 'settings.json')
      const disk = JSON.stringify({ updates: { channel: 'stable' }, keep: true })
      writeFileSync(path, disk)
      harness.dialog.showMessageBox.mockImplementationOnce(async (options: import('../src/update-dialog.ts').UpdateDialogOptions) => {
        expect(await options.action!.run()).toBe(true)
        return { response: 0 }
      })
      await invoke(DESKTOP_IPC.updatesOpen, 'app')
      const recovered = await invoke(DESKTOP_IPC.updatesChannelGet, 'app')
      expect(recovered).toMatchObject({ channel: 'stable', changing: false })
      expect(recovered).not.toHaveProperty('error')
      expect(readFileSync(path, 'utf8')).toBe(disk)
      expect(save).toHaveBeenCalledTimes(1)
    } finally { save.mockRestore() }
  })

  it('keeps the previous ready update installable after a channel save fails', async () => {
    await readyForUpdate()
    harness.updateState = { phase: 'ready', version: '1.0.1' }
    writeFileSync(join(harness.app.getPath('userData'), 'desktop', 'settings.json'), '{broken')
    await invoke(DESKTOP_IPC.updatesChannelSet, 'app', 'stable')
    await invoke(DESKTOP_IPC.updatesOpen, 'app')
    expect(harness.updateInstall).toHaveBeenCalledWith('1.0.1', 0)
  })

  it('keeps startup channel errors visible and recovers after a valid UI selection', async () => {
    configureTestAuthPopup(false)
    const path = join(harness.app.getPath('userData'), 'desktop', 'settings.json')
    writeFileSync(path, JSON.stringify({ updates: { channel: 'unknown' } }))
    await readyForUpdate()
    expect(await invoke(DESKTOP_IPC.updatesChannelGet, 'app')).toMatchObject({ channel: null, error: 'channel' })
    expect(harness.hosts).toHaveLength(1)
    expect(await invoke(DESKTOP_IPC.updatesChannelSet, 'app', 'stable')).toEqual({ kind: 'applied', state: { channel: 'stable', packagedChannel: 'nightly', changing: false } })
  })

  it('keeps committed settings after apply failure and recovers through explicit reload', async () => {
    await readyForUpdate()
    const { DesktopUpdateCoordinator } = await import('../src/update-coordinator.ts')
    vi.spyOn(DesktopUpdateCoordinator.prototype, 'switchChannel').mockImplementationOnce(async function (this: InstanceType<typeof DesktopUpdateCoordinator>, _channel, persist) {
      await persist()
      this.suspendConfiguration('cache retirement failed', 'cleanup')
      throw new Error('cache retirement failed')
    })
    expect(await invoke(DESKTOP_IPC.updatesChannelSet, 'app', 'stable')).toMatchObject({
      kind: 'failed', reason: 'apply', state: { channel: 'nightly', error: 'cleanup' },
    })
    expect(await invoke(DESKTOP_IPC.updatesStatus, 'app')).toMatchObject({ configurationError: 'cleanup' })
    await invoke(DESKTOP_IPC.updatesOpen, 'app')
    const options = harness.dialog.showMessageBox.mock.lastCall![0] as import('../src/update-dialog.ts').UpdateDialogOptions
    expect(options.message).toBe(en.updateConfigurationCleanup)
    const path = join(harness.app.getPath('userData'), 'desktop', 'settings.json')
    expect(options.detail).toBe(path)
    const saved = readFileSync(path, 'utf8')
    expect(JSON.parse(saved)).toMatchObject({ updates: { channel: 'stable' } })
    expect(await options.action!.run()).toBe(true)
    expect(await invoke(DESKTOP_IPC.updatesChannelGet, 'app')).toMatchObject({ channel: 'stable', changing: false })
    expect(await invoke(DESKTOP_IPC.updatesChannelGet, 'app')).not.toHaveProperty('error')
    expect(readFileSync(path, 'utf8')).toBe(saved)
  })

  it('recovers invalid settings from the mandatory block without bypassing that block', async () => {
    configureTestAuthPopup(false)
    const path = join(harness.app.getPath('userData'), 'desktop', 'settings.json')
    writeFileSync(path, '{broken')
    harness.embeddedPolicy = { origin: 'https://policy.example.com', allowedPageOrigins: ['https://downloads.example.com'] }
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockImplementation(async () => Response.json({ code: 40005,
      data: { show_content: { title: 'Update', detail: 'Required' }, desktop_app_link: 'https://downloads.example.com/' } })))
    await readyForUpdate()
    await harness.policyBlocked.promise
    const modal = harness.windows[0]!
    const owned = { sender: modal.webContents, senderFrame: modal.webContents.mainFrame }
    harness.dialog.showMessageBox.mockImplementationOnce(async (options: import('../src/update-dialog.ts').UpdateDialogOptions) => {
      options.keepOpenAction!.run()
      return { response: 2 }
    })
    await harness.handlers.get(MANDATORY_IPC.action)!(owned, 'refresh')
    expect(harness.showItemInFolder).toHaveBeenCalledWith(path)
    expect(harness.updateDownload).not.toHaveBeenCalled()
    harness.dialog.showMessageBox.mockImplementationOnce(async (options: import('../src/update-dialog.ts').UpdateDialogOptions) => {
      expect(options.detail).toBe(path)
      expect(await options.action!.run()).toBe(false)
      writeFileSync(path, JSON.stringify({ updates: { channel: 'stable' } }))
      expect(await options.action!.run()).toBe(true)
      return { response: 0 }
    })
    await harness.handlers.get(MANDATORY_IPC.action)!(owned, 'refresh')
    expect(await invoke(DESKTOP_IPC.updatesChannelGet, 'app')).toMatchObject({ channel: 'stable' })
    expect(harness.handlers.get(MANDATORY_IPC.status)!(owned)).toMatchObject({ policy: { blocking: true } })
    expect(harness.updateDownload).not.toHaveBeenCalled()
  })

  it('checks mandatory policy immediately after a successful channel switch', async () => {
    harness.embeddedPolicy = { origin: 'https://policy.example.com', allowedPageOrigins: ['https://downloads.example.com'] }
    const checked = Promise.withResolvers<undefined>()
    const request = vi.fn<typeof fetch>().mockImplementation(async (url, options) => {
      if (url instanceof URL && url.searchParams.get('scenario') === 'channel-change') {
        expect(new Headers(options?.headers).get('x-client-update-channel')).toBe('stable')
        checked.resolve(undefined)
      }
      return Response.json({ code: 0, data: { biz_code: 0 } })
    })
    vi.stubGlobal('fetch', request)
    await readyForUpdate()
    expect(await invoke(DESKTOP_IPC.updatesChannelSet, 'app', 'stable')).toMatchObject({ kind: 'applied' })
    await checked.promise
  })

  it('offers the actual settings file for malformed JSON without suggesting channel reselection', async () => {
    configureTestAuthPopup(false)
    const path = join(harness.app.getPath('userData'), 'desktop', 'settings.json')
    writeFileSync(path, '{broken')
    await readyForUpdate()
    harness.dialog.showMessageBox.mockImplementationOnce(async (options: import('../src/update-dialog.ts').UpdateDialogOptions) => {
      options.keepOpenAction!.run()
      return { response: 2 }
    })
    await invoke(DESKTOP_IPC.updatesOpen, 'app')
    expect(harness.dialog.showMessageBox.mock.lastCall![0]).toMatchObject({
      message: en.updateConfigurationFormat, detail: path,
      buttons: [en.updateReloadSettings, en.updateShowSettingsFile, en.updateClose], cancelId: 2,
    })
    expect(en.updateConfigurationFormat).not.toContain('select')
    expect(harness.showItemInFolder).toHaveBeenCalledWith(path)
    expect(readFileSync(path, 'utf8')).toBe('{broken')
  })

  it('rereads a repaired file without writing it or restarting the shell', async () => {
    configureTestAuthPopup(false)
    const path = join(harness.app.getPath('userData'), 'desktop', 'settings.json')
    writeFileSync(path, '{broken')
    await readyForUpdate()
    harness.dialog.showMessageBox.mockImplementationOnce(async (options: import('../src/update-dialog.ts').UpdateDialogOptions) => {
      expect(await options.action!.run()).toBe(false)
      expect(await invoke(DESKTOP_IPC.updatesChannelGet, 'app')).toMatchObject({ error: 'format', changing: false })
      const repaired = JSON.stringify({ updates: { channel: 'stable' }, retained: 'keep' })
      writeFileSync(path, repaired)
      expect(await options.action!.run()).toBe(true)
      expect(readFileSync(path, 'utf8')).toBe(repaired)
      return { response: 0 }
    })
    await invoke(DESKTOP_IPC.updatesOpen, 'app')
    const state = await invoke(DESKTOP_IPC.updatesChannelGet, 'app')
    expect(state).toMatchObject({ channel: 'stable', changing: false })
    expect(state).not.toHaveProperty('error')
  })

  it('shows the invalid startup field and file path until a valid channel is applied', async () => {
    configureTestAuthPopup(false)
    const path = join(harness.app.getPath('userData'), 'desktop', 'settings.json')
    writeFileSync(path, JSON.stringify({ updates: { channel: 'unknown' } }))
    await readyForUpdate()
    await invoke(DESKTOP_IPC.updatesOpen, 'app')
    expect(harness.dialog.showMessageBox.mock.lastCall![0]).toMatchObject({
      message: en.updateConfigurationChannel, detail: path,
    })
    writeFileSync(path, '{broken')
    expect(await invoke(DESKTOP_IPC.updatesChannelSet, 'app', 'stable')).toMatchObject({
      kind: 'failed', reason: 'format', state: { channel: null, error: 'channel' },
    })
    expect(await invoke(DESKTOP_IPC.updatesStatus, 'app')).toMatchObject({ configurationError: 'channel' })
  })

  it('starts the Host without resolving Kit or writing a diagnostic file', async () => {
    const root = mkdtempSync(join(tmpdir(), 'ocean-main-office-'))
    onTestFinished(() => { rmSync(root, { recursive: true, force: true }) })
    writeFileSync(join(root, 'app.asar'), 'archive fixture')
    harness.app.isPackaged = false
    vi.stubEnv('OCEAN_DESKTOP_OCEAN_DIR', join(root, 'app.asar', 'ocean'))
    const host = await readyForUpdate()
    await vi.waitFor(() => { expect(harness.analytics.mock.calls.some(([event]) => (event as { eventName: string }).eventName === 'desktop_app_launch')).toBe(true) })
    expect(host.primaryRuntime).toBe('test-primary-runtime')
    expect(existsSync(harness.app.getPath('logs'))).toBe(false)
    expect(writeCrashReport).not.toHaveBeenCalled()
    expect(harness.dialog.showMessageBox).not.toHaveBeenCalledWith(expect.objectContaining({ title: en.startupFailed }))
  })

  it('starts the Host with authentication popups disabled when local settings are invalid', async () => {
    configureTestAuthPopup(false)
    const path = join(harness.app.getPath('userData'), 'desktop', 'settings.json')
    const raw = '{"updates":{"allowTestAuthPopupWindow":"true"}}'
    writeFileSync(path, raw)
    await readyForUpdate()
    expect(harness.hosts).toHaveLength(1)
    expect(testAuth.login).not.toHaveBeenCalled()
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining(path), expect.any(Error))
    expect(harness.dialog.showMessageBox).not.toHaveBeenCalledWith(expect.objectContaining({ title: en.startupFailed }))
    expect(readFileSync(path, 'utf8')).toBe(raw)
  })

  it('routes shell update documents and assets through the registered main protocol handler', async () => {
    const root = join(import.meta.dirname, '..')
    vi.spyOn(harness.app, 'getAppPath').mockReturnValue(root)
    const web = await import('../src/web-document.ts')
    const actual = await vi.importActual<typeof import('../src/web-document.ts')>('../src/web-document.ts')
    vi.mocked(web.serveWebDocument).mockImplementation(actual.serveWebDocument)
    try {
      await readyForUpdate()
      const { protocol } = await import('electron')
      const handler = vi.mocked(protocol).handle.mock.calls.at(-1)?.[1]
      if (handler === undefined) throw new Error('main did not register its protocol handler')
      for (const [name, mime] of [
        ['update-dialog.html', 'text/html'], ['update-dialog.css', 'text/css'], ['update-dialog.js', 'text/javascript'],
        ['mandatory-update.html', 'text/html'], ['mandatory-update.css', 'text/css'], ['mandatory-update.js', 'text/javascript'],
        ['update-close.svg', 'image/svg+xml'], ['shell-theme.js', 'text/javascript'],
      ] as const) {
        const response = await handler(new Request(`dsh-app://shell/${name}`))
        expect(response.status).toBe(200)
        expect(response.headers.get('content-type')).toContain(mime)
        expect(await response.text()).toBe(readFileSync(join(root, 'renderer', name), 'utf8'))
      }
      const head = await handler(new Request('dsh-app://shell/update-dialog.html', { method: 'HEAD' }))
      expect(head.status).toBe(200)
      expect(await head.text()).toBe('')
      expect((await handler(new Request('dsh-app://shell/update-dialog.html', { method: 'POST' }))).status).toBe(405)
      expect((await handler(new Request('dsh-app://shell/%'))).status).toBe(400)
      expect((await handler(new Request('dsh-app://shell/%2e%2e%2fpackage.json'))).status).toBe(403)
      expect((await handler(new Request('dsh-app://shell/missing.html'))).status).toBe(404)
      expect((await handler(new Request('dsh-app://other/update-dialog.html'))).status).toBe(404)
    } finally {
      vi.mocked(web.serveWebDocument).mockReset()
    }
  })

  it('serves shell dialogs and their assets without forwarding them to the Host', async () => {
    await readyForUpdate()
    const { serveWebDocument, forwardWebRequest } = await import('../src/web-document.ts')
    const handler = harness.protocolHandle.mock.calls[0]![1]
    for (const file of ['update-dialog.html', 'update-dialog.js', 'update-dialog.css', 'update-close.svg', 'mandatory-update.html']) {
      const request = new Request(`dsh-app://shell/${file}`)
      await handler(request)
      expect(serveWebDocument).toHaveBeenLastCalledWith(request, join('desktop-test-app', 'renderer'))
    }
    const tokens = new Request('dsh-app://shell/design-platform.css')
    await handler(tokens)
    expect(serveWebDocument).toHaveBeenLastCalledWith(tokens, join('desktop-test-app', 'lib/welcome'))
    expect(forwardWebRequest).not.toHaveBeenCalled()
    expect((await handler(new Request('dsh-app://unknown/update-dialog.html'))).status).toBe(404)
  })

  it.each(([
    ['darwin', 'en'], ['darwin', 'zh-CN'], ['win32', 'en'], ['win32', 'zh-CN'], ['linux', 'en'], ['linux', 'zh-CN'],
  ] as const).flatMap(([platform, locale]) => [
    [platform, locale, true] as const, [platform, locale, false] as const,
  ]))('groups localized DevTools before quit on %s (%s, packaged=%s)', async (platform, locale, packaged) => {
    vi.stubGlobal('process', { ...process, platform })
    harness.app.isPackaged = packaged
    vi.spyOn(harness.app, 'getPreferredSystemLanguages').mockReturnValue([locale])
    await readyForUpdate()
    const messages = locale === 'en' ? en : zh
    const menu = applicationMenuItems()
    const visible = menu.filter(item => item.visible !== false)
    expect(visible.map(item => item.role === 'quit' ? 'quit' : item.label ?? item.type)).toEqual([
      messages.aboutMenu, 'separator', messages.remoteConnectMenu, messages.remoteLocalHostLaunchMenu, messages.remoteLocalMenu, messages.checkUpdatesMenu,
      ...platform === 'linux' ? [] : [messages.cliCommandMenu],
      'separator', ...packaged ? [] : [messages.reloadPageMenu, messages.restartAppHostMenu],
      messages.toggleDevToolsMenu, 'separator',
      ...platform === 'darwin' ? [messages.hideApplication, messages.hideOtherApplications, messages.showAllApplications, 'separator'] : [],
      'quit',
    ])
    expect(visible.filter(item => item.role === 'toggleDevTools')).toEqual([
      { role: 'toggleDevTools', label: messages.toggleDevToolsMenu },
    ])
    if (platform === 'win32') {
      expect(harness.menu.mock.calls[0]![0]).toEqual([
        { role: 'toggleDevTools', visible: false },
        { role: 'toggleDevTools', visible: false, accelerator: 'F12' },
      ])
      expect(menu.every(item => item.visible !== false)).toBe(true)
    } else {
      expect(menu.filter(item => item.visible === false)).toEqual([
        { role: 'toggleDevTools', visible: false, accelerator: 'F12' },
      ])
    }
    const sender = harness.windows[0]!.webContents
    const nextLocale = locale === 'en' ? 'zh' : 'en'
    harness.ipcOn.mock.calls.find(([channel]) => channel === DESKTOP_IPC.localeChanged)![1](
      { sender, senderFrame: sender.mainFrame }, nextLocale,
    )
    const refreshed = applicationMenuItems()
    expect(refreshed.filter(item => item.role === 'toggleDevTools' && item.visible !== false)).toEqual([
      { role: 'toggleDevTools', label: nextLocale === 'en' ? en.toggleDevToolsMenu : zh.toggleDevToolsMenu },
    ])
    expect(harness.windows[0]!.options).toMatchObject({ webPreferences: { devTools: true } })
  })

  it.each([
    ['darwin', true, 'en-US'],
    ['darwin', false, 'zh-CN'],
    ['win32', true, 'zh-CN'],
    ['win32', false, 'en-US'],
  ] as const)('offers the About command before other commands on %s (packaged=%s, locale=%s)', async (platform, packaged, locale) => {
    vi.stubGlobal('process', { ...process, platform })
    harness.app.isPackaged = packaged
    vi.spyOn(harness.app, 'getLocale').mockReturnValue(locale)
    vi.spyOn(harness.app, 'getPreferredSystemLanguages').mockReturnValue([locale])
    vi.spyOn(harness.app, 'getPreferredSystemLanguages').mockReturnValue([locale])
    await readyForUpdate()
    const submenu = applicationMenuItems()
    const options = harness.app.setAboutPanelOptions.mock.calls[0]![0]
    const expected = JSON.parse(readFileSync(new URL('./expected/about-panel.json', import.meta.url), 'utf8')) as Record<string, unknown>
    const [about, separator] = submenu
    expect({ menu: [{ label: about!.label, role: about!.role }, separator], options: { ...options, iconPath: '<app icon>' } })
      .toEqual(expected[`${platform}:${locale}`])
    expect(options.iconPath).toBe(packaged ? join('desktop-test-resources', 'icon.png')
      : join('desktop-test-app', 'resources', 'icon-windows.png'))
    if (platform !== 'win32') { expect(about!.click).toBeUndefined(); return }
    // Windows reuses the dimmed update dialog because Electron's fallback is a bare message box.
    harness.dialog.showMessageBox.mockResolvedValueOnce({ response: 0 })
    ;(about!.click as () => void)()
    await vi.advanceTimersByTimeAsync(0)
    const zh = locale === 'zh-CN'
    expect(harness.dialog.showMessageBox).toHaveBeenLastCalledWith(expect.objectContaining({
      type: 'info', title: zh ? '关于 Ocean' : 'About Ocean', message: 'Ocean',
      detail: zh ? '版本 V1.0.0' : 'Version V1.0.0', buttons: [zh ? '确定' : 'OK'], cancelId: 0,
    }))
    // A dialog that cannot open is logged, not surfaced as an unhandled rejection.
    harness.dialog.showMessageBox.mockRejectedValueOnce(new Error('overlay unavailable'))
    ;(about!.click as () => void)()
    await vi.advanceTimersByTimeAsync(0)
    expect(console.error).toHaveBeenLastCalledWith(expect.objectContaining({ message: 'overlay unavailable' }))
  })

  it.each(['missing-file', 'missing-field', 'disabled'] as const)('suppresses every test auth dialog for %s while continuing update checks', async (configuration) => {
    if (configuration === 'disabled') configureTestAuthPopup(false)
    if (configuration === 'missing-field') {
      configureTestAuthPopup(true)
      writeFileSync(join(harness.app.getPath('userData'), 'desktop', 'settings.json'), '{}')
    }
    harness.embeddedPolicy = { origin: 'https://policy.example.com', authentication: 'feishu-test', allowedAuthOrigins: ['https://login.example.com'],
      allowedPageOrigins: ['https://downloads.example.com'], intervalMs: 1000, jitter: 0 }
    const request = vi.fn<typeof fetch>().mockImplementation(async () =>
      Response.json({ error: { code: 'UNAUTHENTICATED' } }, { status: 401 }))
    vi.stubGlobal('fetch', request)
    await readyForUpdate()
    await vi.advanceTimersByTimeAsync(0)
    expect(harness.dialog.showMessageBox).not.toHaveBeenCalled()
    expect(request).toHaveBeenCalledWith(expect.any(URL), expect.objectContaining({ credentials: 'include', redirect: 'error' }))
    // Editing the file cannot change the consent policy of an already running process.
    configureTestAuthPopup(true)
    harness.dialog.showMessageBox.mockResolvedValue({ response: 0 })
    await invoke(DESKTOP_IPC.updatesOpen, 'app')
    harness.powerMonitor.emit('resume')
    await vi.advanceTimersByTimeAsync(10_000)
    expect(request.mock.calls.length).toBeGreaterThan(2)
    expect(testAuth.login).not.toHaveBeenCalled()
    expect(testAuth.focus).not.toHaveBeenCalled()
    const messages = harness.dialog.showMessageBox.mock.calls.map(call => (call.at(-1) as { message: string }).message)
    const expected = JSON.parse(readFileSync(new URL('./expected/policy-login-en.json', import.meta.url), 'utf8')) as Record<string, string[]>
    expect(messages).toEqual(expected.disabled)
    expect(harness.updateDownload).not.toHaveBeenCalled()
  })

  it('checks updates from the application menu without offering disabled test authentication', async () => {
    configureTestAuthPopup(false)
    harness.embeddedPolicy = { origin: 'https://policy.example.com', authentication: 'feishu-test',
      allowedAuthOrigins: ['https://login.example.com'], allowedPageOrigins: ['https://downloads.example.com'] }
    const request = vi.fn<typeof fetch>().mockImplementation(async () =>
      Response.json({ error: { code: 'UNAUTHENTICATED' } }, { status: 401 }))
    vi.stubGlobal('fetch', request)
    await readyForUpdate()
    await vi.advanceTimersByTimeAsync(0)
    request.mockClear()
    harness.updateCheck.mockClear()
    const checkUpdates = applicationMenuItems().find(item => item.label === en.checkUpdatesMenu)!.click as () => void
    checkUpdates()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(request).toHaveBeenCalled()
    expect(harness.updateCheck).toHaveBeenCalledWith(true)
    expect(testAuth.login).not.toHaveBeenCalled()
    expect(harness.dialog.showMessageBox.mock.calls.map(call => (call.at(-1) as { message: string }).message))
      .not.toContain(en.policyLoginRequired)
  })

  it.each([false, true])('retains anonymous production checks with popup permission %s', async (allow) => {
    configureTestAuthPopup(allow)
    harness.embeddedPolicy = { origin: 'https://policy.example.com', authentication: 'anonymous',
      allowedPageOrigins: ['https://downloads.example.com'] }
    const request = vi.fn<typeof fetch>().mockImplementation(async () =>
      Response.json({ error: { code: 'UNAUTHENTICATED' } }, { status: 401 }))
    vi.stubGlobal('fetch', request)
    await readyForUpdate()
    await invoke(DESKTOP_IPC.updatesOpen, 'app')
    expect(request).toHaveBeenCalledWith(expect.any(URL), expect.objectContaining({ credentials: 'omit' }))
    expect(testAuth.login).not.toHaveBeenCalled()
    expect(harness.dialog.showMessageBox.mock.calls.map(call => (call.at(-1) as { message: string }).message))
      .not.toContain(en.policyLoginRequired)
  })

  it('keeps a received mandatory decision when test cookies expire with popups disabled', async () => {
    configureTestAuthPopup(false)
    harness.embeddedPolicy = { origin: 'https://policy.example.com', authentication: 'feishu-test', allowedAuthOrigins: ['https://login.example.com'],
      allowedPageOrigins: ['https://downloads.example.com'], intervalMs: 1000, jitter: 0 }
    const request = vi.fn<typeof fetch>().mockImplementation(async () =>
      Response.json({ error: { code: 'UNAUTHENTICATED' } }, { status: 401 }))
      .mockResolvedValueOnce(Response.json({ code: 40005, data: { show_content: { title: 'Update', detail: 'Required' },
        desktop_app_link: 'https://downloads.example.com/' } }))
    vi.stubGlobal('fetch', request)
    const host = await readyForUpdate()
    await harness.policyBlocked.promise
    await vi.advanceTimersByTimeAsync(1000)
    const modal = harness.windows[0]!
    const owned = { sender: modal.webContents, senderFrame: modal.webContents.mainFrame }
    await harness.handlers.get(MANDATORY_IPC.action)!(owned, 'refresh')
    expect(harness.handlers.get(MANDATORY_IPC.status)!(owned)).toMatchObject({
      policy: { blocking: true, error: 'authentication-required' },
    })
    expect(testAuth.login).not.toHaveBeenCalled()
    expect(harness.dialog.showMessageBox).not.toHaveBeenCalled()
    expect(modal.isDestroyed()).toBe(false)
    expect(host.stop).not.toHaveBeenCalled()
  })

  it('shows one explained startup login before Host readiness and joins concurrent checks without reopening it', async () => {
    configureTestAuthPopup(true)
    harness.embeddedPolicy = { origin: 'https://policy.example.com', authentication: 'feishu-test', allowedAuthOrigins: ['https://login.example.com'],
      allowedPageOrigins: ['https://downloads.example.com'], intervalMs: 1000, jitter: 0 }
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockImplementation(async () =>
      Response.json({ error: { code: 'UNAUTHENTICATED' } }, { status: 401 })))
    const explanation = Promise.withResolvers<{ response: number }>()
    const explained = Promise.withResolvers<undefined>()
    const login = Promise.withResolvers<'cancelled'>()
    const entered = Promise.withResolvers<undefined>()
    harness.dialog.showMessageBox.mockImplementationOnce(() => { explained.resolve(undefined); return explanation.promise })
    testAuth.login.mockImplementationOnce(() => { entered.resolve(undefined); return login.promise })
    const checks: Promise<unknown>[] = []
    try {
      await import('../src/main.ts')
      await explained.promise
      expect(harness.hosts).toHaveLength(0)
      expect(harness.dialog.showMessageBox).toHaveBeenCalledOnce()
      expect(harness.dialog.showMessageBox).toHaveBeenCalledWith(expect.objectContaining({
        message: en.policyLoginRequired, buttons: [en.policyLogin, en.later], cancelId: 1,
      }))
      checks.push(Promise.resolve(invoke(DESKTOP_IPC.updatesOpen, 'app')))
      expect(harness.dialog.showMessageBox).toHaveBeenCalledOnce()
      expect(testAuth.login).not.toHaveBeenCalled()
      explanation.resolve({ response: 0 })
      await entered.promise
      checks.push(Promise.resolve(invoke(DESKTOP_IPC.updatesOpen, 'app')))
      expect(testAuth.focus).toHaveBeenCalled()
      expect(testAuth.login).toHaveBeenCalledOnce()
      expect(harness.dialog.showMessageBox).toHaveBeenCalledOnce()
      login.resolve('cancelled')
      await Promise.all(checks)
      await vi.advanceTimersByTimeAsync(10_000)
      expect(testAuth.login).toHaveBeenCalledOnce()
      const messages = harness.dialog.showMessageBox.mock.calls.map(call => (call.at(-1) as { message: string }).message)
      expect(messages.filter(message => message === en.policyLoginRequired)).toHaveLength(1)
      expect(messages).toContain('You’re up to date!')
    } finally {
      explanation.resolve({ response: 1 })
      login.resolve('cancelled')
      await Promise.allSettled(checks)
    }
  })

  it.each(['returned', 'cancelled', 'failed'] as const)('requires explicit test login and handles %s without downloading', async (outcome) => {
    configureTestAuthPopup(true)
    harness.embeddedPolicy = { origin: 'https://policy.example.com', authentication: 'feishu-test', allowedAuthOrigins: ['https://login.example.com'],
      allowedPageOrigins: ['https://downloads.example.com'], intervalMs: 10_000, jitter: 0 }
    const request = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({ error: { code: 'UNAUTHENTICATED' } }, { status: 401 }))
    vi.stubGlobal('fetch', request)
    await readyForUpdate()
    await vi.advanceTimersByTimeAsync(0)
    expect(testAuth.login).not.toHaveBeenCalled()
    expect(harness.dialog.showMessageBox).toHaveBeenCalledWith(expect.objectContaining({ message: en.policyLoginRequired }))
    harness.dialog.showMessageBox.mockClear()
    testAuth.login.mockImplementationOnce(async () => {
      request.mockImplementation(async () => Response.json({ code: 0, data: { biz_code: 0, biz_data: null } }))
      return outcome
    })
    harness.dialog.showMessageBox.mockResolvedValue({ response: 0 })
    await invoke(DESKTOP_IPC.updatesOpen, 'app')
    expect(testAuth.login).toHaveBeenCalledOnce()
    expect(harness.dialog.showMessageBox.mock.calls.map(call => call.at(-1) as unknown)).toContainEqual(expect.objectContaining({
      message: en.policyLoginRequired, buttons: [en.policyLogin, en.later],
    }))
    expect(harness.updateDownload).not.toHaveBeenCalled()
    expect(harness.updateInstall).not.toHaveBeenCalled()
    const messages = harness.dialog.showMessageBox.mock.calls.map(call => (call.at(-1) as { message: string }).message)
    const expected = JSON.parse(readFileSync(new URL('./expected/policy-login-en.json', import.meta.url), 'utf8')) as Record<string, string[]>
    expect(messages).toEqual(expected[outcome])
  })

  it('does not open Feishu when the user declines test login', async () => {
    configureTestAuthPopup(true)
    harness.embeddedPolicy = { origin: 'https://policy.example.com', authentication: 'feishu-test', allowedAuthOrigins: ['https://login.example.com'],
      allowedPageOrigins: ['https://downloads.example.com'] }
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockImplementation(async () => Response.json({ error: { code: 'UNAUTHENTICATED' } }, { status: 401 })))
    await readyForUpdate()
    harness.dialog.showMessageBox.mockResolvedValue({ response: 1 })
    await invoke(DESKTOP_IPC.updatesOpen, 'app')
    expect(testAuth.login).not.toHaveBeenCalled()
  })

  it('does not require gateway login to download an already available ordinary update', async () => {
    harness.embeddedPolicy = { origin: 'https://policy.example.com', authentication: 'feishu-test', allowedAuthOrigins: ['https://login.example.com'],
      allowedPageOrigins: ['https://downloads.example.com'] }
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockImplementation(async () =>
      Response.json({ error: { code: 'UNAUTHENTICATED' } }, { status: 401 })))
    await readyForUpdate()
    await vi.advanceTimersByTimeAsync(0)
    harness.updateState = { phase: 'available', version: '1.0.1-nightly.1' }
    await invoke(DESKTOP_IPC.updatesOpen, 'app')
    expect(harness.updateDownload).toHaveBeenCalledWith('1.0.1-nightly.1', 0)
    expect(testAuth.login).not.toHaveBeenCalled()
  })

  it('retains the embedded block and running Host after expired test login is cancelled', async () => {
    configureTestAuthPopup(true)
    harness.embeddedPolicy = { origin: 'https://policy.example.com', authentication: 'feishu-test', allowedAuthOrigins: ['https://login.example.com'],
      allowedPageOrigins: ['https://downloads.example.com'], intervalMs: 1000, jitter: 0 }
    const request = vi.fn<typeof fetch>().mockImplementation(async () =>
      Response.json({ error: { code: 'UNAUTHENTICATED' } }, { status: 401 }))
      .mockResolvedValueOnce(Response.json({ code: 40005, data: { show_content: { title: 'Update', detail: 'Required' },
        desktop_app_link: 'https://downloads.example.com/' } }))
    vi.stubGlobal('fetch', request)
    const host = await readyForUpdate()
    await harness.policyBlocked.promise
    await vi.advanceTimersByTimeAsync(1000)
    const modal = harness.windows[0]!
    const owned = { sender: modal.webContents, senderFrame: modal.webContents.mainFrame }
    harness.dialog.showMessageBox.mockResolvedValue({ response: 0 })
    testAuth.login.mockResolvedValueOnce('cancelled')
    await harness.handlers.get(MANDATORY_IPC.action)!(owned, 'refresh')
    expect(testAuth.login).toHaveBeenCalledOnce()
    expect(harness.handlers.get(MANDATORY_IPC.status)!(owned)).toMatchObject({
      policy: { blocking: true, error: 'authentication-required' },
    })
    expect(modal.isDestroyed()).toBe(false)
    expect(host.stop).not.toHaveBeenCalled()
    expect(harness.updateDownload).not.toHaveBeenCalled()
  })

  it('persists opt-in update evidence from the real main entry without private diagnostics', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'ocean-main-update-journal-'))
    try {
      vi.stubEnv('OCEAN_DESKTOP_UPDATE_JOURNAL_DIR', directory)
      await readyForUpdate()
      harness.publishUpdate({ phase: 'error', failedOperation: 'download', version: '1.2.3', message: 'ENOSPC secret-url' })
      const checkUpdates = applicationMenuItems().find(item => item.label === en.checkUpdatesMenu)!.click as () => void
      checkUpdates()
      await vi.advanceTimersByTimeAsync(0)
      for (const host of harness.hosts) host.exited.resolve()
      harness.app.quit()
      await harness.quitCompleted.promise
      const files = readdirSync(directory)
      expect(files).toHaveLength(1)
      const contents = readFileSync(join(directory, files[0]!), 'utf8')
      const records = contents.trim().split('\n').map(line => JSON.parse(line) as { event: string })
      expect(records.map(row => row.event)).toEqual(expect.arrayContaining(['started', 'workspace-ready', 'state', 'check-requested', 'quit-requested']))
      expect(contents).toContain('ENOSPC')
      expect(contents).not.toContain('secret-url')
    } finally {
      // The existing teardown calls quit again; retain its journal until listeners are removed.
      harness.app.removeAllListeners('before-quit')
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('accepts product IPC only from the current application top frame in the owned main window', async () => {
    await readyForUpdate()
    const sender = harness.windows[0]!.webContents
    for (const channel of [DESKTOP_IPC.updatesStatus, DESKTOP_IPC.updatesChannelGet, DESKTOP_IPC.deviceInfo]) {
      const handler = harness.handlers.get(channel)!
      expect(() => handler({ sender, senderFrame: sender.mainFrame })).not.toThrow()
      for (const event of [
        { sender: {}, senderFrame: sender.mainFrame },
        { sender, senderFrame: { url: sender.mainFrame.url } },
        { sender, senderFrame: { url: 'http://127.0.0.1:40000/' } },
      ]) expect(() => handler(event)).toThrow('unowned renderer')
      const original = sender.mainFrame.url
      sender.mainFrame.url = 'http://127.0.0.1:40000/'
      expect(() => handler({ sender, senderFrame: sender.mainFrame })).toThrow('unowned renderer')
      sender.mainFrame.url = original
    }
  })

  it.each(['darwin', 'win32', 'linux'] as const)('limits native titlebar styling to macOS on %s', async (platform) => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue(platform)
    await import('../src/main.ts')
    await harness.preparing.promise
    const window = harness.windows[0]!
    expect(window.urls).toEqual(['dsh-app://app/'])
    if (platform === 'darwin') {
      expect(window.options).toMatchObject({ titleBarStyle: 'hiddenInset', vibrancy: 'sidebar', backgroundColor: '#00000000' })
    } else if (platform === 'win32') {
      expect(window.options).toMatchObject({ titleBarStyle: 'hidden', titleBarOverlay: { height: WINDOWS_TITLEBAR_HEIGHT } })
      expect(window.options).not.toHaveProperty('vibrancy')
      expect(harness.menu.mock.calls[0]![0]).toEqual([
        { role: 'toggleDevTools', visible: false },
        { role: 'toggleDevTools', visible: false, accelerator: 'F12' },
      ])
    } else {
      expect(window.options).not.toHaveProperty('backgroundColor')
      expect(window.options).not.toHaveProperty('titleBarStyle')
      expect(window.options).not.toHaveProperty('vibrancy')
    }
    expect(harness.hosts).toHaveLength(0)
  })

  it.each([[false, '#f9fafb'], [true, '#1b1b1c']] as const)('paints the Windows workspace in its startup palette (dark=%s)', async (dark, color) => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    harness.nativeTheme.shouldUseDarkColors = dark
    await import('../src/main.ts')
    await harness.preparing.promise
    expect(harness.windows[0]!.options).toMatchObject({ backgroundColor: color })
  })

  describe.each(['win32', 'darwin'] as const)('Host theme on %s', (platform) => {
    it.each([
      ['light', true, '#f9fafb'], ['dark', false, '#1b1b1c'],
      ['system', true, '#1b1b1c'], ['system', false, '#f9fafb'],
    ] as const)('applies %s with system dark=%s before revealing the workspace', async (source, systemDark, color) => {
      vi.spyOn(process, 'platform', 'get').mockReturnValue(platform)
      harness.nativeTheme.systemDark = systemDark
      await import('../src/main.ts')
      await harness.preparing.promise
      const window = harness.windows[0]!
      expect(window.show).not.toHaveBeenCalled()
      harness.prepared.resolve()
      await harness.hostStarted.promise
      const host = harness.hosts[0]!
      host.fetch.mockResolvedValue(Response.json({ hasApiKey: true, localePreference: null, themePreference: source }))
      window.show.mockImplementation(() => {
        expect(harness.nativeTheme.themeSource).toBe(source)
        if (platform === 'win32') expect(window.setBackgroundColor).toHaveBeenLastCalledWith(color)
        else expect(window.options).toMatchObject({ backgroundColor: '#00000000', vibrancy: 'sidebar' })
      })
      host.ready.resolve()
      await Promise.resolve(invoke(DESKTOP_IPC.boot))
      await vi.waitFor(() => { expect(window.show).toHaveBeenCalledOnce() })
      expect(host.fetch).toHaveBeenCalledOnce()
    })
  })

  it('tracks effective appearance changes and removes the listener when closed', async () => {
    await import('../src/main.ts')
    await harness.preparing.promise
    const window = harness.windows[0]!
    for (const dark of [true, false]) {
      harness.nativeTheme.systemDark = dark
      harness.nativeTheme.emit('updated')
      expect(window.setBackgroundColor).toHaveBeenLastCalledWith(dark ? '#1b1b1c' : '#f9fafb')
    }
    window.emit('closed')
    expect(harness.nativeTheme.listenerCount('updated')).toBe(0)
  })

  it('accepts only theme sources from the owned application main frame', async () => {
    await import('../src/main.ts')
    await harness.preparing.promise
    const window = harness.windows[0]!
    const listener = harness.ipcOn.mock.calls.find(([channel]) => channel === DESKTOP_IPC.nativeThemeSet)![1]
    const event = { sender: window.webContents, senderFrame: window.webContents.mainFrame }
    listener({ ...event, senderFrame: { url: 'dsh-app://app/' } }, 'dark')
    listener(event, 'invalid')
    expect(harness.nativeTheme.themeSource).toBe('system')
    listener(event, 'dark')
    expect(harness.nativeTheme.themeSource).toBe('dark')
    window.webContents.mainFrame.url = 'dsh-app://unowned/'
    listener(event, 'light')
    expect(harness.nativeTheme.themeSource).toBe('dark')
  })

  it('serves packaged shell documents instead of rejecting the shell origin', async () => {
    const { serveWebDocument } = await import('../src/web-document.ts')
    vi.mocked(serveWebDocument).mockResolvedValue(new Response('shell document'))
    await import('../src/main.ts')
    await harness.preparing.promise
    const handler = harness.protocolHandle.mock.calls[0]![1]
    const request = new Request('dsh-app://shell/update-dialog.html')
    expect(await (await handler(request)).text()).toBe('shell document')
    expect(serveWebDocument).toHaveBeenCalledWith(request, join('desktop-test-app', 'renderer'))
    expect((await handler(new Request('dsh-app://foreign/index.html'))).status).toBe(404)
  })

  it.each(['darwin', 'win32'] as const)('relays the %s fullscreen state on transitions and after each load', async (platform) => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue(platform)
    await import('../src/main.ts')
    await harness.preparing.promise
    const window = harness.windows[0]!
    const sent = () => window.webContents.send.mock.calls.filter(([channel]) => channel === DESKTOP_IPC.windowFullscreen)
    expect(sent()).toHaveLength(0)
    window.fullscreen = true
    window.emit('enter-full-screen')
    expect(sent().at(-1)).toEqual([DESKTOP_IPC.windowFullscreen, true])
    // A reload re-registers the preload listener; the finished load resends
    // the current state so fullscreen CSS survives the reload.
    window.webContents.emit('did-finish-load')
    expect(sent().at(-1)).toEqual([DESKTOP_IPC.windowFullscreen, true])
    window.fullscreen = false
    window.emit('leave-full-screen')
    expect(sent().at(-1)).toEqual([DESKTOP_IPC.windowFullscreen, false])
    const relayed = sent().length
    window.destroyed = true
    window.emit('enter-full-screen')
    expect(sent()).toHaveLength(relayed)
  })

  it.each(['linux'] as const)('registers no fullscreen relay on %s', async (platform) => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue(platform)
    await import('../src/main.ts')
    await harness.preparing.promise
    const window = harness.windows[0]!
    window.emit('enter-full-screen')
    window.webContents.emit('did-finish-load')
    expect(window.webContents.send.mock.calls.filter(([channel]) => channel === DESKTOP_IPC.windowFullscreen)).toHaveLength(0)
  })

  it('covers the macOS vibrancy reattach gap with an opaque base while minimized or hidden', async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
    await import('../src/main.ts')
    await harness.preparing.promise
    const window = harness.windows[0]!
    // Minimizing drops the vibrancy material and paints the theme's opaque fill.
    window.minimized = true
    window.emit('minimize')
    expect(window.setVibrancy).toHaveBeenLastCalledWith(null)
    expect(window.setBackgroundColor).toHaveBeenLastCalledWith('#f9fafb')
    // Restoring re-requests the material and returns to the transparent base.
    window.minimized = false
    window.emit('restore')
    expect(window.setVibrancy).toHaveBeenLastCalledWith('sidebar')
    expect(window.setBackgroundColor).toHaveBeenLastCalledWith('#00000000')
    // Hiding under the dark palette picks the dark opaque fill.
    harness.nativeTheme.shouldUseDarkColors = true
    window.visible = false
    window.emit('hide')
    expect(window.setVibrancy).toHaveBeenLastCalledWith(null)
    expect(window.setBackgroundColor).toHaveBeenLastCalledWith('#1b1b1c')
    window.visible = true
    window.emit('show')
    expect(window.setBackgroundColor).toHaveBeenLastCalledWith('#00000000')
    // A destroyed window ends the backdrop updates.
    const applied = window.setVibrancy.mock.calls.length
    window.destroyed = true
    window.emit('minimize')
    expect(window.setVibrancy.mock.calls).toHaveLength(applied)
  })

  it.each(['win32', 'linux'] as const)('registers no backdrop swap on %s', async (platform) => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue(platform)
    await import('../src/main.ts')
    await harness.preparing.promise
    const window = harness.windows[0]!
    window.minimized = true
    window.emit('minimize')
    expect(window.setVibrancy).not.toHaveBeenCalled()
    expect(window.setBackgroundColor).not.toHaveBeenCalled()
  })

  it('follows confirmed language and primary document palette without trusting other frames', async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    await import('../src/main.ts')
    await harness.preparing.promise
    const window = harness.windows[0]!
    const listener = harness.ipcOn.mock.calls.find(([channel]) => channel === DESKTOP_IPC.windowsAppearance)![1]
    const event = { sender: window.webContents, senderFrame: window.webContents.mainFrame }
    listener({ ...event, senderFrame: { url: 'dsh-app://app/' } }, 'zh-CN', '#ffffff', '#000000')
    expect(window.setTitleBarOverlay).not.toHaveBeenCalled()
    harness.ipcOn.mock.calls.find(([channel]) => channel === DESKTOP_IPC.localeChanged)![1](event, 'zh')
    listener(event, 'zh-CN', 'rgb(249, 250, 251)', '#0f1115')
    expect(window.setTitleBarOverlay).toHaveBeenCalledWith({ color: 'rgb(249, 250, 251)', symbolColor: '#0f1115' })
    window.webContents.emit('context-menu', {}, { isEditable: false, selectionText: 'text', editFlags: { canCopy: true } })
    expect(harness.menu.buildFromTemplate).toHaveBeenLastCalledWith([{ role: 'copy', enabled: true, label: '复制', accelerator: '' }])
    harness.ipcOn.mock.calls.find(([channel]) => channel === DESKTOP_IPC.localeChanged)![1](event, 'en')
    listener(event, 'en', '#1b1b1c', '#f9fafb')
    window.webContents.emit('context-menu', {}, { isEditable: false, selectionText: 'text', editFlags: { canCopy: true } })
    expect(harness.menu.buildFromTemplate).toHaveBeenLastCalledWith([{ role: 'copy', enabled: true, label: 'Copy', accelerator: '' }])
    window.setTitleBarOverlay.mockClear()
    listener(event, 'en', 'url(file:///bad)', '#fff')
    expect(window.setTitleBarOverlay).not.toHaveBeenCalled()
    listener(event, {}, '#fff', '#000')
    expect(window.setTitleBarOverlay).toHaveBeenLastCalledWith({ color: '#fff', symbolColor: '#000' })
    window.setTitleBarOverlay.mockClear()
    window.webContents.mainFrame.url = 'dsh-app://unowned/index.html'
    listener(event, 'zh-CN', '#fff', '#000')
    expect(window.setTitleBarOverlay).not.toHaveBeenCalled()
    expect(harness.menu.setApplicationMenu).toHaveBeenCalledTimes(3)
  })

  it('retains cached Chinese for a Host startup crash after the loading page reports English', async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    const directory = join(harness.app.getPath('userData'), 'desktop')
    mkdirSync(directory, { recursive: true })
    writeFileSync(join(directory, 'locale-cache'), 'zh-CN\n')
    await import('../src/main.ts')
    await harness.preparing.promise
    const window = harness.windows[0]!
    const appearance = harness.ipcOn.mock.calls.find(([channel]) => channel === DESKTOP_IPC.windowsAppearance)![1]
    appearance({ sender: window.webContents, senderFrame: window.webContents.mainFrame }, 'en', '#fff', '#000')
    harness.prepared.resolve()
    await harness.hostStarted.promise
    const host = harness.hosts[0]!
    const failure = new DesktopHostFatalError('test plugin failed', 'missing required services')
    host.onFailure!(failure)
    host.ready.reject(failure)
    await host.stopping.promise
    host.exited.resolve()
    await harness.dialogShown.promise
    expect(vi.mocked(writeCrashReport).mock.calls[0]![1].app.locale).toBe('zh-CN')
    expect((harness.dialog.showMessageBox.mock.calls[0]![0] as MessageBoxOptions).message).toBe(zh.fatalSummary)
  })

  it('maps Windows caption menus to localized native commands and rejects foreign popup requests', async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    await import('../src/main.ts')
    await harness.preparing.promise
    const window = harness.windows[0]!
    const event = { sender: window.webContents, senderFrame: window.webContents.mainFrame }
    const appearance = harness.ipcOn.mock.calls.find(([channel]) => channel === DESKTOP_IPC.windowsAppearance)![1]
    harness.ipcOn.mock.calls.find(([channel]) => channel === DESKTOP_IPC.localeChanged)![1](event, 'zh')
    appearance(event, 'zh-CN', '#fff', '#000')
    const handler = harness.handlers.get(DESKTOP_IPC.windowsMenu)!
    const foreignEvent = { ...event, sender: {} }
    expect(() => handler(foreignEvent, 'application', 48, 34)).toThrow('rejected sender')
    expect(() => handler(event, 'arbitrary-command', 48, 34)).toThrow('invalid popup request')
    expect(() => handler(event, 'application', NaN, 34)).toThrow('invalid popup request')
    const application = handler(event, 'application', 48, 34)
    expect(harness.menu.buildFromTemplate.mock.lastCall![0].map(item => item.label ?? item.type)).toEqual([
      '关于 Ocean', 'separator', zh.remoteConnectMenu, zh.remoteLocalHostLaunchMenu, zh.remoteLocalMenu, '检查更新…', '管理 ocean 命令…', 'separator', zh.toggleDevToolsMenu, 'separator', '退出',
    ])
    expect(harness.popup.mock.lastCall![0]).toMatchObject({ window, x: 48, y: 34 })
    expect(harness.popup.mock.lastCall![0].callback).toBeTypeOf('function')
    harness.popup.mock.lastCall![0].callback!()
    await application
    const edit = handler(event, 'edit', 104, 34)
    expect(harness.menu.buildFromTemplate.mock.lastCall![0].map(item => item.label ?? item.type)).toEqual([
      '撤销', '重做', 'separator', '剪切', '复制', '粘贴', '删除', 'separator', '全选',
    ])
    const commands = harness.menu.buildFromTemplate.mock.lastCall![0].filter(item => item.type !== 'separator')
    for (const [index, keyCode] of ['Z', 'Y', 'X', 'C', 'V', 'Delete', 'A'].entries()) {
      const click = commands[index]!.click as () => void
      click()
      const modifiers = keyCode === 'Delete' ? [] : ['control']
      expect(window.webContents.sendInputEvent).toHaveBeenNthCalledWith(index * 2 + 1, { type: 'keyDown', keyCode, modifiers })
      expect(window.webContents.sendInputEvent).toHaveBeenNthCalledWith(index * 2 + 2, { type: 'keyUp', keyCode, modifiers })
    }
    harness.popup.mock.lastCall![0].callback!()
    await edit
  })

  it.each(['darwin', 'linux'] as const)('declares the platform application menus, with the product File, Edit, and Window menus on macOS (%s)', async (platform) => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue(platform)
    await import('../src/main.ts')
    await harness.preparing.promise
    const describeItem = (item: MenuItemConstructorOptions): string | undefined =>
      item.role ?? (item.type === 'separator' ? 'separator' : item.label)
    const template = harness.menu.buildFromTemplate.mock.calls
      .map(call => call[0])
      .find(items => items.some(item => item.role === 'editMenu'))
    if (template === undefined) throw new Error('application menu missing')
    expect(template.map(describeItem)).toEqual(platform === 'darwin'
      ? ['Desktop test', en.fileMenu, 'editMenu', 'windowMenu']
      : ['Application', 'editMenu'])
    const describeEdit = (items: MenuItemConstructorOptions[]): unknown[] => items.map(item => Array.isArray(item.submenu)
      ? [describeItem(item), describeEdit(item.submenu)]
      : [describeItem(item), item.accelerator, item.visible, item.acceleratorWorksWhenHidden].filter(value => value !== undefined))
    const edit = template.find(item => item.role === 'editMenu')!.submenu as MenuItemConstructorOptions[] | undefined
    expect(edit === undefined ? undefined : describeEdit(edit)).toEqual(platform === 'darwin'
      ? [['undo'], ['redo'], ['separator'], ['cut'], ['copy'], ['paste'],
        ['pasteAndMatchStyle', 'Shift+Command+V'], ['pasteAndMatchStyle', 'Option+Shift+Command+V', false, true],
        ['delete'], ['selectAll'], ['separator'],
        [en.substitutionsMenu, [['showSubstitutions'], ['separator'], ['toggleSmartQuotes'], ['toggleSmartDashes'], ['toggleTextReplacement']]],
        [en.speechMenu, [['startSpeaking'], ['stopSpeaking']]]]
      : undefined)
    const application = template[0]!.submenu as MenuItemConstructorOptions[]
    expect(application.filter(item => item.visible !== false).map(describeItem)).toEqual(platform === 'darwin'
      ? ['about', 'separator', en.remoteConnectMenu, en.remoteLocalHostLaunchMenu, en.remoteLocalMenu, en.checkUpdatesMenu, en.cliCommandMenu, 'separator', 'toggleDevTools', 'separator', 'hide', 'hideOthers', 'unhide', 'separator', 'quit']
      : ['about', 'separator', en.remoteConnectMenu, en.remoteLocalHostLaunchMenu, en.remoteLocalMenu, en.checkUpdatesMenu, 'separator', 'toggleDevTools', 'separator', 'quit'])
    expect(harness.menu.setApplicationMenu).toHaveBeenCalledOnce()
  })

  it.each(['en-US', 'zh-CN'])('localizes macOS application commands without changing the application name (%s)', async (locale) => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
    vi.spyOn(harness.app, 'getLocale').mockReturnValue(locale)
    vi.spyOn(harness.app, 'getPreferredSystemLanguages').mockReturnValue([locale])
    const originalName = harness.app.name
    harness.app.name = '@ocean/ocean-desktop'
    try {
      await import('../src/main.ts')
      await harness.preparing.promise
      const commands = applicationMenuItems().filter(item => item.visible !== false)
      await expect(JSON.stringify(commands, null, 2) + '\n')
        .toMatchFileSnapshot(`./expected/application-menu-${locale}.json`)
      expect(harness.app.name).toBe('@ocean/ocean-desktop')
    } finally { harness.app.name = originalName }
  })

  it.each(['http:', 'https:'] as const)('passes the %s Host cookie explicitly and attaches socket credentials only to the owned application origin and window', async (protocol) => {
    await import('../src/main.ts')
    await harness.preparing.promise
    harness.prepared.resolve()
    await harness.hostStarted.promise
    harness.hosts[0]!.url = `${protocol}//127.0.0.1:3080/?token=test`
    harness.hosts[0]!.ready.resolve()
    await Promise.resolve(invoke(DESKTOP_IPC.boot))
    expect(harness.connectWelcome).toHaveBeenCalledWith(`${protocol}//127.0.0.1:3080/?token=test`, 'test-cookie')
    expect(harness.removeLegacyHostCookies).toHaveBeenCalledWith(harness.hostCookies, `${protocol}//127.0.0.1:3080/?token=test`)
    const handler = harness.socketHeaders.mock.calls[0]![1] as (
      details: { url: string; resourceType: string; webContentsId: number; requestHeaders: Record<string, string> },
      callback: (result: unknown) => void,
    ) => void
    const callback = vi.fn()
    const socketProtocol = protocol === 'https:' ? 'wss:' : 'ws:'
    const details = { url: `${socketProtocol}//127.0.0.1:3080/api/remote.mux`, webContentsId: 42, resourceType: 'webSocket', requestHeaders: { Origin: 'dsh-app://app' } }
    handler(details, callback)
    expect(callback).toHaveBeenLastCalledWith({ requestHeaders: {
      origin: `${protocol}//127.0.0.1:3080`, cookie: 'test-cookie', 'sec-fetch-site': 'same-origin',
    } })
    handler({ ...details, requestHeaders: { Origin: 'https://other.example' } }, callback)
    expect(callback).toHaveBeenLastCalledWith({ cancel: true })
    handler({ ...details, webContentsId: 43 }, callback)
    expect(callback).toHaveBeenLastCalledWith({})
    handler({ ...details, url: `${socketProtocol}//127.0.0.1:9999/api/remote.mux` }, callback)
    expect(callback).toHaveBeenLastCalledWith({})
    handler({ ...details, url: `${socketProtocol === 'wss:' ? 'ws:' : 'wss:'}//127.0.0.1:3080/api/remote.mux` }, callback)
    expect(callback).toHaveBeenLastCalledWith({})
  })

  it.each([204, 503, 'crashed', 'install'] as const)('releases the remote partition after %s', async (outcome) => {
    await import('../src/main.ts')
    await harness.preparing.promise
    harness.prepared.resolve()
    await harness.hostStarted.promise
    harness.hosts[0]!.ready.resolve()
    await harness.windows[0]!.shown.promise

    const send = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 204, headers: {
        'ocean-device-protocol': '1', 'ocean-device-host': 'fixture-host', 'ocean-device-epoch': 'fixture-epoch',
        'set-cookie': '__Host-ocean-device=fixture-login; Secure; HttpOnly',
      } }))
      .mockResolvedValueOnce(Response.json([{ kind: 'global', name: '__OCEAN_BOOT__', value: { release: { version: '1.2.3' } } }]))
      .mockResolvedValueOnce(new Response(null, { status: typeof outcome === 'number' ? outcome : 204 }))
    vi.stubGlobal('fetch', send)
    const connectMenu = applicationMenuItems().find(item => item.label === en.remoteConnectMenu)!
    ;(connectMenu as { click: () => void }).click()
    const dialog = harness.windows.find(window => window.urls.includes('dsh-app://shell/remote-connection.html'))!
    const owner = { sender: dialog.webContents, senderFrame: dialog.webContents.mainFrame }
    const handler = harness.handlers.get(DESKTOP_IPC.remoteConnect)!
    await expect(handler({ sender: harness.windows[0]!.webContents, senderFrame: owner.senderFrame },
      'https://ocean.example/mount/', 'fixture-token', false)).rejects.toThrow('Rejected remote connection command')
    await expect(handler(owner, 'https://ocean.example/mount/', 'fixture-token', false)).resolves.toEqual({ kind: 'connected', persistence: 'skipped' })
    const remoteWindow = harness.views.at(-1)!
    expect(harness.windows[0]!.isDestroyed()).toBe(false)
    expect(harness.windows[0]!.setTitle).toHaveBeenCalledWith('Ocean — ocean.example')
    expect(remoteWindow.options.webPreferences?.session).toBe(remoteCarrier)
    const localProtocol = harness.protocolHandle.mock.calls[0]![1]
    const appRequest = new Request('dsh-app://app/api/session/list')
    await localProtocol(appRequest)
    const { forwardWebRequest } = await import('../src/web-document.ts')
    expect(forwardWebRequest).toHaveBeenCalledWith(appRequest, expect.stringMatching(/^http:\/\/127\.0\.0\.1/), 'test-cookie')
    await expect(harness.handlers.get(DESKTOP_IPC.boot)!({
      sender: remoteWindow.webContents, senderFrame: remoteWindow.webContents.mainFrame,
    })).resolves.toMatchObject({ ownsHost: false, streamBaseUrl: 'https://ocean.example/mount/' })
    const destinations = send.mock.calls.map(([target]) =>
      target instanceof URL ? target.href : target instanceof Request ? target.url : target)
    expect(destinations).toEqual([
      'https://ocean.example/mount/connect', 'https://ocean.example/mount/connect/bootstrap',
    ])
    const socketHandler = remoteCarrier.webRequest.onBeforeSendHeaders.mock.calls[0]![1] as (
      details: object, callback: (result: unknown) => void,
    ) => void
    const result = vi.fn()
    const details = {
      webContentsId: remoteWindow.webContents.id, resourceType: 'webSocket', requestHeaders: { Origin: 'dsh-app://app' },
    }
    socketHandler({ ...details, url: 'wss://ocean.example/mount/api/remote.mux' }, result)
    expect(result).toHaveBeenLastCalledWith({ requestHeaders: {
      origin: 'https://ocean.example', cookie: '__Host-ocean-device=fixture-login', 'sec-fetch-site': 'same-origin',
    } })
    socketHandler({ ...details, url: 'wss://ocean.example/api/remote.mux' }, result)
    expect(result).toHaveBeenLastCalledWith({ cancel: true })
    socketHandler({ ...details, webContentsId: remoteWindow.webContents.id + 1,
      url: 'wss://ocean.example/mount/api/remote.mux' }, result)
    expect(result).toHaveBeenLastCalledWith({})

    if (outcome === 204) {
      const remoteSender = remoteWindow.webContents
      const remoteEvent = { sender: remoteSender, senderFrame: remoteSender.mainFrame }
      const localSender = harness.windows[0]!.webContents
      const localEvent = { sender: localSender, senderFrame: localSender.mainFrame }
      expect(remoteSender.send).toHaveBeenCalledWith(DESKTOP_IPC.updatesPresentation, expect.any(Object))
      localSender.send.mockClear()
      remoteSender.send.mockClear()
      harness.publishUpdate({ phase: 'checking' })
      expect(localSender.send).toHaveBeenCalledWith(DESKTOP_IPC.updatesPresentation, expect.any(Object))
      expect(remoteSender.send).toHaveBeenCalledWith(DESKTOP_IPC.updatesPresentation,
        localSender.send.mock.calls.find(([channel]) => channel === DESKTOP_IPC.updatesPresentation)![1])
      await harness.handlers.get(DESKTOP_IPC.updatesChannelSet)!(remoteEvent, 'stable')
      expect(remoteSender.send).toHaveBeenCalledWith(DESKTOP_IPC.updatesChannelChanged,
        expect.objectContaining({ channel: 'stable', changing: false }))
      const theme = harness.ipcOn.mock.calls.find(([channel]) => channel === DESKTOP_IPC.nativeThemeSet)![1]
      theme(remoteEvent, 'dark')
      expect(harness.nativeTheme.themeSource).toBe('dark')
      theme(localEvent, 'light')
      expect(harness.nativeTheme.themeSource).toBe('dark')
      const publish = harness.handlers.get(DESKTOP_IPC.publishHostSessions)!
      const read = harness.handlers.get(DESKTOP_IPC.hostSelection)!
      const open = harness.handlers.get(DESKTOP_IPC.openHostSession)!
      const session = { id: 'shared-id', title: 'Remote project' }
      await publish(remoteEvent, { revision: 1, sessions: [session], pendingApprovals: 2, pendingQuestions: 1 })
      expect(await read(localEvent)).toMatchObject({ entries: [
        { id: '' }, { id: 'fixture-host', sessions: [session], pendingApprovals: 2, pendingQuestions: 1 },
      ] })
      const initial = await read(localEvent) as { revision: number }
      await publish(remoteEvent, { revision: 1, sessions: [], pendingApprovals: 0, pendingQuestions: 0 })
      await publish(remoteEvent, { revision: 0, sessions: [], pendingApprovals: 0, pendingQuestions: 0 })
      expect(await read(localEvent)).toMatchObject({ revision: initial.revision, entries: [
        { id: '' }, { id: 'fixture-host', sessions: [session], pendingApprovals: 2 },
      ] })
      expect(JSON.stringify(await read(remoteEvent))).not.toContain(session.title)
      const useLocal = applicationMenuItems(remoteWindow).find(item => item.label === en.remoteLocalMenu)!
      ;(useLocal as { click: () => void }).click()
      await publish(remoteEvent, { revision: 2, sessions: [session], pendingApprovals: 3, pendingQuestions: 2 })
      await publish(localEvent, { revision: 1, sessions: [], pendingApprovals: 1, pendingQuestions: 0 })
      expect(await read(remoteEvent)).toMatchObject({ entries: [
        { id: '', pendingApprovals: 1 }, { id: 'fixture-host', pendingApprovals: 3, pendingQuestions: 2 },
      ] })
      const unavailable = { name: 'HarnessError', code: 'DESKTOP_HOST_NAVIGATION_UNAVAILABLE', message: en.remoteSwitchFailed }
      for (const args of [['unknown-host', session.id], ['fixture-host', 'stale-session'], ['fixture-host', null]]) {
        await expect(Promise.resolve().then(() => open(localEvent, ...args))).rejects.toMatchObject(unavailable)
      }
      const select = harness.handlers.get(DESKTOP_IPC.selectHost)!
      for (const id of ['unknown-host', null]) {
        await expect(Promise.resolve().then(() => select(localEvent, id))).rejects.toMatchObject(unavailable)
      }
      expect(remoteSender.send).not.toHaveBeenCalledWith(DESKTOP_IPC.openOwnedSession, session.id)
      expect(await read(localEvent)).toMatchObject({ selected: '' })
      await open(localEvent, 'fixture-host', session.id)
      expect(remoteSender.send).toHaveBeenCalledWith(DESKTOP_IPC.openOwnedSession, session.id)
      expect(await read(remoteEvent)).toMatchObject({ publicationRevision: 2 })
      await harness.handlers.get(DESKTOP_IPC.boot)!(remoteEvent)
      const reloading = await read(remoteEvent) as { publicationRevision: number; entries: object[] }
      expect(reloading.publicationRevision).toBe(-1)
      expect(reloading.entries[1]).not.toHaveProperty('pendingApprovals')
      expect(reloading.entries[0]).toMatchObject({ pendingApprovals: 1 })
      await publish(remoteEvent, { revision: 0, sessions: [session], pendingApprovals: 4, pendingQuestions: 0 })
      expect(await read(localEvent)).toMatchObject({ publicationRevision: 1, entries: [
        { id: '' }, { id: 'fixture-host', pendingApprovals: 4 },
      ] })
    }

    if (outcome === 'install') {
      const host = harness.hosts[0]!
      harness.dialog.showMessageBox.mockResolvedValueOnce({ response: 0 })
      const preparing = harness.prepareUpdate()
      await host.stopping.promise
      expect(remoteWindow.isDestroyed()).toBe(false)
      host.exited.resolve()
      await expect(preparing).resolves.toBe(true)
    } else {
      const command = outcome === 'crashed' ? en.remoteLocalMenu : en.remoteDisconnectMenu
      const localMenu = applicationMenuItems(remoteWindow).find(item => item.label === command)!
      ;(localMenu as { click: () => void }).click()
    }
    if (outcome === 'crashed') {
      expect(remoteWindow.isDestroyed()).toBe(false)
      remoteWindow.webContents.emit('render-process-gone', {}, { reason: 'crashed' })
    }
    await vi.waitFor(() => { expect(remoteWindow.isDestroyed()).toBe(true) })
    expect(harness.windows[0]!.isDestroyed()).toBe(false)
    const remoteProtocol = remoteCarrier.protocol.handle.mock.calls[0]![1]
    expect((await remoteProtocol(appRequest)).status).toBe(503)
    expect(send.mock.calls.at(-1)?.[1]).toMatchObject({ method: 'DELETE' })
    expect(remoteCarrier.protocol.unhandle).toHaveBeenCalledWith('dsh-app')
    expect(remoteCarrier.closeAllConnections).toHaveBeenCalledOnce()
    await vi.waitFor(() => { expect(remoteCarrier.clearStorageData).toHaveBeenCalledOnce() })
    if (outcome === 503) await vi.waitFor(() => {
      expect(harness.dialog.showMessageBox).toHaveBeenCalledWith(expect.objectContaining({
        message: en.remoteDisconnectUnconfirmed,
      }))
    })
  })

  it('opens the same Session ID on two Hosts and revokes only the affected background view', async () => {
    await readyForUpdate()
    const local = harness.windows[0]!
    await local.shown.promise
    const carriers = [makeRemoteCarrier(), makeRemoteCarrier()]
    for (const carrier of carriers) fromPartition.mockReturnValueOnce(carrier)
    const event = (view: typeof local) => ({ sender: view.webContents, senderFrame: view.webContents.mainFrame })
    const hosts = ['first-host', 'second-host']
    const sessionId = 'same-session-id'
    const projectId = 'same-project-id'
    const start = harness.handlers.get(DESKTOP_IPC.startHostSession)!
    const send = vi.fn<typeof fetch>()
    for (const id of hosts) {
      send.mockResolvedValueOnce(new Response(null, { status: 204, headers: {
        'ocean-device-protocol': '1', 'ocean-device-host': id, 'ocean-device-epoch': 'launch',
        'set-cookie': `__Host-ocean-device=${id}-login; Secure; HttpOnly`,
      } })).mockResolvedValueOnce(Response.json([{ kind: 'global', name: '__OCEAN_BOOT__', value: { release: { version: '1.2.3' } } }]))
    }
    send.mockResolvedValueOnce(new Response(null, { status: 204 }))
    vi.stubGlobal('fetch', send)
    const runMenu = (label: string, active?: (typeof harness.views)[number]): void => {
      const item = applicationMenuItems(active).find(candidate => candidate.label === label)!
      ;(item as { click: () => void }).click()
    }
    const views: (typeof harness.views)[number][] = []
    for (const id of hosts) {
      runMenu(en.remoteConnectMenu, views.at(-1))
      const dialog = harness.windows.at(-1)!
      expect(await harness.handlers.get(DESKTOP_IPC.remoteConnect)!(event(dialog),
        `https://${id}.example/`, 'fixture-token', false)).toEqual({ kind: 'connected', persistence: 'skipped' })
      const view = harness.views.at(-1)!
      views.push(view)
      await harness.handlers.get(DESKTOP_IPC.publishHostSessions)!(event(view), {
        revision: 1, sessions: [{ id: sessionId, title: id }], pendingApprovals: 0, pendingQuestions: 0,
        projects: [{ id: projectId, title: `Project ${id}` }],
      })
    }
    const [first, second] = [views[0]!, views[1]!]
    const read = harness.handlers.get(DESKTOP_IPC.hostSelection)!
    const localProjects = [{ id: projectId, title: 'Project local' }]
    await harness.handlers.get(DESKTOP_IPC.publishHostSessions)!(event(local), {
      revision: 1, sessions: [], projects: localProjects, pendingApprovals: 0, pendingQuestions: 0,
    })
    expect(JSON.stringify(await read(event(second)))).not.toContain('Project ')
    expect(await read(event(local))).toMatchObject({ entries: [
      { id: '', projects: localProjects }, ...hosts.map(id => ({ id, projects: [{ id: projectId, title: `Project ${id}` }] })),
    ] })
    expect(() => start(event(second), hosts[0], projectId)).toThrow(en.remoteSwitchFailed)
    const prompt = { requestId: 'same-request-id', mode: 'queue', draft: '{"text":"original","references":[]}',
      content: [{ type: 'text', text: 'original' }] }
    await harness.handlers.get(DESKTOP_IPC.pendingPromptPut)!(event(first), sessionId, prompt)
    const pending = harness.handlers.get(DESKTOP_IPC.pendingPromptList)!
    expect(await pending(event(first), sessionId)).toEqual([prompt])
    expect(await pending(event(second), sessionId)).toEqual([])
    expect(() => pending({ sender: second.webContents, senderFrame: first.webContents.mainFrame }, sessionId)).toThrow('unowned renderer')
    expect(first.isDestroyed()).toBe(false)
    expect(second.isVisible()).toBe(true)
    runMenu(en.remoteLocalMenu, second)
    expect(() => start(event(local), hosts[0], 'stale')).toThrow(en.remoteSwitchFailed)
    expect(() => start(event(local), hosts[0], null)).toThrow(en.remoteSwitchFailed)
    expect(await read(event(local))).toMatchObject({ selected: '' })
    await start(event(local), '', projectId)
    expect(local.webContents.send).toHaveBeenCalledWith(DESKTOP_IPC.startOwnedSession, projectId)
    expect(first.webContents.send).not.toHaveBeenCalledWith(DESKTOP_IPC.startOwnedSession, projectId)
    await start(event(local), hosts[0], projectId)
    expect(first.webContents.send).toHaveBeenCalledWith(DESKTOP_IPC.startOwnedSession, projectId)
    expect(second.webContents.send).not.toHaveBeenCalledWith(DESKTOP_IPC.startOwnedSession, projectId)
    runMenu(en.remoteLocalMenu, first)
    await harness.handlers.get(DESKTOP_IPC.openHostSession)!(event(local), hosts[0], sessionId)
    expect(first.webContents.send).toHaveBeenCalledWith(DESKTOP_IPC.openOwnedSession, sessionId)
    expect(second.webContents.send).not.toHaveBeenCalledWith(DESKTOP_IPC.openOwnedSession, sessionId)
    const rejected = carriers[1]!.webRequest.onHeadersReceived.mock.calls[0]![1] as (
      details: object, callback: (result: unknown) => void,
    ) => void
    rejected({ statusCode: 401, webContentsId: second.webContents.id, resourceType: 'webSocket',
      url: 'wss://second-host.example/api/remote.mux' }, vi.fn())
    await vi.waitFor(() => { expect(carriers[1]!.clearStorageData).toHaveBeenCalledOnce() })
    expect(second.isDestroyed()).toBe(true)
    expect(first.isVisible()).toBe(true)
    expect(first.isDestroyed()).toBe(false)
    expect(carriers[0]!.clearStorageData).not.toHaveBeenCalled()
    expect(send.mock.lastCall?.[0]).toEqual(new URL('https://second-host.example/connect'))
    expect(send.mock.lastCall?.[1]).toMatchObject({ method: 'DELETE' })
    const firstEvent = event(first)
    await expect(Promise.resolve().then(() => harness.handlers.get(DESKTOP_IPC.selectHost)!(firstEvent, hosts[1])))
      .rejects.toMatchObject({ name: 'HarnessError', code: 'DESKTOP_HOST_NAVIGATION_UNAVAILABLE' })
    expect(first.isVisible()).toBe(true)
  })

  it.each(['connecting', 'mandatory'] as const)('rejects Host navigation while %s without switching or opening a Session', async (blocker) => {
    const pending = Promise.withResolvers<Response>()
    const policy = Promise.withResolvers<Response>()
    if (blocker === 'mandatory') {
      harness.embeddedPolicy = { origin: 'https://policy.example.com', allowedPageOrigins: ['https://downloads.example.com'] }
    }
    const send = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
      const url = input instanceof URL ? input : new URL(typeof input === 'string' ? input : input.url)
      if (url.hostname === 'policy.example.com') return policy.promise
      if (url.hostname === 'pending.example') return pending.promise
      if (init?.method === 'DELETE') return new Response(null, { status: 204 })
      if (url.pathname === '/connect') return new Response(null, { status: 204, headers: {
        'ocean-device-protocol': '1', 'ocean-device-host': 'fixture-host', 'ocean-device-epoch': 'fixture-epoch',
        'set-cookie': '__Host-ocean-device=fixture-login; Secure; HttpOnly',
      } })
      return Response.json([{ kind: 'global', name: '__OCEAN_BOOT__', value: { release: { version: '1.2.3' } } }])
    })
    vi.stubGlobal('fetch', send)
    await readyForUpdate()
    const local = harness.windows[0]!
    await local.shown.promise
    const localEvent = { sender: local.webContents, senderFrame: local.webContents.mainFrame }
    const connect = harness.handlers.get(DESKTOP_IPC.remoteConnect)!
    const openDialog = (): (typeof harness.windows)[number] => {
      const menu = applicationMenuItems().find(item => item.label === en.remoteConnectMenu)!
      ;(menu as { click: () => void }).click()
      return harness.windows.at(-1)!
    }
    const dialog = openDialog()
    expect(await connect({ sender: dialog.webContents, senderFrame: dialog.webContents.mainFrame },
      'https://fixture.example/', 'fixture-token', false)).toMatchObject({ kind: 'connected' })
    const remote = harness.views.at(-1)!
    const remoteEvent = { sender: remote.webContents, senderFrame: remote.webContents.mainFrame }
    await harness.handlers.get(DESKTOP_IPC.publishHostSessions)!(remoteEvent,
      { revision: 1, sessions: [{ id: 'session-id', title: 'Private title' }], pendingApprovals: 0, pendingQuestions: 0 })
    await harness.handlers.get(DESKTOP_IPC.selectHost)!(remoteEvent, '')
    let connection: unknown
    if (blocker === 'connecting') {
      const next = openDialog()
      connection = connect({ sender: next.webContents, senderFrame: next.webContents.mainFrame },
        'https://pending.example/', 'fixture-token', false)
    } else {
      policy.resolve(Response.json({ code: 40005, data: { show_content: { title: 'Update', detail: 'Required' },
        desktop_app_link: 'https://downloads.example.com/' } }))
      await harness.policyBlocked.promise
    }
    try {
      for (const [channel, args] of [
        [DESKTOP_IPC.selectHost, ['fixture-host']], [DESKTOP_IPC.selectHost, ['']],
        [DESKTOP_IPC.openHostSession, ['fixture-host', 'session-id']],
      ] as const) {
        await expect(Promise.resolve().then(() => harness.handlers.get(channel)!(localEvent, ...args)))
          .rejects.toMatchObject({ name: 'HarnessError', code: 'DESKTOP_HOST_NAVIGATION_UNAVAILABLE', message: en.remoteSwitchFailed })
      }
      expect(remote.isVisible()).toBe(false)
      expect(remote.webContents.send).not.toHaveBeenCalledWith(DESKTOP_IPC.openOwnedSession, 'session-id')
      expect(await harness.handlers.get(DESKTOP_IPC.hostSelection)!(localEvent)).toMatchObject({ selected: '' })
    } finally {
      pending.resolve(new Response(null, { status: 401 }))
      await connection
    }
  })

  it('aborts an in-flight remote login when its connection dialog closes and permits another attempt', async () => {
    await readyForUpdate()
    const local = harness.windows[0]!
    await local.shown.promise
    const started = Promise.withResolvers<AbortSignal>()
    const send = vi.fn<typeof fetch>().mockImplementationOnce((_input, options) => new Promise((_resolve, reject) => {
      const signal = options?.signal
      if (signal === undefined || signal === null) throw new Error('The login must carry its cancellation signal')
      signal.addEventListener('abort', () => { reject(new DOMException('Login cancelled', 'AbortError')) }, { once: true })
      started.resolve(signal)
    })).mockResolvedValueOnce(new Response(null, { status: 401 }))
    vi.stubGlobal('fetch', send)
    const connect = harness.handlers.get(DESKTOP_IPC.remoteConnect)!
    const menu = applicationMenuItems().find(item => item.label === en.remoteConnectMenu)!
    ;(menu as { click: () => void }).click()
    const dialog = harness.windows.at(-1)!
    const pending = connect({ sender: dialog.webContents, senderFrame: dialog.webContents.mainFrame },
      'https://ocean.example/', 'fixture-token', false)
    const signal = await started.promise
    expect(signal.aborted).toBe(false)
    dialog.destroy()
    expect(signal.aborted).toBe(true)
    await expect(pending).resolves.toEqual({ kind: 'failed', code: 'DESKTOP_REMOTE_CANCELLED', message: en.remoteSwitchFailed })
    expect(harness.views).toHaveLength(0)
    expect(local.isDestroyed()).toBe(false)
    const retryMenu = applicationMenuItems().find(item => item.label === en.remoteConnectMenu)!
    ;(retryMenu as { click: () => void }).click()
    const next = harness.windows.at(-1)!
    expect(next).not.toBe(dialog)
    await expect(connect({ sender: next.webContents, senderFrame: next.webContents.mainFrame },
      'https://ocean.example/', 'fixture-retry-token', false)).resolves.toMatchObject({ kind: 'failed', code: 'DEVICE_AUTH_REJECTED' })
    expect(send).toHaveBeenCalledTimes(2)
  })

  it('signs in to a saved machine through the first route that answers as that machine', async () => {
    vi.spyOn(harness.safeStorage, 'isEncryptionAvailable').mockReturnValue(true)
    const store = new RemoteConnectionStore(harness.app.getPath('userData'), harness.safeStorage)
    await store.save({ address: 'https://lan.example/', hostId: 'machine', token: 'saved-token' })
    await store.save({ address: 'https://tail.example/', hostId: 'machine', token: 'saved-token' })
    const identity = { 'ocean-device-protocol': '1', 'ocean-device-host': 'machine', 'ocean-device-epoch': 'launch' }
    const send = vi.fn<typeof fetch>(async (input) => {
      const url = input instanceof URL ? input : new URL(typeof input === 'string' ? input : input.url)
      // The LAN route is out of reach, as it is away from that network.
      if (url.hostname === 'lan.example') throw new TypeError('fetch failed')
      if (url.pathname === '/connect') {
        return new Response(null, { status: 204, headers: { ...identity, 'set-cookie': '__Host-ocean-device=login; Secure; HttpOnly' } })
      }
      return Response.json([{ kind: 'global', name: '__OCEAN_BOOT__', value: { release: { version: '1.2.3' } } }])
    })
    vi.stubGlobal('fetch', send)
    await readyForUpdate()
    await harness.windows[0]!.shown.promise
    const menu = applicationMenuItems().find(item => item.label === en.remoteConnectMenu)!
    ;(menu as { click: () => void }).click()
    const dialog = harness.windows.at(-1)!
    expect(await harness.handlers.get(DESKTOP_IPC.remoteConnect)!(
      { sender: dialog.webContents, senderFrame: dialog.webContents.mainFrame }, 'https://lan.example/', '', false,
    )).toEqual({ kind: 'connected', persistence: 'skipped' })
    const requests = send.mock.calls.map(([input, init]) => {
      const url = input instanceof URL ? input : new URL(typeof input === 'string' ? input : input.url)
      return `${init?.method ?? 'GET'} ${url.href}`
    })
    expect(requests).toEqual([
      'HEAD https://lan.example/connect', 'HEAD https://tail.example/connect',
      'HEAD https://tail.example/connect', 'POST https://tail.example/connect', 'GET https://tail.example/connect/bootstrap',
    ])
    expect(harness.views.at(-1)!.isVisible()).toBe(true)
  })

  it('signs in to a saved machine with one route without probing it first', async () => {
    vi.spyOn(harness.safeStorage, 'isEncryptionAvailable').mockReturnValue(true)
    const store = new RemoteConnectionStore(harness.app.getPath('userData'), harness.safeStorage)
    await store.save({ address: 'https://only.example/', hostId: 'machine', token: 'saved-token' })
    const identity = { 'ocean-device-protocol': '1', 'ocean-device-host': 'machine', 'ocean-device-epoch': 'launch' }
    const send = vi.fn<typeof fetch>(async (input) => {
      const url = input instanceof URL ? input : new URL(typeof input === 'string' ? input : input.url)
      if (url.pathname === '/connect') {
        return new Response(null, { status: 204, headers: { ...identity, 'set-cookie': '__Host-ocean-device=login; Secure; HttpOnly' } })
      }
      return Response.json([{ kind: 'global', name: '__OCEAN_BOOT__', value: { release: { version: '1.2.3' } } }])
    })
    vi.stubGlobal('fetch', send)
    await readyForUpdate()
    await harness.windows[0]!.shown.promise
    const menu = applicationMenuItems().find(item => item.label === en.remoteConnectMenu)!
    ;(menu as { click: () => void }).click()
    const dialog = harness.windows.at(-1)!
    expect(await harness.handlers.get(DESKTOP_IPC.remoteConnect)!(
      { sender: dialog.webContents, senderFrame: dialog.webContents.mainFrame }, 'https://only.example/', '', false,
    )).toEqual({ kind: 'connected', persistence: 'skipped' })
    const methods = send.mock.calls.map(([, init]) => init?.method ?? 'GET')
    expect(methods).toEqual(['HEAD', 'POST', 'GET'])
  })

  type RemoteView = (typeof harness.views)[number]

  /** Open a saved machine through its LAN route, with a second route left for a switch. */
  async function openMachineThroughLan(): Promise<{
    view: RemoteView
    send: Mock<typeof fetch>
    carrier: ReturnType<typeof makeRemoteCarrier>
    reachLan: (reachable: boolean) => void
  }> {
    vi.spyOn(harness.safeStorage, 'isEncryptionAvailable').mockReturnValue(true)
    const store = new RemoteConnectionStore(harness.app.getPath('userData'), harness.safeStorage)
    await store.save({ address: 'https://lan.example/', hostId: 'machine', token: 'saved-token' })
    await store.save({ address: 'https://tail.example/', hostId: 'machine', token: 'saved-token' })
    const identity = { 'ocean-device-protocol': '1', 'ocean-device-host': 'machine', 'ocean-device-epoch': 'launch' }
    let lanReachable = true
    const send = vi.fn<typeof fetch>(async (input) => {
      const url = input instanceof URL ? input : new URL(typeof input === 'string' ? input : input.url)
      if (url.hostname === 'lan.example' && !lanReachable) throw new TypeError('fetch failed')
      if (url.pathname === '/connect') {
        return new Response(null, { status: 204, headers: { ...identity, 'set-cookie': '__Host-ocean-device=login; Secure; HttpOnly' } })
      }
      return Response.json([{ kind: 'global', name: '__OCEAN_BOOT__', value: { release: { version: '1.2.3' } } }])
    })
    const carrier = makeRemoteCarrier()
    fromPartition.mockReturnValueOnce(carrier)
    vi.stubGlobal('fetch', send)
    await readyForUpdate()
    await harness.windows[0]!.shown.promise
    const menu = applicationMenuItems().find(item => item.label === en.remoteConnectMenu)!
    ;(menu as { click: () => void }).click()
    const dialog = harness.windows.at(-1)!
    expect(await harness.handlers.get(DESKTOP_IPC.remoteConnect)!(
      { sender: dialog.webContents, senderFrame: dialog.webContents.mainFrame }, 'https://lan.example/', '', false,
    )).toEqual({ kind: 'connected', persistence: 'skipped' })
    const view = harness.views.at(-1)!
    view.webContents.send.mockClear()
    send.mockClear()
    return { view, send, carrier, reachLan: (reachable: boolean): void => { lanReachable = reachable } }
  }

  /** Deliver the page's report that it lost its Host. */
  function reportLostHost(view: { webContents: RemoteView['webContents'] }): void {
    const listener = harness.ipcOn.mock.calls.find(([channel]) => channel === DESKTOP_IPC.connectionLost)![1]
    listener({ sender: view.webContents, senderFrame: view.webContents.mainFrame })
  }

  const requestsOf = (send: Mock<typeof fetch>): string[] => send.mock.calls.map(([input, init]) => {
    const url = input instanceof URL ? input : new URL(typeof input === 'string' ? input : input.url)
    return `${init?.method ?? 'GET'} ${url.href}`
  })

  it('moves an open connection to another route of its machine when its page reports a lost Host', async () => {
    const { view, send, carrier, reachLan } = await openMachineThroughLan()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    reachLan(false)
    reportLostHost(view)
    await vi.waitFor(() => { expect(view.webContents.send).toHaveBeenCalledWith(DESKTOP_IPC.routeChanged, { streamBaseUrl: 'https://tail.example/' }) })
    await vi.waitFor(() => { expect(requestsOf(send).at(-1)).toBe('DELETE https://lan.example/connect') })
    expect(requestsOf(send)).toEqual([
      'HEAD https://lan.example/connect', 'HEAD https://tail.example/connect',
      'HEAD https://tail.example/connect', 'POST https://tail.example/connect', 'GET https://tail.example/connect/bootstrap',
      'DELETE https://lan.example/connect',
    ])
    // The refused-sign-in watch follows the route the page now dials, and the window names it.
    expect(carrier.webRequest.onHeadersReceived.mock.calls.at(-1)![0]).toEqual({ urls: ['wss://tail.example/api/remote.mux'] })
    expect(harness.windows[0]!.setTitle).toHaveBeenLastCalledWith('Ocean — tail.example')
    expect(view.isDestroyed()).toBe(false)
    // An unreachable route keeps its login until the Host expires it; that is reported, not raised.
    expect(warn.mock.calls.filter(([message]) => message === 'ocean desktop: the login on the previous route of a switched Host was not closed'))
      .toHaveLength(1)
  })

  it('keeps the route and tells the page nothing when no other route of the machine answers', async () => {
    const { view, send, reachLan } = await openMachineThroughLan()
    reachLan(false)
    send.mockImplementation(async () => { throw new TypeError('fetch failed') })
    reportLostHost(view)
    await vi.waitFor(() => { expect(send).toHaveBeenCalledTimes(2) })
    expect(requestsOf(send)).toEqual(['HEAD https://lan.example/connect', 'HEAD https://tail.example/connect'])
    expect(view.webContents.send).not.toHaveBeenCalledWith(DESKTOP_IPC.routeChanged, expect.anything())
    expect(harness.windows[0]!.setTitle).toHaveBeenLastCalledWith('Ocean — lan.example')
  })

  it('attempts one switch for repeated reports of a lost Host', async () => {
    const gate = Promise.withResolvers<Response>()
    const { view, send, reachLan } = await openMachineThroughLan()
    reachLan(false)
    const identity = { 'ocean-device-protocol': '1', 'ocean-device-host': 'machine', 'ocean-device-epoch': 'launch' }
    send.mockImplementation((input) => {
      const url = input instanceof URL ? input : new URL(typeof input === 'string' ? input : input.url)
      if (url.hostname === 'lan.example') throw new TypeError('fetch failed')
      return url.pathname === '/connect'
        ? Promise.resolve(new Response(null, { status: 204, headers: { ...identity, 'set-cookie': '__Host-ocean-device=login; Secure; HttpOnly' } }))
        : gate.promise
    })
    reportLostHost(view)
    await vi.waitFor(() => { expect(send).toHaveBeenCalledTimes(5) })
    reportLostHost(view)
    gate.resolve(Response.json([{ kind: 'global', name: '__OCEAN_BOOT__', value: { release: { version: '1.2.3' } } }]))
    await vi.waitFor(() => { expect(view.webContents.send).toHaveBeenCalledWith(DESKTOP_IPC.routeChanged, { streamBaseUrl: 'https://tail.example/' }) })
    expect(requestsOf(send).filter(request => request.startsWith('HEAD'))).toHaveLength(3)
  })

  it('does nothing for a lost Host report from a connection whose token is not saved', async () => {
    await readyForUpdate()
    await harness.windows[0]!.shown.promise
    const menu = applicationMenuItems().find(item => item.label === en.remoteConnectMenu)!
    ;(menu as { click: () => void }).click()
    const dialog = harness.windows.at(-1)!
    const identity = { 'ocean-device-protocol': '1', 'ocean-device-host': 'machine', 'ocean-device-epoch': 'launch' }
    const send = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 204, headers: { ...identity, 'set-cookie': '__Host-ocean-device=login; Secure; HttpOnly' } }))
      .mockResolvedValueOnce(Response.json([{ kind: 'global', name: '__OCEAN_BOOT__', value: { release: { version: '1.2.3' } } }]))
    vi.stubGlobal('fetch', send)
    expect(await harness.handlers.get(DESKTOP_IPC.remoteConnect)!(
      { sender: dialog.webContents, senderFrame: dialog.webContents.mainFrame }, 'https://unsaved.example/', 'fixture-token', false,
    )).toEqual({ kind: 'connected', persistence: 'skipped' })
    const view = harness.views.at(-1)!
    send.mockClear()
    reportLostHost(view)
    reportLostHost(harness.windows[0]!)
    await Promise.resolve()
    expect(send).not.toHaveBeenCalled()
    expect(view.webContents.send).not.toHaveBeenCalledWith(DESKTOP_IPC.routeChanged, expect.anything())
  })

  /** Write the Desktop settings document before the application starts. */
  function configureLocalHost(startAtLaunch: boolean): void {
    const directory = join(harness.app.getPath('userData'), 'desktop')
    mkdirSync(directory, { recursive: true })
    writeFileSync(join(directory, 'settings.json'), JSON.stringify({
      updates: { allowTestAuthPopupWindow: false }, localHost: { startAtLaunch },
    }))
  }

  /** Start the application the way a launch does. The update gate opens only with a local Host, so none is awaited. */
  async function readyWithoutLocalHost(): Promise<void> {
    await import('../src/main.ts')
    await vi.waitFor(() => { expect(harness.windows[0]?.isVisible()).toBe(true) })
  }

  const FORM = 'dsh-app://shell/remote-connection.html'
  const mainEvent = () => ({ sender: harness.windows[0]!.webContents, senderFrame: harness.windows[0]!.webContents.mainFrame })
  /** Call an IPC handler as the application page would; without a local Host only a connected Host has one. */
  const asApplicationPage = <T>(call: () => T): T => {
    const frame = harness.windows[0]!.webContents.mainFrame
    const shown = frame.url
    frame.url = 'dsh-app://app/'
    try { return call() } finally { frame.url = shown }
  }
  /** The application menu as a page of the application requests it. */
  const remoteOnlyMenu = (): MenuItemConstructorOptions[] => {
    asApplicationPage(() => {
      const owner = harness.windows[0]!
      const event = { sender: owner.webContents, senderFrame: owner.webContents.mainFrame }
      harness.handlers.get(DESKTOP_IPC.windowsMenu)!(event, 'application', 0, 0)
    })
    return harness.menu.mock.lastCall![0]
  }
  const menuItem = (label: string): { checked?: boolean; click: () => void } | undefined =>
    remoteOnlyMenu().find(item => item.label === label) as { checked?: boolean; click: () => void } | undefined

  it('starts without a local Host and shows the connection form as the window', async () => {
    configureLocalHost(false)
    await readyWithoutLocalHost()
    expect(harness.hosts).toHaveLength(0)
    expect(harness.windows).toHaveLength(1)
    expect(harness.windows[0]!.urls).toEqual([FORM])
    // Nothing in the menu leads to a local workspace; the preference is a checkbox that applies to the next launch.
    expect(menuItem(en.remoteLocalMenu)).toBeUndefined()
    expect(menuItem(en.remoteLocalHostLaunchMenu)).toMatchObject({ checked: false })
    expect(await asApplicationPage(() => harness.handlers.get(DESKTOP_IPC.hostSelection)!(mainEvent()))).toMatchObject({ entries: [] })
    await expect(Promise.resolve().then(() => asApplicationPage(() => harness.handlers.get(DESKTOP_IPC.selectHost)!(mainEvent(), ''))))
      .rejects.toMatchObject({ code: 'DESKTOP_HOST_NAVIGATION_UNAVAILABLE' })
    // The form's own Close gives it a fresh form instead of a window it cannot close.
    await harness.handlers.get(DESKTOP_IPC.remoteClose)!(mainEvent())
    await vi.waitFor(() => { expect(harness.windows[0]!.urls).toEqual([FORM, FORM]) })
  })

  it('signs in to the most recent saved machine at start over the form', async () => {
    configureLocalHost(false)
    vi.spyOn(harness.safeStorage, 'isEncryptionAvailable').mockReturnValue(true)
    const store = new RemoteConnectionStore(harness.app.getPath('userData'), harness.safeStorage)
    await store.save({ address: 'https://machine.example/', hostId: 'machine', token: 'saved-token' })
    const identity = { 'ocean-device-protocol': '1', 'ocean-device-host': 'machine', 'ocean-device-epoch': 'launch' }
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input) => {
      const url = input instanceof URL ? input : new URL(typeof input === 'string' ? input : input.url)
      if (url.pathname === '/connect') {
        return new Response(null, { status: 204, headers: { ...identity, 'set-cookie': '__Host-ocean-device=login; Secure; HttpOnly' } })
      }
      return Response.json([{ kind: 'global', name: '__OCEAN_BOOT__', value: { release: { version: '1.2.3' } } }])
    }))
    await readyWithoutLocalHost()
    await vi.waitFor(() => { expect(harness.views.at(-1)?.isVisible()).toBe(true) })
    expect(harness.hosts).toHaveLength(0)
    expect(harness.windows).toHaveLength(1)
    expect(harness.windows[0]!.isDestroyed()).toBe(false)
    expect(harness.windows[0]!.urls).toEqual([FORM])
    expect(harness.windows[0]!.setTitle).toHaveBeenLastCalledWith('Ocean — machine.example')
    const view = harness.views.at(-1)!
    expect(await harness.handlers.get(DESKTOP_IPC.hostSelection)!({ sender: view.webContents, senderFrame: view.webContents.mainFrame }))
      .toMatchObject({ selected: 'machine', entries: [{ id: 'machine' }] })
  })

  it('saves the launch preference from the menu checkbox and names when it applies', async () => {
    configureLocalHost(false)
    await readyWithoutLocalHost()
    const read = (): unknown => JSON.parse(readFileSync(join(harness.app.getPath('userData'), 'desktop', 'settings.json'), 'utf8'))
    expect(read()).toMatchObject({ localHost: { startAtLaunch: false }, updates: { allowTestAuthPopupWindow: false } })
    menuItem(en.remoteLocalHostLaunchMenu)!.click()
    await vi.waitFor(() => { expect(menuItem(en.remoteLocalHostLaunchMenu)).toMatchObject({ checked: true }) })
    expect(read()).toMatchObject({ localHost: { startAtLaunch: true }, updates: { allowTestAuthPopupWindow: false } })
    // The running application keeps the mode it started in.
    expect(harness.hosts).toHaveLength(0)
    const shown = harness.dialog.showMessageBox.mock.calls.flat() as ({ message?: string } | undefined)[]
    expect(shown.some(argument => argument?.message === en.remoteLocalHostLaunchNote)).toBe(true)
  })

  it('returns to the connection form when the last remote Host is disconnected', async () => {
    configureLocalHost(false)
    await readyWithoutLocalHost()
    const carrier = makeRemoteCarrier()
    fromPartition.mockReturnValueOnce(carrier)
    const identity = { 'ocean-device-protocol': '1', 'ocean-device-host': 'machine', 'ocean-device-epoch': 'launch' }
    vi.stubGlobal('fetch', vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, {
        status: 204, headers: { ...identity, 'set-cookie': '__Host-ocean-device=login; Secure; HttpOnly' },
      }))
      .mockResolvedValueOnce(Response.json([{ kind: 'global', name: '__OCEAN_BOOT__', value: { release: { version: '1.2.3' } } }]))
      .mockResolvedValue(new Response(null, { status: 204 })))
    expect(await harness.handlers.get(DESKTOP_IPC.remoteConnect)!(mainEvent(), 'https://machine.example/', 'fixture-token', false))
      .toEqual({ kind: 'connected', persistence: 'skipped' })
    const view = harness.views.at(-1)!
    expect(view.isVisible()).toBe(true)
    expect(harness.windows[0]!.setTitle).toHaveBeenLastCalledWith('Ocean — machine.example')
    const disconnect = applicationMenuItems(view).find(item => item.label === en.remoteDisconnectMenu) as { click: () => void }
    disconnect.click()
    await vi.waitFor(() => { expect(harness.windows[0]!.urls).toEqual([FORM, FORM]) })
    expect(view.isDestroyed()).toBe(true)
    expect(harness.windows[0]!.setTitle).toHaveBeenLastCalledWith(harness.app.name)
  })

  /** Whether this computer's loopback accepts a connection on the port. */
  const loopbackAccepts = (port: number): Promise<boolean> => new Promise((resolve) => {
    const socket = netConnect(port, '127.0.0.1')
    socket.on('connect', () => { socket.destroy(); resolve(true) })
    socket.on('error', () => { resolve(false) })
  })

  /** The forwarded-port lists the carrier sent to one window or view, in order. */
  function sentForwardedPorts(target: { webContents: { send: { mock: { calls: unknown[][] } } } }): unknown[] {
    return (target.webContents.send.mock.calls as [string, unknown][])
      .filter(([channel]) => channel === DESKTOP_IPC.forwardedPorts).map(([, ports]) => ports)
  }

  /** A loopback port that is free right now. */
  async function freePort(): Promise<number> {
    const probe = createNetServer()
    await new Promise<void>((resolve) => { probe.listen(0, '127.0.0.1', () => { resolve() }) })
    const port = (probe.address() as { port: number }).port
    await new Promise<void>((resolve) => { probe.close(() => { resolve() }) })
    return port
  }

  it('forwards the configured Host ports of the selected Host and stops them when it is left', async () => {
    const port = await freePort()
    vi.stubEnv('OCEAN_DESKTOP_FORWARD_PORTS', `${String(port)},${String(port)}`)
    const identity = { 'ocean-device-protocol': '1', 'ocean-device-host': 'machine', 'ocean-device-epoch': 'launch' }
    vi.stubGlobal('fetch', vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 204, headers: { ...identity, 'set-cookie': '__Host-ocean-device=login; Secure; HttpOnly' } }))
      .mockResolvedValueOnce(Response.json([{ kind: 'global', name: '__OCEAN_BOOT__', value: { release: { version: '1.2.3' } } }]))
      .mockResolvedValue(new Response(null, { status: 204 })))
    await readyForUpdate()
    await harness.windows[0]!.shown.promise
    expect(await loopbackAccepts(port)).toBe(false)
    const menu = applicationMenuItems().find(item => item.label === en.remoteConnectMenu)!
    ;(menu as { click: () => void }).click()
    const dialog = harness.windows.at(-1)!
    expect(await harness.handlers.get(DESKTOP_IPC.remoteConnect)!(
      { sender: dialog.webContents, senderFrame: dialog.webContents.mainFrame }, 'https://machine.example/', 'fixture-token', false,
    )).toEqual({ kind: 'connected', persistence: 'skipped' })
    const view = harness.views.at(-1)!
    await vi.waitFor(async () => { expect(await loopbackAccepts(port)).toBe(true) })
    // The page learns which loopback ports reach the Host, so the command palette can offer them.
    await vi.waitFor(() => { expect(sentForwardedPorts(view)).toEqual([[port]]) })
    // Leaving the Host for the local workspace ends its forwards.
    const useLocal = applicationMenuItems(view).find(item => item.label === en.remoteLocalMenu) as { click: () => void }
    useLocal.click()
    await vi.waitFor(async () => { expect(await loopbackAccepts(port)).toBe(false) })
    // The local page starts from its own empty list; the carrier also cleared the one it published last.
    expect([...sentForwardedPorts(harness.windows[0]!), ...sentForwardedPorts(view)]).toContainEqual([])
  })

  it('leaves no listener behind when the Host is left while another forward is still closing', async () => {
    const port = await freePort()
    vi.stubEnv('OCEAN_DESKTOP_FORWARD_PORTS', String(port))
    const machines = ['machine-one', 'machine-two']
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input) => {
      const url = input instanceof URL ? input : new URL(typeof input === 'string' ? input : input.url)
      if (url.pathname === '/connect') {
        const host = machines.shift()!
        return new Response(null, {
          status: 204,
          headers: {
            'ocean-device-protocol': '1', 'ocean-device-host': host, 'ocean-device-epoch': 'launch',
            'set-cookie': '__Host-ocean-device=login; Secure; HttpOnly',
          },
        })
      }
      return Response.json([{ kind: 'global', name: '__OCEAN_BOOT__', value: { release: { version: '1.2.3' } } }])
    }))
    await readyForUpdate()
    await harness.windows[0]!.shown.promise
    /** Open the connection form from the page on screen and sign in to one address; a successful sign-in closes the form. */
    const connect = async (page: (typeof harness.views)[number], address: string): Promise<unknown> => {
      ;(applicationMenuItems(page).find(item => item.label === en.remoteConnectMenu) as { click: () => void }).click()
      const dialog = harness.windows.at(-1)!
      return harness.handlers.get(DESKTOP_IPC.remoteConnect)!(
        { sender: dialog.webContents, senderFrame: dialog.webContents.mainFrame }, address, 'fixture-token', false,
      )
    }
    const first = harness.windows[0]!
    await vi.waitFor(() => { expect(first.urls).toEqual(['dsh-app://app/']) })
    ;(applicationMenuItems().find(item => item.label === en.remoteConnectMenu) as { click: () => void }).click()
    const dialog = harness.windows.at(-1)!
    expect(await harness.handlers.get(DESKTOP_IPC.remoteConnect)!(
      { sender: dialog.webContents, senderFrame: dialog.webContents.mainFrame }, 'https://first.example/', 'fixture-token', false,
    )).toEqual({ kind: 'connected', persistence: 'skipped' })
    await vi.waitFor(async () => { expect(await loopbackAccepts(port)).toBe(true) })
    // The second Host starts by closing the first Host's listener; leaving for the local Host lands inside that close.
    const firstView = harness.views.at(-1)!
    expect(await connect(firstView, 'https://second.example/')).toEqual({ kind: 'connected', persistence: 'skipped' })
    const second = harness.views.at(-1)!
    ;(applicationMenuItems(second).find(item => item.label === en.remoteLocalMenu) as { click: () => void }).click()
    await vi.waitFor(async () => { expect(await loopbackAccepts(port)).toBe(false) })
    await vi.advanceTimersByTimeAsync(500)
    expect(await loopbackAccepts(port)).toBe(false)
    const published = [...sentForwardedPorts(harness.windows[0]!), ...sentForwardedPorts(second)]
    expect(published.at(-1)).toEqual([])
  })

  describe('forgetting saved routes from successive connection windows', () => {
    const first = 'https://first.example/'
    const second = 'https://second.example/'
    const hostId = 'fixture-machine'
    const namespace = `remote:${hostId}`
    const sessionId = 'fixture-session'
    const draft = { value: 'a newer draft', revision: '81d2ffae-5cbd-41bf-bf15-0746c8b4ce33' }
    const prompt = { requestId: 'fixture-request', mode: 'queue', draft: 'the first draft',
      content: [{ type: 'text', text: 'the first draft' }] }
    const eventOf = (window: (typeof harness.windows)[number]) => ({
      sender: window.webContents, senderFrame: window.webContents.mainFrame,
    })

    async function setup() {
      vi.spyOn(harness.safeStorage, 'isEncryptionAvailable').mockReturnValue(true)
      await readyForUpdate()
      await harness.windows[0]!.shown.promise
      const userData = harness.app.getPath('userData')
      const store = new RemoteConnectionStore(userData, harness.safeStorage)
      const prompts = new DesktopPendingPrompts(userData, harness.safeStorage, () => true)
      await prompts.put(namespace, sessionId, prompt)
      await prompts.writeDraft(namespace, sessionId, draft.value, { revision: draft.revision })
      const open = async (view?: (typeof harness.views)[number]) => {
        ;(applicationMenuItems(view).find(item => item.label === en.remoteConnectMenu) as { click: () => void }).click()
        const window = harness.windows.at(-1)!
        await window.shown.promise
        return window
      }
      const close = (window: (typeof harness.windows)[number]) => harness.handlers.get(DESKTOP_IPC.remoteClose)!(eventOf(window))
      const forget = (window: (typeof harness.windows)[number], address: string) =>
        harness.handlers.get(DESKTOP_IPC.remoteForget)!(eventOf(window), address)
      const connect = (window: (typeof harness.windows)[number], address: string) =>
        harness.handlers.get(DESKTOP_IPC.remoteConnect)!(eventOf(window), address, 'fixture-token', true)
      return { store, prompts, open, close, forget, connect }
    }

    it('clears recovery data when two windows forget the last two routes', async () => {
      const { store, prompts, open, close, forget } = await setup()
      await store.save({ address: first, hostId, token: 'fixture-token' })
      await store.save({ address: second, hostId, token: 'fixture-token' })
      const firstWindow = await open()
      const forgettingFirst = forget(firstWindow, first)
      close(firstWindow)
      const secondWindow = await open()
      expect(secondWindow).not.toBe(firstWindow)
      const forgettingSecond = forget(secondWindow, second)

      expect(await Promise.all([forgettingFirst, forgettingSecond])).toEqual([
        { kind: 'forgotten', logout: 'confirmed' }, { kind: 'forgotten', logout: 'confirmed' },
      ])
      expect(await store.addresses()).toEqual([])
      expect(await prompts.list(namespace, sessionId)).toEqual([])
      expect(await prompts.readDraft(namespace, sessionId)).toBeNull()
    })

    it('keeps recovery data when the second window saves a new route during logout', async () => {
      const { store, prompts, open, close, forget, connect } = await setup()
      const logoutStarted = Promise.withResolvers<undefined>()
      const releaseLogout = Promise.withResolvers<undefined>()
      vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input, options) => {
        const url = input instanceof URL ? input : new URL(typeof input === 'string' ? input : input.url)
        if (url.pathname !== '/connect') {
          return Response.json([{ kind: 'global', name: '__OCEAN_BOOT__', value: { release: { version: '1.2.3' } } }])
        }
        if (options?.method === 'DELETE') {
          if (url.hostname === 'first.example') { logoutStarted.resolve(undefined); await releaseLogout.promise }
          return new Response(null, { status: 204 })
        }
        return new Response(null, { status: 204, headers: {
          'ocean-device-protocol': '1', 'ocean-device-host': hostId, 'ocean-device-epoch': 'launch',
          'set-cookie': '__Host-ocean-device=fixture-login; Secure; HttpOnly',
        } })
      }))
      await expect(Promise.resolve(connect(await open(), first))).resolves.toEqual({ kind: 'connected', persistence: 'saved' })
      const firstWindow = await open(harness.views.at(-1))
      const forgetting = forget(firstWindow, first)
      try {
        await logoutStarted.promise
        expect(await store.addresses()).toEqual([])
        close(firstWindow)
        const secondWindow = await open()
        expect(secondWindow).not.toBe(firstWindow)
        expect(await connect(secondWindow, second)).toEqual({ kind: 'connected', persistence: 'saved' })
        expect(await store.addresses()).toEqual([second])
      } finally {
        releaseLogout.resolve(undefined)
      }

      expect(await forgetting).toEqual({ kind: 'forgotten', logout: 'confirmed' })
      expect(await prompts.list(namespace, sessionId)).toEqual([prompt])
      expect(await prompts.readDraft(namespace, sessionId)).toEqual(draft)
    })

    it('keeps the re-added route connected when Forget resolves after the new login', async () => {
      const { store, prompts, open, close, forget, connect } = await setup()
      let logins = 0
      const secondBootstrap = Promise.withResolvers<undefined>()
      const loggedOut: (string | null)[] = []
      vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input, options) => {
        const url = input instanceof URL ? input : new URL(typeof input === 'string' ? input : input.url)
        if (url.pathname !== '/connect') {
          if (logins === 2) secondBootstrap.resolve(undefined)
          return Response.json([{ kind: 'global', name: '__OCEAN_BOOT__', value: { release: { version: '1.2.3' } } }])
        }
        if (options?.method === 'DELETE') {
          loggedOut.push(new Headers(options.headers).get('cookie'))
          return new Response(null, { status: 204 })
        }
        return new Response(null, { status: 204, headers: {
          'ocean-device-protocol': '1', 'ocean-device-host': hostId, 'ocean-device-epoch': 'launch',
          'set-cookie': `__Host-ocean-device=fixture-login-${String(++logins)}; Secure; HttpOnly`,
        } })
      }))
      expect(await connect(await open(), first)).toEqual({ kind: 'connected', persistence: 'saved' })
      const oldView = harness.views.at(-1)!
      const firstWindow = await open(oldView)
      const removing = Promise.withResolvers<undefined>()
      const release = Promise.withResolvers<undefined>()
      const remove = files.rm
      const path = join(harness.app.getPath('userData'), 'desktop', 'remote-connection.enc')
      vi.spyOn(files, 'rm').mockImplementation(async (file, options) => {
        if (file === path) {
          removing.resolve(undefined)
          await release.promise
        }
        return remove(file, options)
      })
      const forgetting = forget(firstWindow, first)
      let adding: Promise<unknown> | undefined
      try {
        await removing.promise
        close(firstWindow)
        const secondWindow = await open(oldView)
        expect(secondWindow).not.toBe(firstWindow)
        adding = Promise.resolve(connect(secondWindow, first))
        await secondBootstrap.promise
        await vi.advanceTimersByTimeAsync(0)
      } finally {
        release.resolve(undefined)
      }
      expect(await forgetting).toEqual({ kind: 'forgotten', logout: 'confirmed' })
      expect(await adding).toEqual({ kind: 'connected', persistence: 'saved' })
      expect(await store.addresses()).toEqual([first])
      expect(await prompts.readDraft(namespace, sessionId)).toEqual(draft)
      expect(oldView.isDestroyed()).toBe(true)
      expect(harness.views.at(-1)?.isVisible()).toBe(true)
      expect(loggedOut).toEqual(['__Host-ocean-device=fixture-login-1'])
    })

    it('retries failed recovery cleanup after the route removal has committed', async () => {
      const { store, prompts, open, forget } = await setup()
      await store.save({ address: first, hostId, token: 'fixture-token' })
      const window = await open()
      const remove = files.rm
      const failure = vi.spyOn(files, 'rm').mockImplementation(async (path, options) => {
        if (options?.recursive) throw new Error('temporary recovery cleanup failure')
        return remove(path, options)
      })
      expect(await forget(window, first)).toEqual({
        kind: 'failed', code: 'DESKTOP_REMOTE_STORAGE_REMOVE', message: en.remoteStorageFailed,
      })
      expect(await store.addresses()).toEqual([])
      expect(await prompts.list(namespace, sessionId)).toEqual([prompt])
      failure.mockRestore()

      expect(await forget(window, first)).toEqual({ kind: 'forgotten', logout: 'confirmed' })
      expect(await prompts.list(namespace, sessionId)).toEqual([])
      expect(await prompts.readDraft(namespace, sessionId)).toBeNull()
    })
  })

  it('keeps a connection live when encrypted token saving fails', async () => {
    await readyForUpdate()
    const local = harness.windows[0]!
    await local.shown.promise
    const send = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 204, headers: {
        'ocean-device-protocol': '1', 'ocean-device-host': 'saved-host', 'ocean-device-epoch': 'launch',
        'set-cookie': '__Host-ocean-device=fixture-login; Secure; HttpOnly',
      } })).mockResolvedValueOnce(Response.json([{ kind: 'global', name: '__OCEAN_BOOT__', value: { release: { version: '1.2.3' } } }]))
    vi.stubGlobal('fetch', send)
    const menu = applicationMenuItems().find(item => item.label === en.remoteConnectMenu)!
    ;(menu as { click: () => void }).click()
    const window = harness.windows.at(-1)!
    const event = { sender: window.webContents, senderFrame: window.webContents.mainFrame }
    expect(await harness.handlers.get(DESKTOP_IPC.remoteConnect)!(event, 'https://ocean.example/', 'fixture-token', true))
      .toEqual({ kind: 'connected', persistence: 'failed', message: en.remoteSaveFailed })
    expect(window.isDestroyed()).toBe(false)
    expect(harness.views.at(-1)!.isVisible()).toBe(true)
    expect(send).toHaveBeenCalledTimes(2)
    await harness.handlers.get(DESKTOP_IPC.remoteClose)!(event)
    expect(window.isDestroyed()).toBe(true)
    expect(harness.views.at(-1)!.isVisible()).toBe(true)
  })

  it('rejects foreign frames and malformed arguments before remote operations', async () => {
    await readyForUpdate()
    const local = harness.windows[0]!
    await local.shown.promise
    const menu = applicationMenuItems().find(item => item.label === en.remoteConnectMenu)!
    ;(menu as { click: () => void }).click()
    const window = harness.windows.at(-1)!
    const event = { sender: window.webContents, senderFrame: window.webContents.mainFrame }
    const send = vi.fn<typeof fetch>()
    vi.stubGlobal('fetch', send)
    for (const channel of [
      DESKTOP_IPC.remoteRelay, DESKTOP_IPC.remotePhone,
      DESKTOP_IPC.remoteQr,
      DESKTOP_IPC.remoteForm, DESKTOP_IPC.remoteConnect, DESKTOP_IPC.remoteForget, DESKTOP_IPC.remoteClose,
      DESKTOP_IPC.remoteDiscover, DESKTOP_IPC.remotePairPassword,
    ]) {
      const handle = harness.handlers.get(channel)!
      for (const invalid of [
        { sender: local.webContents, senderFrame: event.senderFrame },
        { sender: event.sender, senderFrame: { url: event.senderFrame.url } },
        { sender: event.sender, senderFrame: null },
      ]) {
        await expect(Promise.resolve().then(() => handle(invalid, 'https://ocean.example/', 'fixture-token', false)))
          .rejects.toThrow('Rejected remote connection command')
      }
    }
    for (const args of [[1, '', false], ['', null, false], ['', '', 'yes'], ['x'.repeat(2049), '', false], ['', 'x'.repeat(513), false]]) {
      expect(await harness.handlers.get(DESKTOP_IPC.remoteConnect)!(event, ...args)).toMatchObject({ kind: 'failed', code: 'DESKTOP_REMOTE_INVALID_INPUT' })
    }
    expect(send).not.toHaveBeenCalled()
    expect(harness.views).toHaveLength(0)
    for (const channel of [
      DESKTOP_IPC.hostSelection, DESKTOP_IPC.openDevices, DESKTOP_IPC.publishHostSessions,
      DESKTOP_IPC.selectHost, DESKTOP_IPC.openHostSession, DESKTOP_IPC.startHostSession,
    ]) {
      await expect(Promise.resolve().then(() => harness.handlers.get(channel)!(event, {}))).rejects.toThrow('rejected IPC')
    }
  })

  it('closes the connection dialog on its own dismissal request', async () => {
    await readyForUpdate()
    const local = harness.windows[0]!
    await local.shown.promise
    const menu = applicationMenuItems().find(item => item.label === en.remoteConnectMenu)!
    ;(menu as { click: () => void }).click()
    const dialog = harness.windows.at(-1)!
    expect(dialog.urls).toContain('dsh-app://shell/remote-connection.html')
    expect(dialog.isDestroyed()).toBe(false)
    await harness.handlers.get(DESKTOP_IPC.remoteClose)!({
      sender: dialog.webContents, senderFrame: dialog.webContents.mainFrame,
    })
    expect(dialog.isDestroyed()).toBe(true)
    expect(local.isDestroyed()).toBe(false)
  })

  describe('pairing links', () => {
    const grant = `${'a'.repeat(8)}-aaaa-4aaa-8aaa-${'a'.repeat(12)}.${'B'.repeat(43)}`
    const token = `${'c'.repeat(8)}-cccc-4ccc-8ccc-${'c'.repeat(12)}.${'D'.repeat(43)}`
    const identity = { 'ocean-device-protocol': '1', 'ocean-device-host': 'paired-host', 'ocean-device-epoch': 'epoch' }
    const link = `ocean://pair?host=${encodeURIComponent('https://ocean.example/mount')}&label=Phone#${grant}`

    /** Answer the pairing exchange, the pinned preflight, the login, and the bootstrap. */
    function stubPairingHost(requests: string[]): void {
      vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input, init) => {
        const url = input instanceof URL ? input : new URL(typeof input === 'string' ? input : input.url)
        const method = init?.method ?? 'GET'
        requests.push(`${method} ${url.pathname}`)
        if (url.pathname.endsWith('/connect/pair')) return Response.json({ id: 'device-id', token }, { headers: identity })
        if (url.pathname.endsWith('/connect') && method === 'HEAD') return new Response(null, { status: 204, headers: identity })
        if (url.pathname.endsWith('/connect') && method === 'POST') {
          return new Response(null, { status: 204, headers: { ...identity, 'set-cookie': '__Host-ocean-device=login; Secure; HttpOnly' } })
        }
        if (method === 'DELETE') return new Response(null, { status: 204 })
        return Response.json([{ kind: 'global', name: '__OCEAN_BOOT__', value: { release: { version: '1.2.3' } } }])
      }))
    }

    async function openedDialog() {
      const dialog = harness.windows.at(-1)!
      await vi.waitFor(() => { expect(dialog.urls).toContain('dsh-app://shell/remote-connection.html') })
      return { dialog, event: { sender: dialog.webContents, senderFrame: dialog.webContents.mainFrame } }
    }

    it.each([true, false])('connects after SSH setup only for a matching address (match=%s)', async (matches) => {
      await readyForUpdate()
      await harness.windows[0]!.shown.promise
      const menu = applicationMenuItems().find(item => item.label === en.remoteConnectMenu)!
      ;(menu as { click: () => void }).click()
      const { event } = await openedDialog()
      const requests: string[] = []
      stubPairingHost(requests)
      const address = 'https://work.tail.ts.net/'
      const target = matches ? address : 'https://different.tail.ts.net/'
      provision.mockResolvedValueOnce({
        address, link: `ocean://pair?host=${encodeURIComponent(target)}&label=Desktop#${grant}`, directory: 'test', expiresAt: '2030-01-01',
      })
      const result = await harness.handlers.get(DESKTOP_IPC.remoteSshStart)!(event, 'work')
      expect(result).toMatchObject({ kind: matches ? 'connected' : 'failed' })
      expect(requests.slice(0, 3)).toEqual(matches ? ['POST /connect/pair', 'HEAD /connect', 'POST /connect'] : [])
    })

    it.each(['complete', 'reload', 'close', 'destroy'])('keeps SSH setup scoped to the requesting form on %s', async (outcome) => {
      const dismissed = outcome !== 'complete'
      await readyForUpdate()
      await harness.windows[0]!.shown.promise
      const menu = applicationMenuItems().find(item => item.label === en.remoteConnectMenu)!
      ;(menu as { click: () => void }).click()
      const { dialog, event } = await openedDialog()
      const start = harness.handlers.get(DESKTOP_IPC.remoteSshStart)!
      const progress = { step: 'inspect', done: false } as const
      provision.mockImplementationOnce(async ({ onProgress, signal }) => {
        onProgress?.(progress)
        expect(await start(event, 'second')).toMatchObject({ code: 'DESKTOP_REMOTE_BUSY' })
        if (outcome === 'close') dialog.destroy()
        if (outcome === 'reload') event.sender.emit('did-start-loading')
        if (outcome === 'destroy') event.sender.emit('destroyed')
        expect(signal?.aborted).toBe(dismissed)
        onProgress?.({ step: 'pair', done: true })
        return { link, directory: 'test', address: 'https://ocean.example/mount/', expiresAt: '2030-01-01' }
      })
      expect(await start(event, 'dev')).toEqual(dismissed
        ? expect.objectContaining({ code: 'DESKTOP_REMOTE_CANCELLED' })
        : { kind: 'pairing', address: 'https://ocean.example/mount/' })
      expect(dialog.webContents.send.mock.calls.filter(([channel]) => channel === DESKTOP_IPC.remoteSshProgress))
        .toEqual([[DESKTOP_IPC.remoteSshProgress, progress], ...dismissed ? [] : [[DESKTOP_IPC.remoteSshProgress, { step: 'pair', done: true }]]])
    })

    it('opens the form on a link, keeps the grant in the main process, and signs in pinned to the issuing Host after confirmation', async () => {
      await readyForUpdate()
      await harness.windows[0]!.shown.promise
      const requests: string[] = []
      stubPairingHost(requests)
      harness.app.emit('open-url', { preventDefault: vi.fn() }, link)
      const { event } = await openedDialog()
      const form = await harness.handlers.get(DESKTOP_IPC.remoteForm)!(event)
      expect(form).toMatchObject({ pairing: { address: 'https://ocean.example/mount/' } })
      expect(JSON.stringify(form)).not.toContain(grant)
      expect(requests).toEqual([])
      const result = await harness.handlers.get(DESKTOP_IPC.remotePair)!(event)
      expect(result).toMatchObject({ kind: 'connected' })
      expect(requests.slice(0, 3)).toEqual(['POST /mount/connect/pair', 'HEAD /mount/connect', 'POST /mount/connect'])
      expect(harness.views).toHaveLength(1)
      await expect(Promise.resolve().then(() => harness.handlers.get(DESKTOP_IPC.remotePair)!(event))).rejects.toThrow('Rejected remote connection command')
    })

    it('replaces an open form when a link arrives and refuses a malformed link without opening anything', async () => {
      await readyForUpdate()
      await harness.windows[0]!.shown.promise
      const menu = applicationMenuItems().find(item => item.label === en.remoteConnectMenu)!
      ;(menu as { click: () => void }).click()
      const first = harness.windows.at(-1)!
      harness.app.emit('open-url', { preventDefault: vi.fn() }, link)
      const { dialog } = await openedDialog()
      expect(dialog).not.toBe(first)
      expect(first.isDestroyed()).toBe(true)
      const count = harness.windows.length
      harness.app.emit('open-url', { preventDefault: vi.fn() }, 'ocean://pair?host=nope')
      expect(harness.windows).toHaveLength(count)
      await vi.waitFor(() => {
        expect(harness.dialog.showMessageBox).toHaveBeenCalledWith(expect.objectContaining({ message: en.remotePairLinkInvalid }))
      })
    })

    it('stays pending after a failed attempt, then reports a rejected grant without exposing it', async () => {
      await readyForUpdate()
      await harness.windows[0]!.shown.promise
      vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => new Response(null, { status: 401 })))
      harness.app.emit('open-url', { preventDefault: vi.fn() }, link)
      const { event } = await openedDialog()
      const rejected = await harness.handlers.get(DESKTOP_IPC.remotePair)!(event)
      expect(rejected).toEqual({ kind: 'failed', code: 'DEVICE_PAIRING_REJECTED', message: en.remotePairingRejected })
      expect(JSON.stringify(rejected)).not.toContain(grant)
      expect(harness.views).toHaveLength(0)
      expect(await harness.handlers.get(DESKTOP_IPC.remoteForm)!(event)).toMatchObject({ pairing: { address: 'https://ocean.example/mount/' } })
    })

    it('opens the device picker from the active sidebar', async () => {
      await readyForUpdate()
      const sender = harness.windows[0]!.webContents
      await harness.handlers.get(DESKTOP_IPC.openDevices)!({ sender, senderFrame: sender.mainFrame })
      await openedDialog()
    })

    it('accepts a pasted link from the form only through its own frame and validates it', async () => {
      await readyForUpdate()
      await harness.windows[0]!.shown.promise
      const menu = applicationMenuItems().find(item => item.label === en.remoteConnectMenu)!
      ;(menu as { click: () => void }).click()
      const { event } = await openedDialog()
      const qr = harness.handlers.get(DESKTOP_IPC.remoteQr)!
      expect(qr(event)).toBeUndefined()
      const pairLink = harness.handlers.get(DESKTOP_IPC.remotePairLink)!
      const foreign = { sender: harness.windows[0]!.webContents, senderFrame: event.senderFrame }
      await expect(Promise.resolve().then(() => pairLink(foreign, link))).rejects.toThrow('Rejected remote connection command')
      for (const invalid of [undefined, 42, 'ocean://pair?host=nope', 'x'.repeat(2049)]) {
        expect(pairLink(event, invalid)).toMatchObject({ kind: 'failed', code: 'DESKTOP_REMOTE_PAIR_LINK_INVALID' })
      }
      expect(() => qr(foreign)).toThrow('Rejected remote connection command')
      expect(pairLink(event, link)).toEqual({ kind: 'pairing', address: 'https://ocean.example/mount/' })
      expect(qr(event)).toEqual(encode(`https://ocean.example/mount/#pair=${grant}`, { border: 4, ecc: 'L' }).data)
      expect(await harness.handlers.get(DESKTOP_IPC.remoteForm)!(event)).toMatchObject({ pairing: { address: 'https://ocean.example/mount/' } })
    })

    it('refuses to pair when no link is waiting', async () => {
      await readyForUpdate()
      await harness.windows[0]!.shown.promise
      const menu = applicationMenuItems().find(item => item.label === en.remoteConnectMenu)!
      ;(menu as { click: () => void }).click()
      const { event } = await openedDialog()
      expect(await harness.handlers.get(DESKTOP_IPC.remotePair)!(event))
        .toMatchObject({ kind: 'failed', code: 'DESKTOP_REMOTE_PAIR_LINK_INVALID' })
    })

    it('holds a link received during startup until the workspace is open, and reads one from a later launch', async () => {
      await import('../src/main.ts')
      await harness.preparing.promise
      harness.app.emit('open-url', { preventDefault: vi.fn() }, link)
      expect(harness.windows.some(window => window.urls.includes('dsh-app://shell/remote-connection.html'))).toBe(false)
      harness.prepared.resolve()
      await harness.hostStarted.promise
      harness.hosts[0]!.ready.resolve()
      await harness.navigated.promise
      await vi.waitFor(() => {
        expect(harness.windows.some(window => window.urls.includes('dsh-app://shell/remote-connection.html'))).toBe(true)
      })
      const first = harness.windows.at(-1)!
      harness.app.emit('second-instance', {}, ['Ocean', link.replace('Phone', 'Tablet')])
      await vi.waitFor(() => { expect(first.isDestroyed()).toBe(true) })
    })
  })

  describe('machine discovery and password pairing', () => {
    const identity = (host: string) => ({ 'ocean-device-protocol': '1', 'ocean-device-host': host, 'ocean-device-epoch': 'launch' })
    const password = 'correct horse battery staple'
    const token = `${'c'.repeat(8)}-cccc-4ccc-8ccc-${'c'.repeat(12)}.${'D'.repeat(43)}`
    const tailscale = JSON.stringify({
      Self: { ID: 'nMac', DNSName: 'macbook-air.tail71ee4f.ts.net.', Online: true },
      Peer: {
        nBigpc: { ID: 'nBigpc', DNSName: 'bigpc.tail71ee4f.ts.net.', Online: true },
        nSilent: { ID: 'nSilent', DNSName: 'silent.tail71ee4f.ts.net.', Online: true },
        nOld: { ID: 'nOld', DNSName: 'old.tail71ee4f.ts.net.', Online: false },
        nAir: { ID: 'nAir', DNSName: 'air.tail71ee4f.ts.net.', Online: true },
      },
    })

    /** A home directory whose SSH files name the paired machine, one more destination, and one known host. */
    function homeWithSsh(extraConfig = ''): string {
      const userData = harness.app.getPath('userData')
      const home = join(userData, 'home')
      mkdirSync(join(home, '.ssh'), { recursive: true })
      writeFileSync(join(home, '.ssh', 'config'), 'Host bigpc\n  HostName bigpc.tail71ee4f.ts.net\nHost dev\n' + extraConfig)
      writeFileSync(join(home, '.ssh', 'known_hosts'), 'github.com ssh-rsa AAAAB3NzaC1yc2E\n')
      harness.app.getPath.mockImplementation(name => name === 'home' ? home : name === 'userData' ? userData : join(userData, `desktop-test-${name}`))
      return home
    }

    /** Answer the probes of the online peers: bigpc on 10443 as the saved machine, air on 443 as a stranger. */
    function stubPeers(requests: string[]): void {
      vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input) => {
        const url = input instanceof URL ? input : new URL(typeof input === 'string' ? input : input.url)
        requests.push(`${url.hostname}${url.port === '' ? ':443' : `:${url.port}`}`)
        if (url.pathname !== '/connect') return Response.json([{ kind: 'global', name: '__OCEAN_BOOT__', value: { release: { version: '1.2.3' } } }])
        if (url.hostname === 'bigpc.tail71ee4f.ts.net' && url.port === '10443') return new Response(null, { status: 204, headers: identity('host-bigpc') })
        if (url.hostname === 'air.tail71ee4f.ts.net' && url.port === '') return new Response(null, { status: 204, headers: identity('host-air') })
        throw new TypeError('fetch failed')
      }))
    }

    async function openedDialog() {
      await readyForUpdate()
      await harness.windows[0]!.shown.promise
      const menu = applicationMenuItems().find(item => item.label === en.remoteConnectMenu)!
      ;(menu as { click: () => void }).click()
      const dialog = harness.windows.at(-1)!
      await vi.waitFor(() => { expect(dialog.urls).toContain('dsh-app://shell/remote-connection.html') })
      return { dialog, event: { sender: dialog.webContents, senderFrame: dialog.webContents.mainFrame } }
    }

    it('lists saved machines with their discovered Tailscale route, SSH destinations, and Tailscale machines without a token', async () => {
      homeWithSsh('Host air\n  HostName AIR.tail71ee4f.ts.net\n')
      vi.spyOn(harness.safeStorage, 'isEncryptionAvailable').mockReturnValue(true)
      const store = new RemoteConnectionStore(harness.app.getPath('userData'), harness.safeStorage)
      await store.save({ address: 'https://bigpc.tail71ee4f.ts.net:10443/', hostId: 'host-bigpc', token: 'saved-token' })
      sshRunner.run.mockResolvedValue({ status: 0, stdout: tailscale })
      const requests: string[] = []
      stubPeers(requests)
      const { event, dialog } = await openedDialog()
      const discover = harness.handlers.get(DESKTOP_IPC.remoteDiscover)!
      expect(await discover(event)).toEqual({
        kind: 'discovered', tailscaleAvailable: true,
        // Both the saved machine and the newly discovered Host take precedence over SSH setup.
        ssh: [{ host: 'dev', label: 'dev' }, { host: 'github.com', label: 'github.com' }],
        tailscale: [
          { address: 'https://bigpc.tail71ee4f.ts.net:10443/', hostId: 'host-bigpc', known: true },
          { address: 'https://air.tail71ee4f.ts.net/', hostId: 'host-air', known: false },
        ],
      })
      expect(sshRunner.run.mock.calls).toEqual([['tailscale', ['status', '--json']]])
      // Every online peer is asked on 443 first; a peer that answers on no port is asked on each candidate.
      expect(requests.slice(0, 3)).toEqual(['bigpc.tail71ee4f.ts.net:443', 'silent.tail71ee4f.ts.net:443', 'air.tail71ee4f.ts.net:443'])
      expect(requests.filter(request => request.startsWith('silent.'))).toHaveLength(4)
      expect(dialog.isDestroyed()).toBe(false)
      // The form lists the saved machine without its token.
      const form = await harness.handlers.get(DESKTOP_IPC.remoteForm)!(event)
      expect(form).toMatchObject({ machines: [{ hostId: 'host-bigpc', routes: ['https://bigpc.tail71ee4f.ts.net:10443/'] }] })
      expect(JSON.stringify(form)).not.toContain('saved-token')
    })

    it('probes LAN endpoints without credentials, ignores duplicates and pins the identity before password pairing', async () => {
      homeWithSsh()
      sshRunner.run.mockResolvedValue({ status: null, stdout: '' })
      const { event } = await openedDialog()
      browseLanHosts.mockResolvedValueOnce(['https://192.168.1.4/', 'https://192.168.1.5/', 'https://192.168.1.6/'])
      const requests = vi.fn<typeof fetch>()
        .mockResolvedValueOnce(new Response(null, { status: 204, headers: identity('lan-host') }))
        .mockResolvedValueOnce(new Response(null, { status: 204, headers: identity('lan-host') }))
        .mockRejectedValueOnce(new TypeError('untrusted certificate'))
        .mockResolvedValueOnce(new Response(null, { status: 204, headers: identity('changed-host') }))
      vi.stubGlobal('fetch', requests)
      expect(await harness.handlers.get(DESKTOP_IPC.remoteDiscover)!(event)).toMatchObject({
        lan: [{ address: 'https://192.168.1.4/', hostId: 'lan-host' }],
      })
      expect(await harness.handlers.get(DESKTOP_IPC.remotePairPassword)!(event, 'https://192.168.1.4/', password, 'lan-host'))
        .toMatchObject({ kind: 'failed', code: 'DEVICE_HOST_CHANGED' })
      expect(requests).toHaveBeenCalledTimes(4)
      for (const [, init] of requests.mock.calls) {
        expect(init?.method).toBe('HEAD')
        expect(new Headers(init?.headers).has('authorization')).toBe(false)
      }
    })

    it('reports Tailscale as unavailable when no CLI answers and still lists the SSH destinations', async () => {
      homeWithSsh()
      sshRunner.run.mockResolvedValue({ status: null, stdout: '' })
      const send = vi.fn<typeof fetch>()
      vi.stubGlobal('fetch', send)
      const { event } = await openedDialog()
      expect(await harness.handlers.get(DESKTOP_IPC.remoteDiscover)!(event)).toEqual({
        kind: 'discovered', tailscaleAvailable: false, tailscale: [],
        ssh: [{ host: 'bigpc', label: 'bigpc' }, { host: 'dev', label: 'dev' }, { host: 'github.com', label: 'github.com' }],
      })
      // This Desktop runs on Windows, where no app bundle copy exists to try.
      expect(sshRunner.run.mock.calls).toEqual([['tailscale', ['status', '--json']]])
      expect(send).not.toHaveBeenCalled()
    })

    it('refuses malformed password-pairing arguments before sending anything', async () => {
      const send = vi.fn<typeof fetch>()
      vi.stubGlobal('fetch', send)
      const { event } = await openedDialog()
      const pairPassword = harness.handlers.get(DESKTOP_IPC.remotePairPassword)!
      for (const args of [[undefined, password], ['x'.repeat(2049), password], ['https://ocean.example/', ''], ['https://ocean.example/', 42], ['https://ocean.example/', 'x'.repeat(257)]]) {
        expect(await pairPassword(event, ...args)).toMatchObject({ kind: 'failed', code: 'DESKTOP_REMOTE_INVALID_INPUT' })
      }
      expect(send).not.toHaveBeenCalled()
    })

    /** Answer a password pairing, the login, and the bootstrap, recording the headers of the pairing request. */
    function stubPasswordHost(requests: string[], reply: () => Response): void {
      vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input, init) => {
        const url = input instanceof URL ? input : new URL(typeof input === 'string' ? input : input.url)
        const method = init?.method ?? 'GET'
        requests.push(`${method} ${url.pathname}`)
        if (url.pathname.endsWith('/connect/pair')) {
          requests.push(`pairing ${String(new Headers(init?.headers).get('ocean-device-pairing'))} label ${String(new Headers(init?.headers).get('ocean-device-label'))} bearer ${String(new Headers(init?.headers).get('authorization'))}`)
          return reply()
        }
        if (url.pathname.endsWith('/connect') && method === 'POST') {
          return new Response(null, { status: 204, headers: { ...identity('paired-host'), 'set-cookie': '__Host-ocean-device=login; Secure; HttpOnly' } })
        }
        return Response.json([{ kind: 'global', name: '__OCEAN_BOOT__', value: { release: { version: '1.2.3' } } }])
      }))
    }

    it('exchanges a pairing password for a token under the hostname label, signs in with it, and keeps the password in the main process', async () => {
      const requests: string[] = []
      stubPasswordHost(requests, () => Response.json({ id: 'device-id', token }, { headers: identity('paired-host') }))
      const { event, dialog } = await openedDialog()
      const result = await harness.handlers.get(DESKTOP_IPC.remotePairPassword)!(event, 'https://ocean.example/mount/', password)
      expect(result).toMatchObject({ kind: 'connected' })
      expect(requests.slice(0, 3)).toEqual([
        'POST /mount/connect/pair',
        `pairing password label desktop-test bearer Bearer ${Buffer.from(password, 'utf8').toString('base64url')}`,
        'POST /mount/connect',
      ])
      expect(JSON.stringify(result)).not.toContain(password)
      expect(harness.views).toHaveLength(1)
      expect(dialog.isDestroyed()).toBe(true)
    })

    it('labels a device whose hostname is not printable ASCII with the fixed Desktop name', async () => {
      harness.hostname.mockReturnValueOnce('макбук')
      const requests: string[] = []
      stubPasswordHost(requests, () => Response.json({ id: 'device-id', token }, { headers: identity('paired-host') }))
      const { event } = await openedDialog()
      expect(await harness.handlers.get(DESKTOP_IPC.remotePairPassword)!(event, 'https://ocean.example/', password)).toMatchObject({ kind: 'connected' })
      expect(requests[1]).toBe(`pairing password label Ocean Desktop bearer Bearer ${Buffer.from(password, 'utf8').toString('base64url')}`)
    })

    it.each([
      [404, 'DEVICE_PAIRING_PASSWORD_UNSET', en.remotePasswordUnset.replace('{address}', 'https://ocean.example/mount/')],
      [401, 'DEVICE_PAIRING_REJECTED', en.remotePasswordWrong],
      [429, 'DEVICE_RATE_LIMITED', en.remoteRateLimited],
    ] as const)('reports a %s of the pairing password without exposing it, and keeps the form open', async (status, code, message) => {
      const requests: string[] = []
      stubPasswordHost(requests, () => new Response(null, { status, headers: { ...identity('paired-host'), 'ocean-device-pairing': 'password' } }))
      const { event, dialog } = await openedDialog()
      const result = await harness.handlers.get(DESKTOP_IPC.remotePairPassword)!(event, 'https://ocean.example/mount/', password)
      expect(result).toEqual({ kind: 'failed', code, message })
      expect(JSON.stringify(result)).not.toContain(password)
      expect(requests.filter(request => request.startsWith('POST'))).toEqual(['POST /mount/connect/pair'])
      expect(harness.views).toHaveLength(0)
      expect(dialog.isDestroyed()).toBe(false)
    })
  })

  it('refuses a new Host at the configured limit without disconnecting the existing Host', async () => {
    vi.stubEnv('OCEAN_DESKTOP_MAX_REMOTE_HOSTS', '1')
    await readyForUpdate()
    const local = harness.windows[0]!
    await local.shown.promise
    const send = vi.fn<typeof fetch>()
    for (const host of ['first', 'second']) {
      send.mockResolvedValueOnce(new Response(null, { status: 204, headers: {
        'ocean-device-protocol': '1', 'ocean-device-host': host, 'ocean-device-epoch': 'launch',
        'set-cookie': `__Host-ocean-device=${host}-login; Secure; HttpOnly`,
      } })).mockResolvedValueOnce(Response.json([{ kind: 'global', name: '__OCEAN_BOOT__', value: { release: { version: '1.2.3' } } }]))
    }
    send.mockResolvedValueOnce(new Response(null, { status: 204 }))
    vi.stubGlobal('fetch', send)
    for (const host of ['first', 'second']) {
      const menu = applicationMenuItems(harness.views.at(-1)).find(item => item.label === en.remoteConnectMenu)!
      ;(menu as { click: () => void }).click()
      const dialog = harness.windows.at(-1)!
      const event = { sender: dialog.webContents, senderFrame: dialog.webContents.mainFrame }
      const result = await harness.handlers.get(DESKTOP_IPC.remoteConnect)!(event, `https://${host}.example/`, 'fixture-token', false)
      expect(result).toMatchObject(host === 'first' ? { kind: 'connected' } : { kind: 'failed', code: 'DESKTOP_REMOTE_HOST_LIMIT' })
    }
    expect(harness.views).toHaveLength(1)
    expect(harness.views[0]!.isVisible()).toBe(true)
    expect(send.mock.lastCall?.[0]).toEqual(new URL('https://second.example/connect'))
    expect(send.mock.lastCall?.[1]).toMatchObject({ method: 'DELETE' })
  })

  it('logs a legacy Host cookie cleanup failure without blocking boot', async () => {
    const failure = new Error('cookie store unavailable')
    harness.removeLegacyHostCookies.mockRejectedValueOnce(failure)
    await import('../src/main.ts')
    await harness.preparing.promise
    harness.prepared.resolve()
    await harness.hostStarted.promise
    harness.hosts[0]!.ready.resolve()
    await Promise.resolve(invoke(DESKTOP_IPC.boot))
    await vi.waitFor(() => { expect(console.error).toHaveBeenCalledWith('desktop: legacy Host cookie cleanup failed', failure) })
    expect(harness.connectWelcome).toHaveBeenCalled()
  })

  it('shares login key discovery with onboarding and rejects foreign renderers', async () => {
    await readyForUpdate()
    const window = harness.windows[0]!
    const handler = harness.handlers.get(DESKTOP_IPC.onboardingApiKey)!
    const event = { sender: window.webContents, senderFrame: window.webContents.mainFrame }
    await vi.waitFor(async () => { expect(await handler(event)).toBe(true) })
    harness.hosts.at(-1)!.fetch.mockResolvedValueOnce(Response.json({ hasApiKey: false }))
    await expect(handler(event)).resolves.toBe(false)
    await expect(handler({ ...event, sender: {} })).rejects.toThrow()
  })

  it('enlarges only an active onboarding window and keeps its size after completion', async () => {
    await import('../src/main.ts')
    await harness.preparing.promise
    const window = harness.windows[0]!
    const listener = harness.ipcOn.mock.calls.find(([channel]) => channel === DESKTOP_IPC.onboardingActive)![1]
    const event = { sender: window.webContents, senderFrame: window.webContents.mainFrame }
    expect(window.setMinimumSize).not.toHaveBeenCalled()
    listener({ ...event, sender: {} }, true)
    listener(event, 'true')
    expect(window.setMinimumSize).not.toHaveBeenCalled()
    listener(event, true)
    expect(window.setMinimumSize).toHaveBeenLastCalledWith(960, 600)
    expect(window.setSize).toHaveBeenLastCalledWith(960, 700)
    window.setSize.mockClear()
    window.getBounds.mockReturnValue({ x: 0, y: 0, width: 1200, height: 800 })
    listener(event, true)
    expect(window.setSize).not.toHaveBeenCalled()
    listener(event, false)
    expect(window.setMinimumSize).toHaveBeenLastCalledWith(520, 600)
    expect(window.setSize).not.toHaveBeenCalled()
  })

  it('registers the window-owned directory picker during startup and rejects foreign callers', async () => {
    await import('../src/main.ts')
    await harness.preparing.promise
    const window = harness.windows[0]!
    const handler = harness.handlers.get(DESKTOP_IPC.directoryPick) as (event: IpcMainInvokeEvent) => Promise<string | null>
    expect(handler).toBeTypeOf('function')
    const event = { sender: window.webContents, senderFrame: window.webContents.mainFrame } as unknown as IpcMainInvokeEvent
    harness.dialog.showOpenDialog.mockResolvedValue({ canceled: false, filePaths: ['/workspace'] })
    await expect(handler(event)).resolves.toBe('/workspace')
    expect(harness.dialog.showOpenDialog).toHaveBeenCalledExactlyOnceWith(window, { properties: ['openDirectory', 'createDirectory'] })
    window.webContents.mainFrame.url = 'https://other.example/'
    await expect(handler(event)).rejects.toThrow('unowned renderer')
  })

  it('holds boot injections until the Host is ready and rejects foreign boot callers', async () => {
    await import('../src/main.ts')
    await harness.preparing.promise
    const handler = harness.handlers.get(DESKTOP_IPC.boot)!
    await expect(handler({ senderFrame: { url: 'https://other.example/' } })).rejects.toThrow('unowned renderer')
    let settled = false
    const boot = Promise.resolve(invoke(DESKTOP_IPC.boot)).then((value) => { settled = true; return value })
    await Promise.resolve()
    expect(settled).toBe(false)
    expect(harness.windows[0]!.urls).toEqual(['dsh-app://app/'])
    harness.prepared.resolve()
    await harness.hostStarted.promise
    expect(settled).toBe(false)
    harness.hosts[0]!.ready.resolve()
    await expect(boot).resolves.toEqual({ injections: [], streamBaseUrl: 'http://127.0.0.1:3080', ownsHost: true, forwardedPorts: [] })
    expect(harness.windows[0]!.urls).toEqual(['dsh-app://app/'])
  })

  it('retains macOS native editing actions on right-click and only copy for selected read-only text', async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
    await import('../src/main.ts')
    await harness.preparing.promise
    const window = harness.windows[0]!
    const editFlags = { canUndo: true, canRedo: false, canCut: true, canCopy: true, canPaste: true, canSelectAll: true }
    harness.menu.mockClear()

    window.webContents.emit('context-menu', {}, { isEditable: true, selectionText: 'text', editFlags })
    expect(harness.menu).toHaveBeenLastCalledWith([
      { role: 'undo', enabled: true, accelerator: '' }, { role: 'redo', enabled: false, accelerator: '' },
      { type: 'separator', accelerator: '' },
      { role: 'cut', enabled: true, accelerator: '' }, { role: 'copy', enabled: true, accelerator: '' },
      { role: 'paste', enabled: true, accelerator: '' }, { type: 'separator', accelerator: '' },
      { role: 'selectAll', enabled: true, accelerator: '' },
    ])
    expect(harness.popup).toHaveBeenCalledWith({ window })

    window.webContents.emit('context-menu', {}, { isEditable: false, selectionText: 'text', editFlags })
    expect(harness.menu).toHaveBeenLastCalledWith([{ role: 'copy', enabled: true, accelerator: '' }])

    harness.menu.mockClear()
    window.webContents.emit('context-menu', {}, { isEditable: false, selectionText: '', editFlags })
    expect(harness.menu).not.toHaveBeenCalled()
  })

  it('opens message links externally while retaining same-origin application navigation', async () => {
    await readyForUpdate()
    const window = harness.windows[0]!
    const openWindow = window.webContents.setWindowOpenHandler.mock.calls[0]![0] as
      (details: { url: string }) => { action: string }
    const source = 'https://example.com/source?q=reference'
    expect(openWindow({ url: source })).toEqual({ action: 'deny' })
    expect(harness.openExternal).toHaveBeenCalledWith(source)
    harness.openExternal.mockClear()
    const external = { preventDefault: vi.fn() }
    window.webContents.emit('will-navigate', external, 'https://example.com/document')
    expect(external.preventDefault).toHaveBeenCalledOnce()
    expect(harness.openExternal).toHaveBeenCalledWith('https://example.com/document')
    harness.openExternal.mockClear()
    const internal = { preventDefault: vi.fn() }
    window.webContents.emit('will-navigate', internal, 'dsh-app://app/session/task-1')
    expect(internal.preventDefault).not.toHaveBeenCalled()
    expect(harness.openExternal).not.toHaveBeenCalled()
  })

  async function readyForUpdate() {
    await import('../src/main.ts')
    await harness.preparing.promise
    harness.prepared.resolve()
    await harness.hostStarted.promise
    harness.hosts[0]!.ready.resolve()
    await harness.navigated.promise
    return harness.hosts[0]!
  }

  it.each([
    ['win32', ['--updated'], true],
    ['win32', [], false],
    ['darwin', ['--updated'], false],
    ['linux', ['--updated'], false],
  ] as const)('raises the first workspace only for a Windows installer restart (%s, %j)', async (platform, args, raises) => {
    vi.stubGlobal('process', { ...process, platform, argv: ['desktop', ...args] })
    await import('../src/main.ts')
    await harness.preparing.promise
    const window = harness.windows[0]!
    expect(window.moveTop).not.toHaveBeenCalled()
    harness.prepared.resolve()
    await harness.hostStarted.promise
    harness.hosts[0]!.ready.resolve()
    await window.shown.promise
    expect(window.show).toHaveBeenCalledOnce()
    expect(window.moveTop).toHaveBeenCalledTimes(raises ? 1 : 0)
    expect(window.focus).toHaveBeenCalledTimes(raises ? 1 : 0)
    expect(window.setAlwaysOnTop).not.toHaveBeenCalled()
    if (raises) {
      expect(window.show.mock.invocationCallOrder[0]).toBeLessThan(window.moveTop.mock.invocationCallOrder[0]!)
    }
    window.destroy()
    harness.app.emit('second-instance', {}, [])
    const replacement = harness.windows[1]!
    await replacement.shown.promise
    expect(replacement.show).toHaveBeenCalledOnce()
    expect(replacement.moveTop).not.toHaveBeenCalled()
    expect(replacement.setAlwaysOnTop).not.toHaveBeenCalled()
  })

  it.each([
    ['win32', 'zh-CN'], ['win32', 'en-US'], ['darwin', 'zh-CN'], ['darwin', 'en-US'],
  ] as const)('records the restart confirmation on %s in %s', async (platform, language) => {
    vi.stubGlobal('process', { ...process, platform })
    vi.spyOn(harness.app, 'getPreferredSystemLanguages').mockReturnValue([language])
    await readyForUpdate()
    harness.updateState = { phase: 'ready', version: '0.1.7-alpha.2' }
    harness.dialog.showMessageBox.mockResolvedValueOnce({ response: 1 })
    await expect(harness.prepareUpdate()).resolves.toBe(false)
    const { message, detail, buttons } = harness.dialog.showMessageBox.mock.lastCall![0] as MessageBoxOptions
    await expect(JSON.stringify({ message, detail, buttons }, null, 2) + '\n')
      .toMatchFileSnapshot(`./expected/update-restart-${platform}-${language}.json`)
  })

  /** Like readyForUpdate, but past backend readiness and the workspace reveal, so the Host answers quit inspections. */
  async function readyWorkspace() {
    const host = await readyForUpdate()
    await Promise.resolve(invoke(DESKTOP_IPC.boot))
    return host
  }

  it('hides the workspace before intentional Host shutdown can look like reconnection', async () => {
    const host = await readyWorkspace()
    const window = harness.windows[0]!
    window.show.mockClear()
    window.focus.mockClear()
    harness.app.quit()
    // The quit inspects the Host before hiding; nothing to interrupt means no dialog.
    await vi.advanceTimersByTimeAsync(0)
    expect(host.inspectQuit).toHaveBeenCalledOnce()
    expect(harness.dialog.showMessageBox).not.toHaveBeenCalled()
    expect(window.hide).toHaveBeenCalledOnce()
    await host.stopping.promise
    harness.app.emit('second-instance', {}, [])
    expect(window.show).not.toHaveBeenCalled()
    expect(window.focus).not.toHaveBeenCalled()
    host.exited.resolve()
    await harness.quitCompleted.promise
    expect(harness.trays[0]!.destroy).toHaveBeenCalledOnce()
  })

  it('routes closing through the tray confirmation and keeps the Host running', async () => {
    const host = await readyWorkspace()
    const window = harness.windows[0]!
    expect(harness.trays).toHaveLength(1)
    expect(harness.trays[0]!.image).toEqual({ path: join('desktop-test-resources', 'tray.ico') })
    expect(harness.backgroundNotice.markerPath).toBe(join(harness.app.getPath('userData'), 'background-close-confirmed'))
    window.show.mockClear()
    window.close()
    expect(window.isDestroyed()).toBe(false)
    expect(window.hide).toHaveBeenCalledOnce()
    expect(host.stop).not.toHaveBeenCalled()
    expect(harness.app.quit).not.toHaveBeenCalled()
    expect(harness.backgroundNotice.close).toHaveBeenCalledOnce()
    harness.trays[0]!.emit('click')
    expect(window.show).toHaveBeenCalledOnce()
    expect(window.focus).toHaveBeenCalled()
    harness.app.emit('second-instance', {}, [])
    expect(window.show).toHaveBeenCalledTimes(2)
    // Locale changes relabel the tray together with the application menu.
    const relabels = harness.trays[0]!.setContextMenu.mock.calls.length
    harness.ipcOn.mock.calls.find(call => call[0] === DESKTOP_IPC.localeChanged)![1]({ sender: window.webContents, senderFrame: window.webContents.mainFrame }, 'zh')
    expect(harness.trays[0]!.setContextMenu.mock.calls.length).toBe(relabels + 1)
  })

  it('hides a macOS owner with a mandatory view without quitting or stopping the Host', async () => {
    vi.stubGlobal('process', { ...process, platform: 'darwin' })
    harness.embeddedPolicy = { origin: 'https://policy.example.com', allowedPageOrigins: ['https://downloads.example.com'] }
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ code: 40005, data: {
      show_content: { title: 'Update required', detail: 'Please update' }, desktop_app_link: 'https://downloads.example.com/',
    } })))
    const host = await readyWorkspace()
    await harness.policyBlocked.promise
    const window = harness.windows[0]!
    const hides = window.hide.mock.calls.length
    window.close()
    expect(window.hide).toHaveBeenCalledTimes(hides + 1)
    expect(window.isDestroyed()).toBe(false)
    expect(harness.app.quit).not.toHaveBeenCalled()
    expect(harness.backgroundNotice.close).not.toHaveBeenCalled()
    expect(host.inspectQuit).not.toHaveBeenCalled()
    expect(host.stop).not.toHaveBeenCalled()
    harness.app.emit('activate')
    expect(window.show).toHaveBeenCalled()
  })

  it('keeps the workspace visible while acknowledgement is pending and ignores a destroyed window', async () => {
    await readyWorkspace()
    const window = harness.windows[0]!
    const approval = Promise.withResolvers<() => void>()
    harness.backgroundNotice.close.mockImplementationOnce((hide) => { approval.resolve(hide) })
    window.close()
    const hide = await approval.promise
    expect(window.hide).not.toHaveBeenCalled()
    window.destroy()
    hide()
    expect(window.hide).not.toHaveBeenCalled()
  })

  it('focuses an existing shell dialog instead of replacing it with a close confirmation', async () => {
    await readyWorkspace()
    const window = harness.windows[0]!
    harness.shellDialog.isOpen = true
    window.close()
    expect(harness.shellDialog.focus).toHaveBeenCalledOnce()
    expect(harness.backgroundNotice.close).not.toHaveBeenCalled()
    expect(window.hide).not.toHaveBeenCalled()
  })

  it('leaves macOS fullscreen before hiding on close and reopens the hidden window on activate', async () => {
    vi.stubGlobal('process', { ...process, platform: 'darwin', arch: 'arm64', resourcesPath: 'desktop-test-resources' })
    await readyWorkspace()
    const window = harness.windows[0]!
    expect(harness.trays).toHaveLength(0)
    window.fullscreen = true
    window.close()
    expect(window.setFullScreen).toHaveBeenCalledWith(false)
    expect(window.hide).toHaveBeenCalledOnce()
    expect(harness.backgroundNotice.close).not.toHaveBeenCalled()
    window.show.mockClear()
    harness.app.emit('activate', {}, false)
    expect(window.show).toHaveBeenCalledOnce()
    harness.app.emit('activate', {}, true)
    expect(window.show).toHaveBeenCalledOnce()
  })

  it('skips the confirmation during a macOS shutdown but asks again once a cancelled shutdown returns focus', async () => {
    vi.stubGlobal('process', { ...process, platform: 'darwin', arch: 'arm64', resourcesPath: 'desktop-test-resources' })
    const host = await readyWorkspace()
    const window = harness.windows[0]!
    host.inspectQuit.mockResolvedValue({ activeTasks: true, scheduledTasks: false })
    harness.dialog.showMessageBox.mockResolvedValue({ response: 1, checkboxChecked: false })
    harness.powerMonitor.emit('shutdown')
    // Another application vetoed the shutdown; the user comes back to the window.
    window.emit('focus')
    window.close()
    expect(window.isDestroyed()).toBe(false)
    harness.app.quit()
    await vi.advanceTimersByTimeAsync(0)
    expect(harness.dialog.showMessageBox).toHaveBeenCalledOnce()
    expect(host.stop).not.toHaveBeenCalled()
    harness.powerMonitor.emit('shutdown')
    harness.app.quit()
    await vi.advanceTimersByTimeAsync(0)
    expect(harness.dialog.showMessageBox).toHaveBeenCalledOnce()
    await host.stopping.promise
    host.exited.resolve()
    await harness.quitCompleted.promise
  })

  it('drops a pending confirmation when a bypassing quit starts first', async () => {
    harness.app.isPackaged = false
    const host = await readyWorkspace()
    const inspected = Promise.withResolvers<{ activeTasks: boolean; scheduledTasks: boolean }>()
    host.inspectQuit.mockReturnValue(inspected.promise)
    harness.app.quit()
    await vi.advanceTimersByTimeAsync(0)
    const restart = applicationMenuItems().find(item => item.label === en.restartAppHostMenu)!
    ;(restart as { click: () => void }).click()
    await vi.advanceTimersByTimeAsync(0)
    inspected.resolve({ activeTasks: true, scheduledTasks: true })
    await vi.advanceTimersByTimeAsync(0)
    expect(harness.dialog.showMessageBox).not.toHaveBeenCalled()
    await host.stopping.promise
    host.exited.resolve()
    await harness.quitCompleted.promise
  })

  it('asks before quitting when the Host reports interruptible work and cancels without stopping anything', async () => {
    const host = await readyWorkspace()
    const window = harness.windows[0]!
    host.inspectQuit.mockResolvedValue({ activeTasks: true, scheduledTasks: true })
    harness.dialog.showMessageBox.mockResolvedValue({ response: 1, checkboxChecked: false })
    harness.app.quit()
    await vi.advanceTimersByTimeAsync(0)
    expect(harness.dialog.showMessageBox).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      message: en.quitTitle, detail: en.quitActiveAndScheduledTasks, buttons: [en.quit, en.cancel], defaultId: 0, cancelId: 1,
    }))
    expect(window.hide).not.toHaveBeenCalled()
    expect(host.stop).not.toHaveBeenCalled()
    expect(harness.trays[0]!.destroy).not.toHaveBeenCalled()
    // A second request while the box is open joins it instead of stacking another.
    const pending = Promise.withResolvers<Electron.MessageBoxReturnValue>()
    harness.dialog.showMessageBox.mockReturnValue(pending.promise)
    harness.app.quit()
    await vi.advanceTimersByTimeAsync(0)
    harness.app.quit()
    await vi.advanceTimersByTimeAsync(0)
    expect(harness.dialog.showMessageBox).toHaveBeenCalledTimes(2)
    expect(host.inspectQuit).toHaveBeenCalledTimes(2)
    pending.resolve({ response: 0, checkboxChecked: false })
    await vi.advanceTimersByTimeAsync(0)
    expect(window.hide).toHaveBeenCalledOnce()
    await host.stopping.promise
    host.exited.resolve()
    await harness.quitCompleted.promise
  })

  it('warns about running tasks when the inspection fails and quits directly on session end or a development restart', async () => {
    harness.app.isPackaged = false
    const host = await readyWorkspace()
    host.inspectQuit.mockRejectedValue(new Error('desktop quit: inspection timed out'))
    harness.dialog.showMessageBox.mockResolvedValue({ response: 1, checkboxChecked: false })
    harness.app.quit()
    await vi.advanceTimersByTimeAsync(0)
    expect(harness.dialog.showMessageBox).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ detail: en.quitActiveTasks }))
    expect(host.stop).not.toHaveBeenCalled()
    const restart = applicationMenuItems().find(item => item.label === en.restartAppHostMenu)!
    harness.dialog.showMessageBox.mockClear()
    ;(restart as { click: () => void }).click()
    await vi.advanceTimersByTimeAsync(0)
    expect(harness.app.relaunch).toHaveBeenCalledOnce()
    expect(harness.dialog.showMessageBox).not.toHaveBeenCalled()
    await host.stopping.promise
    host.exited.resolve()
    await harness.quitCompleted.promise
  })

  it('does not block a Windows session end on the quit confirmation', async () => {
    const host = await readyWorkspace()
    const window = harness.windows[0]!
    host.inspectQuit.mockResolvedValue({ activeTasks: true, scheduledTasks: false })
    // The session-end question alone proves nothing: another application can veto it silently.
    window.emit('query-session-end', { reasons: ['shutdown'] })
    window.close()
    expect(window.isDestroyed()).toBe(false)
    expect(window.hide).toHaveBeenCalledOnce()
    window.emit('session-end', { reasons: ['shutdown'] })
    window.close()
    expect(window.isDestroyed()).toBe(true)
    // Electron follows the last closed window with window-all-closed, which quits on Windows.
    harness.app.quit()
    await vi.advanceTimersByTimeAsync(0)
    expect(harness.dialog.showMessageBox).not.toHaveBeenCalled()
    expect(host.inspectQuit).not.toHaveBeenCalled()
    await host.stopping.promise
    host.exited.resolve()
    await harness.quitCompleted.promise
  })

  it('defers the downloaded-update confirmation until the hidden window is shown again', async () => {
    await readyWorkspace()
    const window = harness.windows[0]!
    harness.updateState = { phase: 'available', version: '1.0.1' }
    harness.updateDownload.mockImplementation(async () => { harness.updateState = { phase: 'ready', version: '1.0.1' }; return harness.updateState })
    window.close()
    window.visible = false
    const opened = invoke(DESKTOP_IPC.updatesOpen, 'app') as Promise<void>
    await vi.advanceTimersByTimeAsync(0)
    expect(harness.updateDownload).toHaveBeenCalledWith('1.0.1', 0)
    expect(harness.updateInstall).not.toHaveBeenCalled()
    window.visible = true
    window.emit('show')
    await opened
    expect(harness.updateInstall).toHaveBeenCalledWith('1.0.1', 0)
  })

  it('waits for Platform view storage cleanup before an ordinary quit completes', async () => {
    const host = await readyForUpdate()
    const disposal = harness.deferPlatformDispose()
    harness.app.quit()
    await host.stopping.promise
    expect(harness.platformDispose).toHaveBeenCalledOnce()
    host.exited.resolve()
    expect(harness.app.quit).toHaveBeenCalledOnce()
    disposal.resolve()
    await harness.quitCompleted.promise
    expect(harness.app.quit).toHaveBeenCalledTimes(2)
  })

  it('reports a Platform cleanup failure without ending the Host shutdown early', async () => {
    const host = await readyForUpdate()
    const disposal = harness.deferPlatformDispose()
    const failure = new Error('platform storage cleanup failed')
    harness.app.quit()
    await host.stopping.promise
    disposal.reject(failure)
    await vi.waitFor(() => { expect(console.error).toHaveBeenCalledWith(failure) })
    expect(harness.app.quit).toHaveBeenCalledOnce()
    host.exited.resolve()
    await harness.quitCompleted.promise
    expect(harness.app.quit).toHaveBeenCalledTimes(2)
  })

  it('reports file cleanup failure without ending Host shutdown early', async () => {
    const host = await readyForUpdate()
    const failure = new Error('image cleanup failed')
    fileDrag.dispose.mockRejectedValueOnce(failure)
    harness.app.quit()
    await host.stopping.promise
    await vi.waitFor(() => { expect(console.error).toHaveBeenCalledWith(failure) })
    expect(harness.app.quit).toHaveBeenCalledOnce()
    host.exited.resolve()
    await harness.quitCompleted.promise
    expect(harness.app.quit).toHaveBeenCalledTimes(2)
  })

  it('waits for image cleanup before stopping the Host for installation', async () => {
    const host = await readyForUpdate()
    const cleanup = Promise.withResolvers<undefined>()
    fileDrag.dispose.mockReturnValueOnce(cleanup.promise)
    harness.dialog.showMessageBox.mockResolvedValueOnce({ response: 0 })
    const preparing = harness.prepareUpdate()
    await vi.waitFor(() => { expect(fileDrag.dispose).toHaveBeenCalledOnce() })
    expect(host.stop).not.toHaveBeenCalled()
    cleanup.resolve(undefined)
    await host.stopping.promise
    host.exited.resolve()
    await expect(preparing).resolves.toBe(true)
  })

  it('continues installation after reporting file cleanup failure', async () => {
    const host = await readyForUpdate()
    const failure = new Error('temporary file busy')
    fileDrag.dispose.mockRejectedValueOnce(failure)
    harness.dialog.showMessageBox.mockResolvedValueOnce({ response: 0 })
    const preparing = harness.prepareUpdate()
    await host.stopping.promise
    expect(console.error).toHaveBeenCalledWith(failure)
    host.exited.resolve()
    await expect(preparing).resolves.toBe(true)
  })

  it('finishes quitting when the native window is destroyed before its closed listener clears ownership', async () => {
    const host = await readyForUpdate()
    const window = harness.windows[0]!
    window.destroyed = true
    window.hide.mockImplementation(() => { throw new TypeError('Object has been destroyed') })
    expect(() => { harness.app.quit() }).not.toThrow()
    expect(window.hide).not.toHaveBeenCalled()
    await host.stopping.promise
    window.emit('closed')
    host.exited.resolve()
    await harness.quitCompleted.promise
  })

  it('shares the failed-check deadline across focus and resume, while explicit checks reset polling', async () => {
    vi.stubEnv('OCEAN_DESKTOP_UPDATE_CHECK_INTERVAL_MS', '1000')
    vi.stubEnv('OCEAN_DESKTOP_UPDATE_CHECK_MAX_BACKOFF_MS', '4000')
    vi.stubEnv('OCEAN_DESKTOP_UPDATE_CHECK_JITTER', '0')
    harness.updateCheck.mockResolvedValue({ phase: 'error', failedOperation: 'check', message: 'offline' })
    const host = await readyForUpdate()
    await vi.advanceTimersByTimeAsync(0)
    expect(harness.updateCheck).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(1999)
    harness.windows[0]!.emit('focus')
    harness.powerMonitor.emit('resume')
    expect(harness.updateCheck).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(1)
    expect(harness.updateCheck).toHaveBeenCalledTimes(2)
    harness.updateCheck.mockResolvedValue({ phase: 'idle' })
    await invoke(DESKTOP_IPC.updatesOpen, 'app')
    expect(harness.updateCheck).toHaveBeenLastCalledWith(true)
    await vi.advanceTimersByTimeAsync(1000)
    expect(harness.updateCheck).toHaveBeenCalledTimes(4)
    harness.app.quit()
    try {
      await host.stopping.promise
      await vi.advanceTimersByTimeAsync(10_000)
      harness.powerMonitor.emit('resume')
      expect(harness.updateCheck).toHaveBeenCalledTimes(4)
      expect(vi.getTimerCount()).toBe(0)
    } finally { host.exited.resolve(); await harness.quitCompleted.promise }
  })

  it('blocks subsequent product operations without stopping the Host and clears only on a fresh no-force policy', async () => {
    harness.embeddedPolicy = { origin: 'https://policy.example.com',
      allowedPageOrigins: ['https://downloads.example.com'], intervalMs: 10_000, jitter: 0 }
    vi.stubEnv('OCEAN_DESKTOP_MANDATORY_UPDATE_CONFIG', '{invalid environment override}')
    const request = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({ code: 40005,
      data: { show_content: { title: 'Update required', detail: 'Please update' }, desktop_app_link: 'https://downloads.example.com/' } }))
    vi.stubGlobal('fetch', request)
    const host = await readyForUpdate()
    await harness.policyBlocked.promise
    const modal = harness.windows[0]!
    expect(modal).toBeDefined()
    expect(harness.windows).toHaveLength(1)
    const status = harness.handlers.get(MANDATORY_IPC.status)!
    const action = harness.handlers.get(MANDATORY_IPC.action)!
    const owned = { sender: modal.webContents, senderFrame: modal.webContents.mainFrame }
    expect(status(owned)).toMatchObject({ policy: { blocking: true } })
    const unowned = [
      { ...owned, sender: {} },
      { ...owned, senderFrame: { url: 'dsh-app://app/index.html' } },
      { ...owned, senderFrame: { url: 'https://untrusted.example.com/' } },
    ]
    for (const event of unowned) {
      expect(() => status(event)).toThrow('unowned renderer')
      expect(() => action(event, 'download', '1.0.1-nightly.1')).toThrow('unowned renderer')
    }
    expect(() => action(owned, 'open-arbitrary-url')).toThrow('invalid action')
    expect(() => action(owned, 'download')).toThrow('missing confirmed version')
    expect(() => action(owned, 'install', 123)).toThrow('missing confirmed version')
    expect(harness.updateDownload).not.toHaveBeenCalled()
    expect(harness.updateInstall).not.toHaveBeenCalled()
    expect(host.stop).not.toHaveBeenCalled()
    expect(harness.updateDownload).not.toHaveBeenCalled()
    await invoke(DESKTOP_IPC.updatesOpen, 'app')
    expect(harness.dialog.showMessageBox).not.toHaveBeenCalled()
    request.mockImplementationOnce(async () => Response.json({ code: 500 }, { status: 503 }))
    await vi.advanceTimersByTimeAsync(10_000)
    expect(modal.isDestroyed()).toBe(false)
    expect(host.stop).not.toHaveBeenCalled()
    request.mockImplementationOnce(async () => Response.json({ code: 0, data: { biz_code: 0, biz_data: null } }))
    await vi.advanceTimersByTimeAsync(20_000)
    expect(modal.isDestroyed()).toBe(false)
    await vi.advanceTimersByTimeAsync(150)
    expect(modal.isDestroyed()).toBe(false)
    expect(modal.webContents.send.mock.calls.at(-1)).toMatchObject([MANDATORY_IPC.state, { policy: { blocking: false } }])
    expect(host.stop).not.toHaveBeenCalled()
    expect(request.mock.calls[0]![1]!.headers).toMatchObject({
      'x-client-bundle-id': '', 'x-client-platform': 'desktop-win', 'x-client-version': '1.2.3',
      'x-client-arch': 'x64', 'x-client-update-channel': 'nightly', 'x-client-bundled-dsh-version': '1.0.0',
      'x-client-locale': 'en_US', 'x-client-timezone-offset': String(-new Date().getTimezoneOffset() * 60),
    })
  })

  it('keeps one checking dialog open until the manual check settles, then reports the current version', async () => {
    await readyForUpdate()
    const checked = Promise.withResolvers<DesktopUpdateState>()
    const checking = Promise.withResolvers<AbortSignal>()
    const requested = Promise.withResolvers<undefined>()
    harness.updateCheck.mockImplementationOnce(() => { requested.resolve(undefined); return checked.promise })
    harness.dialog.showMessageBox.mockImplementationOnce(({ signal }: { signal: AbortSignal }) => {
      checking.resolve(signal)
      return new Promise((resolve) => { signal.addEventListener('abort', () => { resolve({ response: 0 }) }, { once: true }) })
    }).mockImplementationOnce(() => {
      expect((harness.dialog.showMessageBox.mock.calls[0]![0] as { signal: AbortSignal }).signal.aborted).toBe(false)
      return Promise.resolve({ response: 0 })
    })
    const submenu = applicationMenuItems()
    const action = submenu.find(item => item.label === 'Check for Updates…')
    expect(action?.click).toBeTypeOf('function')
    // Electron supplies menu arguments that this callback does not consume.
    Reflect.apply(action!.click!, undefined, [])
    const prompt = Promise.resolve(invoke(DESKTOP_IPC.updatesOpen, 'app'))
    const signal = await checking.promise
    await requested.promise
    expect(signal.aborted).toBe(false)
    expect(harness.dialog.showMessageBox).toHaveBeenCalledTimes(1)
    expect(harness.updateCheck).toHaveBeenLastCalledWith(true)
    checked.resolve({ phase: 'idle' })
    await prompt
    expect(signal.aborted).toBe(true)
    expect(harness.dialog.showMessageBox).toHaveBeenLastCalledWith(expect.objectContaining({
      message: 'You’re up to date!', detail: 'Current version: 1.0.0',
    }))
  })

  it.each([
    { phase: 'available', version: '1.0.3' },
    { phase: 'idle' },
    { phase: 'error', failedOperation: 'check', message: 'Old feed unavailable' },
  ] satisfies DesktopUpdateState[])('discards a manual check result after switching channel: $phase', async (result) => {
    await readyForUpdate()
    const checked = Promise.withResolvers<DesktopUpdateState>()
    const requested = Promise.withResolvers<undefined>()
    harness.updateCheck.mockImplementationOnce(() => { requested.resolve(undefined); return checked.promise })
    harness.dialog.showMessageBox.mockResolvedValue({ response: 0 })
    const action = applicationMenuItems().find(item => item.label === 'Check for Updates…')
    Reflect.apply(action!.click!, undefined, [])
    const prompt = Promise.resolve(invoke(DESKTOP_IPC.updatesOpen, 'app'))
    await requested.promise
    await invoke(DESKTOP_IPC.updatesChannelSet, 'app', 'stable')
    checked.resolve(result)
    await prompt
    expect(harness.dialog.showMessageBox).toHaveBeenCalledTimes(1)
    expect(harness.updateDownload).not.toHaveBeenCalled()
    expect(harness.updateInstall).not.toHaveBeenCalled()
  })

  it('reports a manual check failure without offering a download', async () => {
    await readyForUpdate()
    harness.updateCheck.mockResolvedValueOnce({ phase: 'error', failedOperation: 'check', message: 'Feed unavailable' })
    harness.dialog.showMessageBox.mockResolvedValue({ response: 0 })
    await invoke(DESKTOP_IPC.updatesOpen, 'app')
    expect(harness.dialog.showMessageBox).toHaveBeenCalledTimes(2)
    expect(harness.dialog.showMessageBox).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'error',
      message: 'Could not check for updates. Please try again later.', technicalDetails: 'Feed unavailable' }))
    expect(harness.updateDownload).not.toHaveBeenCalled()
  })

  it('reports a stale download confirmation as a download failure', async () => {
    await readyForUpdate()
    harness.updateCheck.mockResolvedValueOnce({ phase: 'available', version: '1.0.1-nightly.1' })
    harness.updateDownload.mockRejectedValueOnce(new Error('desktop update: download confirmation is stale'))
    await invoke(DESKTOP_IPC.updatesOpen, 'app')
    expect(harness.dialog.showMessageBox).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'error',
      message: en.updateDownloadFailed, technicalDetails: 'desktop update: download confirmation is stale' }))
  })

  it('keeps policy failures silent while an ordinary update proceeds', async () => {
    harness.embeddedPolicy = { origin: 'https://policy.example.com',
      allowedPageOrigins: ['https://downloads.example.com'] }
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockImplementation(async () =>
      Response.json({ code: 500 }, { status: 503 })))
    await readyForUpdate()
    await vi.advanceTimersByTimeAsync(0)
    harness.dialog.showMessageBox.mockClear()
    harness.updateCheck.mockResolvedValueOnce({ phase: 'available', version: '1.0.1-nightly.1' })
    await invoke(DESKTOP_IPC.updatesOpen, 'app')
    const messages = harness.dialog.showMessageBox.mock.calls.map(call => (call.at(-1) as { message: string }).message)
    expect(messages).not.toContain(en.mandatoryUnavailable)
    expect(harness.updateDownload).toHaveBeenCalledExactlyOnceWith('1.0.1-nightly.1', 0)
  })

  it('does not wait for a pending policy request before proceeding with an ordinary update', async () => {
    harness.embeddedPolicy = { origin: 'https://policy.example.com',
      allowedPageOrigins: ['https://downloads.example.com'] }
    const policy = Promise.withResolvers<Response>()
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockImplementation(() => policy.promise))
    harness.updateCheck.mockResolvedValue({ phase: 'available', version: '1.0.1-nightly.1' })
    const operation = Promise.resolve().then(async () => {
      await readyForUpdate()
      await invoke(DESKTOP_IPC.updatesOpen, 'app')
    })
    try {
      await vi.waitFor(() => { expect(harness.updateDownload).toHaveBeenCalledWith('1.0.1-nightly.1', 0) })
    } finally {
      policy.resolve(Response.json({ code: 500 }, { status: 503 }))
      await operation
    }
  })

  it('lets a confirmed mandatory policy preempt an ordinary result dialog', async () => {
    harness.embeddedPolicy = { origin: 'https://policy.example.com',
      allowedPageOrigins: ['https://downloads.example.com'] }
    const policy = Promise.withResolvers<Response>()
    const available = Promise.withResolvers<AbortSignal>()
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockImplementation(() => policy.promise))
    harness.updateCheck.mockResolvedValue({ phase: 'available', version: '1.0.1-nightly.1' })
    harness.dialog.showMessageBox.mockImplementation(({ signal, message }: { signal?: AbortSignal; message: string }) => {
      if (message !== en.updateAvailable.replace('{version}', '1.0.1-nightly.1') || signal === undefined) return Promise.resolve({ response: 1 })
      available.resolve(signal)
      return new Promise((resolve) => { signal.addEventListener('abort', () => { resolve({ response: 0 }) }, { once: true }) })
    })
    await readyForUpdate()
    const submenu = applicationMenuItems()
    const action = submenu.find(item => item.label === 'Check for Updates…')
    Reflect.apply(action!.click!, undefined, [])
    const operation = Promise.resolve(invoke(DESKTOP_IPC.updatesOpen, 'app'))
    try {
      const signal = await available.promise
      policy.resolve(Response.json({ code: 40005,
        data: { show_content: { title: 'Update required', detail: 'Please update' },
          desktop_app_link: 'https://downloads.example.com/' } }))
      await harness.policyBlocked.promise
      expect(signal.aborted).toBe(true)
      await operation
      expect(harness.updateDownload).not.toHaveBeenCalled()
    } finally {
      policy.resolve(Response.json({ code: 500 }, { status: 503 }))
      await operation
    }
  })

  it.each([false, true])('handles a deferred authentication failure with popup permission %s', async (allow) => {
    configureTestAuthPopup(allow)
    harness.embeddedPolicy = { origin: 'https://policy.example.com', authentication: 'feishu-test', allowedAuthOrigins: ['https://login.example.com'],
      allowedPageOrigins: ['https://downloads.example.com'], intervalMs: 10_000, jitter: 0 }
    const request = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ code: 0, data: { biz_code: 0, biz_data: null } }))
      .mockResolvedValue(Response.json({ error: { code: 'UNAUTHENTICATED' } }, { status: 401 }))
    vi.stubGlobal('fetch', request)
    await readyForUpdate()
    await vi.advanceTimersByTimeAsync(0)
    const ordinaryResult = Promise.withResolvers<{ response: number }>()
    const ordinaryShown = Promise.withResolvers<undefined>()
    const policyShown = Promise.withResolvers<undefined>()
    harness.dialog.showMessageBox.mockImplementation(({ message }: { message: string }) => {
      if (message === en.updateCurrent) {
        ordinaryShown.resolve(undefined)
        return ordinaryResult.promise
      }
      if (message === en.policyLoginRequired) policyShown.resolve(undefined)
      return Promise.resolve({ response: 1 })
    })
    const operation = Promise.resolve(invoke(DESKTOP_IPC.updatesOpen, 'app'))
    await ordinaryShown.promise
    expect(harness.dialog.showMessageBox.mock.calls.map(call => (call.at(-1) as { message: string }).message))
      .not.toContain(en.policyLoginRequired)
    ordinaryResult.resolve({ response: 0 })
    await operation
    await vi.advanceTimersByTimeAsync(0)
    if (allow) await policyShown.promise
    else expect(harness.dialog.showMessageBox.mock.calls.map(call => (call.at(-1) as { message: string }).message))
      .not.toContain(en.policyLoginRequired)
    expect(testAuth.login).not.toHaveBeenCalled()
  })

  it('downloads on the first click and opens installation confirmation only after readiness', async () => {
    await readyForUpdate()
    harness.updateState = { phase: 'available', version: '1.0.1-nightly.1' }
    const downloading = Promise.withResolvers<DesktopUpdateState>()
    const started = Promise.withResolvers<undefined>()
    harness.updateDownload.mockImplementationOnce(async (version) => {
      harness.updateState = { phase: 'downloading', version }
      started.resolve(undefined)
      return downloading.promise
    })
    const action = invoke(DESKTOP_IPC.updatesOpen, 'app')
    await started.promise
    const repeated = invoke(DESKTOP_IPC.updatesOpen, 'app')
    await repeated
    expect(harness.dialog.showMessageBox).toHaveBeenCalledWith(expect.objectContaining({
      message: en.updateDownloadInProgress, detail: en.updateDownloadDetail,
    }))
    harness.dialog.showMessageBox.mockClear()
    const checks = harness.updateCheck.mock.calls.length
    const check = applicationMenuItems().find(item => item.label === en.checkUpdatesMenu)!.click as () => void
    check()
    await vi.waitFor(() => { expect(harness.dialog.showMessageBox).toHaveBeenCalledWith(expect.objectContaining({
      message: en.updateDownloadInProgress, detail: en.updateDownloadDetail, buttons: [en.updateClose],
    })) })
    expect(harness.updateCheck).toHaveBeenCalledTimes(checks)
    harness.shellDialog.isOpen = true
    check()
    expect(harness.shellDialog.focus).toHaveBeenCalled()
    expect(harness.dialog.showMessageBox).toHaveBeenCalledOnce()
    harness.shellDialog.isOpen = false
    expect(harness.updateDownload).toHaveBeenCalledExactlyOnceWith('1.0.1-nightly.1', 0)
    expect(harness.updateInstall).not.toHaveBeenCalled()
    downloading.resolve({ phase: 'ready', version: '1.0.1-nightly.1' })
    await Promise.all([action, repeated])
    expect(harness.updateInstall).toHaveBeenCalledExactlyOnceWith('1.0.1-nightly.1', 0)
    await harness.updateCheck()
    expect(harness.updateInstall).toHaveBeenCalledOnce()
  })

  it.each(['downloading', 'verifying'] as const)('explains %s when checking from the menu without another update operation', async (phase) => {
    await readyForUpdate()
    harness.updateState = { phase, version: '1.0.1-nightly.1', percent: 21 }
    const checks = harness.updateCheck.mock.calls.length
    const check = applicationMenuItems().find(item => item.label === en.checkUpdatesMenu)!.click as () => void
    check()
    await vi.waitFor(() => { expect(harness.dialog.showMessageBox).toHaveBeenCalledWith(expect.objectContaining({
      message: phase === 'downloading' ? en.updateDownloadInProgress : en.updateVerifying,
      detail: phase === 'downloading' ? en.updateDownloadDetail : '', buttons: [en.updateClose], cancelId: 0,
    })) })
    expect(harness.updateCheck).toHaveBeenCalledTimes(checks)
    expect(harness.updateDownload).not.toHaveBeenCalled()
    expect(harness.updateInstall).not.toHaveBeenCalled()
    expect(harness.updateState.phase).toBe(phase)
    check()
    await vi.waitFor(() => { expect(harness.dialog.showMessageBox).toHaveBeenCalledTimes(2) })
    expect(harness.updateCheck).toHaveBeenCalledTimes(checks)
    expect(harness.updateDownload).not.toHaveBeenCalled()
    expect(harness.updateInstall).not.toHaveBeenCalled()
    expect(harness.updateState.phase).toBe(phase)
  })

  it.each(['downloading', 'verifying'] as const)('falls back to native %s status without changing the message or restarting the update', async (phase) => {
    await readyForUpdate()
    harness.updateState = { phase, version: '1.0.1-nightly.1', percent: 21 }
    const checks = harness.updateCheck.mock.calls.length
    harness.dialog.showMessageBox.mockRejectedValueOnce(new Error('overlay unavailable'))
    await invoke(DESKTOP_IPC.updatesOpen, 'app')
    expect(harness.dialog.showMessageBox).toHaveBeenCalledTimes(2)
    const first: unknown = harness.dialog.showMessageBox.mock.calls[0]!.at(-1)
    expect(first).toEqual(expect.objectContaining(harness.dialog.showMessageBox.mock.calls[1]!.at(-1)))
    expect(first).toEqual(expect.objectContaining({
      type: 'info', message: phase === 'downloading' ? en.updateDownloadInProgress : en.updateVerifying,
      detail: phase === 'downloading' ? en.updateDownloadDetail : '', buttons: [en.updateClose],
    }))
    expect(console.error).toHaveBeenCalledWith(expect.objectContaining({ message: 'overlay unavailable' }))
    expect(harness.dialog.showErrorBox).not.toHaveBeenCalled()
    expect(harness.updateCheck).toHaveBeenCalledTimes(checks)
    expect(harness.updateDownload).not.toHaveBeenCalled()
    expect(harness.updateInstall).not.toHaveBeenCalled()
    expect(harness.updateState.phase).toBe(phase)
  })

  it('logs native status fallback failure without rejecting the user action', async () => {
    await readyForUpdate()
    harness.updateState = { phase: 'downloading', version: '1.0.1-nightly.1', percent: 21 }
    harness.dialog.showMessageBox.mockRejectedValueOnce(new Error('overlay unavailable'))
      .mockRejectedValueOnce(new Error('native unavailable'))
    await expect(invoke(DESKTOP_IPC.updatesOpen, 'app')).resolves.toBeUndefined()
    expect(console.error).toHaveBeenCalledWith(expect.objectContaining({ message: 'native unavailable' }))
    expect(harness.dialog.showErrorBox).not.toHaveBeenCalled()
    expect(harness.updateState.phase).toBe('downloading')
  })

  it('does not lock or stop tasks when restart confirmation is dismissed', async () => {
    const host = await readyForUpdate()
    harness.dialog.showMessageBox.mockResolvedValueOnce({ response: 1 })
    await expect(harness.prepareUpdate()).resolves.toBe(false)
    expect(host.updateTasks.mock.calls).toEqual([['inspect']])
    expect(host.stop).not.toHaveBeenCalled()
  })

  it('rechecks admission after approval and rejects work that started during confirmation', async () => {
    const host = await readyForUpdate()
    host.updateTasks.mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    harness.dialog.showMessageBox.mockResolvedValueOnce({ response: 0 })
    await expect(harness.prepareUpdate()).rejects.toThrow(/New tasks/u)
    expect(host.updateTasks.mock.calls).toEqual([['inspect'], ['lock'], ['unlock']])
    expect(host.stop).not.toHaveBeenCalled()
  })

  it('warns about active tasks and waits for a graceful Host exit after approval', async () => {
    const host = await readyForUpdate()
    host.updateTasks.mockResolvedValue(true)
    harness.dialog.showMessageBox.mockResolvedValueOnce({ response: 0 })
    const preparing = harness.prepareUpdate()
    await host.stopping.promise
    expect(harness.dialog.showMessageBox).toHaveBeenCalledWith(expect.objectContaining({
      message: 'Tasks are still in progress', buttons: ['Stop tasks and update', 'Update later'],
    }))
    expect(host.stop).toHaveBeenCalledWith(true)
    host.exited.resolve()
    await expect(preparing).resolves.toBe(true)
  })

  it('unlocks admission without stopping the Host when request draining fails', async () => {
    const host = await readyForUpdate()
    host.updateTasks.mockResolvedValueOnce(false).mockRejectedValueOnce(new Error('task inspection timed out'))
    harness.dialog.showMessageBox.mockResolvedValueOnce({ response: 0 })
    await expect(harness.prepareUpdate()).rejects.toThrow('task inspection timed out')
    expect(host.updateTasks.mock.calls).toEqual([['inspect'], ['lock'], ['unlock']])
    expect(host.stop).not.toHaveBeenCalled()
  })

  it.each([false, true])('waits for macOS to leave fullscreen before installation confirmation, mandatory: %s', async (mandatory) => {
    vi.stubGlobal('process', { ...process, platform: 'darwin' })
    if (mandatory) {
      harness.embeddedPolicy = { origin: 'https://policy.example.com', allowedPageOrigins: ['https://downloads.example.com'] }
      vi.stubGlobal('fetch', vi.fn(async () => Response.json({ code: 40005, data: {
        show_content: { title: 'Update required', detail: 'Please update' }, desktop_app_link: 'https://downloads.example.com/',
      } })))
    }
    const host = await readyForUpdate()
    if (mandatory) await harness.policyBlocked.promise
    const window = harness.windows[0]!
    const dialogOwner = mandatory ? harness.views.find(item => item.urls.includes('dsh-app://shell/mandatory-update.html'))! : window
    const baseline = { leave: window.listenerCount('leave-full-screen'), closed: window.listenerCount('closed') }
    window.fullscreen = true
    window.setFullScreen.mockImplementation(() => {})
    harness.dialog.showMessageBox.mockResolvedValueOnce({ response: 0 })
    const preparing = harness.prepareUpdate()
    await vi.waitFor(() => { expect(window.setFullScreen).toHaveBeenCalledWith(false) })
    expect(harness.dialog.showMessageBox).not.toHaveBeenCalled()
    if (mandatory) expect(harness.handlers.get(MANDATORY_IPC.status)!({ sender: dialogOwner.webContents, senderFrame: dialogOwner.webContents.mainFrame })).not.toHaveProperty('confirmation')
    expect(host.stop).not.toHaveBeenCalled()
    expect(host.updateTasks.mock.calls).toEqual([['inspect']])
    window.fullscreen = false
    window.emit('leave-full-screen')
    if (mandatory) await answerMandatory('install', dialogOwner)
    await host.stopping.promise
    host.exited.resolve()
    await expect(preparing).resolves.toBe(true)
    expect(window.listenerCount('leave-full-screen')).toBe(baseline.leave)
    expect(window.listenerCount('closed')).toBe(baseline.closed)
  })

  it('keeps the Host running after a fullscreen timeout and accepts a later retry', async () => {
    vi.stubGlobal('process', { ...process, platform: 'darwin' })
    const host = await readyForUpdate()
    const window = harness.windows[0]!
    window.fullscreen = true
    window.setFullScreen.mockImplementation(() => {})
    const preparing = harness.prepareUpdate()
    const rejected = expect(preparing).rejects.toMatchObject({ kind: 'fullscreen-timeout',
      message: 'Could not exit fullscreen. Exit fullscreen, then retry the update.' })
    await vi.waitFor(() => { expect(window.setFullScreen).toHaveBeenCalledWith(false) })
    await vi.advanceTimersByTimeAsync(5000)
    await rejected
    expect(harness.dialog.showMessageBox).not.toHaveBeenCalled()
    expect(host.updateTasks.mock.calls).toEqual([['inspect']])
    expect(host.stop).not.toHaveBeenCalled()
    window.setFullScreen.mockImplementation((flag) => { window.fullscreen = flag; window.emit('leave-full-screen') })
    harness.dialog.showMessageBox.mockResolvedValueOnce({ response: 0 })
    const retrying = harness.prepareUpdate()
    await host.stopping.promise
    host.exited.resolve()
    await expect(retrying).resolves.toBe(true)
  })

  it.each([false, true])('cancels installation when the fullscreen product window closes, mandatory: %s', async (mandatory) => {
    vi.stubGlobal('process', { ...process, platform: 'darwin' })
    if (mandatory) {
      harness.embeddedPolicy = { origin: 'https://policy.example.com', allowedPageOrigins: ['https://downloads.example.com'] }
      vi.stubGlobal('fetch', vi.fn(async () => Response.json({ code: 40005, data: {
        show_content: { title: 'Update required', detail: 'Please update' }, desktop_app_link: 'https://downloads.example.com/',
      } })))
    }
    const host = await readyForUpdate()
    if (mandatory) await harness.policyBlocked.promise
    const window = harness.windows[0]!
    const baseline = { leave: window.listenerCount('leave-full-screen'), closed: window.listenerCount('closed') }
    window.fullscreen = true
    window.setFullScreen.mockImplementation(() => {})
    const preparing = harness.prepareUpdate()
    await vi.waitFor(() => { expect(window.setFullScreen).toHaveBeenCalledWith(false) })
    window.destroy()
    await expect(preparing).resolves.toBe(false)
    expect(harness.dialog.showMessageBox).not.toHaveBeenCalled()
    expect(host.stop).not.toHaveBeenCalled()
    expect(window.listenerCount('leave-full-screen')).toBe(baseline.leave)
  })

  it('waits for Platform storage cleanup before the installer takes over', async () => {
    const host = await readyForUpdate()
    harness.dialog.showMessageBox.mockResolvedValueOnce({ response: 0 })
    const cleanup = harness.deferPlatformClose()
    const preparing = harness.prepareUpdate()
    await vi.waitFor(() => { expect(harness.platformCloseAndWait).toHaveBeenCalledOnce() })
    expect(host.updateTasks).toHaveBeenLastCalledWith('lock')
    expect(host.stop).not.toHaveBeenCalled()
    cleanup.resolve()
    await host.stopping.promise
    expect(host.stop).toHaveBeenCalledWith(true)
    host.exited.resolve()
    await expect(preparing).resolves.toBe(true)
  })

  it.each(['accepted', 'failed'] as const)('settles analytics intake before locking API admission and continues after intake failure: %s', async (outcome) => {
    const host = await readyForUpdate()
    await vi.waitFor(() => { expect(harness.analytics).toHaveBeenCalledWith(expect.objectContaining({ eventName: 'desktop_app_launch' })) })
    const intake = Promise.withResolvers<undefined>()
    harness.analytics.mockImplementationOnce(() => intake.promise)
    harness.dialog.showMessageBox.mockResolvedValueOnce({ response: 0 })
    const preparing = harness.prepareUpdate()
    await vi.waitFor(() => { expect(harness.analytics).toHaveBeenLastCalledWith(expect.objectContaining({ eventName: 'desktop_upgrade_install_restart_click' })) })
    expect(host.updateTasks.mock.calls).toEqual([['inspect']])
    expect(host.stop).not.toHaveBeenCalled()
    if (outcome === 'accepted') intake.resolve(undefined)
    else intake.reject(new Error('local analytics intake timed out'))
    await host.stopping.promise
    host.exited.resolve()
    await expect(preparing).resolves.toBe(true)
  })

  it('reports a Platform storage cleanup failure as preparation failure without stopping the Host', async () => {
    const host = await readyForUpdate()
    harness.dialog.showMessageBox.mockResolvedValueOnce({ response: 0 })
    const cleanup = harness.deferPlatformClose()
    const preparing = harness.prepareUpdate()
    await vi.waitFor(() => { expect(harness.platformCloseAndWait).toHaveBeenCalledOnce() })
    cleanup.reject(new Error('platform storage cleanup failed'))
    await expect(preparing).rejects.toThrow('platform storage cleanup failed')
    expect(host.updateTasks.mock.calls).toEqual([['inspect'], ['lock'], ['unlock']])
    expect(host.stop).not.toHaveBeenCalled()
  })

  async function answerMandatory(action: 'install' | 'later', modal = harness.windows[0]!) {
    const event = { sender: modal.webContents, senderFrame: modal.webContents.mainFrame }
    await vi.waitFor(() => {
      expect(harness.handlers.get(MANDATORY_IPC.status)!(event)).toHaveProperty('confirmation')
    })
    const view = harness.handlers.get(MANDATORY_IPC.status)!(event) as { confirmation: { version: string; revision: number } }
    await harness.handlers.get(MANDATORY_IPC.action)!(event, action, view.confirmation.version, view.confirmation.revision)
  }

  it.each(['inspection', 'dialog'] as const)('closes the main window and cancels the pending quit %s when the installer quits Electron', async (pendingPhase) => {
    harness.embeddedPolicy = { origin: 'https://policy.example.com', allowedPageOrigins: ['https://downloads.example.com'] }
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ code: 40005, data: {
      show_content: { title: 'Update required', detail: 'Please update' }, desktop_app_link: 'https://downloads.example.com/',
    } })))
    const host = await readyWorkspace()
    await harness.policyBlocked.promise
    const inspected = Promise.withResolvers<{ activeTasks: boolean; scheduledTasks: boolean }>()
    const answered = Promise.withResolvers<Electron.MessageBoxReturnValue>()
    host.inspectQuit.mockReturnValue(inspected.promise)
    harness.dialog.showMessageBox.mockReturnValue(answered.promise)
    harness.app.quit()
    await vi.advanceTimersByTimeAsync(0)
    expect(host.inspectQuit).toHaveBeenCalledOnce()
    if (pendingPhase === 'dialog') {
      inspected.resolve({ activeTasks: true, scheduledTasks: true })
      await vi.advanceTimersByTimeAsync(0)
      expect(harness.dialog.showMessageBox).toHaveBeenCalledOnce()
    }
    const modal = harness.windows[0]!
    const preparing = harness.prepareUpdate()
    await answerMandatory('install')
    await host.stopping.promise
    host.exited.resolve()
    await expect(preparing).resolves.toBe(true)
    harness.closeWindowsOnQuit = true
    const disposal = harness.deferPlatformDispose()
    harness.app.quit()
    await harness.quitCompleted.promise
    expect(modal.isDestroyed()).toBe(true)
    expect(harness.app.quit).toHaveBeenCalledTimes(2)
    // The installer owns the exit, so Platform cleanup starts without holding the quit open.
    expect(harness.platformDispose).toHaveBeenCalledOnce()
    inspected.resolve({ activeTasks: true, scheduledTasks: true })
    answered.resolve({ response: 0, checkboxChecked: false })
    await vi.advanceTimersByTimeAsync(0)
    expect(harness.dialog.showMessageBox).toHaveBeenCalledTimes(pendingPhase === 'dialog' ? 1 : 0)
    expect(harness.platformDispose).toHaveBeenCalledOnce()
    expect(harness.app.quit).toHaveBeenCalledTimes(2)
    disposal.resolve()
  })

  it.each([false, true])('restores a cleanly stopped Host after installer failure and retains mandatory blocking: %s', async (mandatory) => {
    if (mandatory) {
      harness.embeddedPolicy = { origin: 'https://policy.example.com', allowedPageOrigins: ['https://downloads.example.com'] }
      vi.stubGlobal('fetch', vi.fn(async () => Response.json({ code: 40005, data: {
        show_content: { title: 'Update required', detail: 'Please update' }, desktop_app_link: 'https://downloads.example.com/',
      } })))
    }
    const host = await readyForUpdate()
    if (mandatory) await harness.policyBlocked.promise
    harness.dialog.showMessageBox.mockResolvedValueOnce({ response: 0 })
    const preparing = harness.prepareUpdate()
    if (mandatory) await answerMandatory('install')
    await host.stopping.promise
    host.exited.resolve()
    await expect(preparing).resolves.toBe(true)
    harness.dialog.showMessageBox.mockResolvedValue({ response: 1 })
    const restarted = harness.nextHostStart()
    harness.publishUpdate({ phase: 'error', version: '1.0.1-nightly.1', failedOperation: 'install', message: 'Installer failed' })
    await restarted
    expect(fileDrag.install).toHaveBeenCalledTimes(2)
    const replacement = harness.hosts[1]!
    replacement.url = 'http://127.0.0.1:3099/?token=replacement'
    if (mandatory) replacement.updateTasks.mockResolvedValue(true)
    const retry = harness.prepareUpdate()
    expect(replacement.updateTasks).not.toHaveBeenCalled()
    replacement.ready.resolve()
    await vi.waitFor(() => { expect(harness.windows[0]!.urls).toEqual(['dsh-app://app/', 'dsh-app://app/']) })
    await expect(Promise.resolve(invoke(DESKTOP_IPC.boot))).resolves.toEqual({ injections: [], streamBaseUrl: 'http://127.0.0.1:3099', ownsHost: true, forwardedPorts: [] })
    if (mandatory) await answerMandatory('later')
    await expect(retry).resolves.toBe(false)
    expect(replacement.updateTasks.mock.calls).toEqual([['inspect']])
    expect(replacement.stop).not.toHaveBeenCalled()
    if (mandatory) {
      expect(harness.windows).toHaveLength(1)
      expect(harness.windows[0]!.isDestroyed()).toBe(false)
    }
  })

  it.each([false, true])('restores a confirmed non-graceful exit without approving installation, mandatory: %s', async (mandatory) => {
    if (mandatory) {
      harness.embeddedPolicy = { origin: 'https://policy.example.com', allowedPageOrigins: ['https://downloads.example.com'] }
      vi.stubGlobal('fetch', vi.fn(async () => Response.json({ code: 40005, data: {
        show_content: { title: 'Update required', detail: 'Please update' }, desktop_app_link: 'https://downloads.example.com/',
      } })))
    }
    const host = await readyForUpdate()
    if (mandatory) await harness.policyBlocked.promise
    harness.dialog.showMessageBox.mockResolvedValueOnce({ response: 0 })
    const preparing = harness.prepareUpdate()
    const rejected = expect(preparing).rejects.toMatchObject(new DesktopUpdatePreparationError('stop-failed', en.updateStopFailed, 'Task teardown failed after child exit'))
    if (mandatory) await answerMandatory('install')
    await host.stopping.promise
    host.exited.reject(new DesktopHostUncleanExitError('Task teardown failed after child exit'))
    await rejected
    expect(host.updateTasks.mock.calls).toEqual([['inspect'], ['lock']])
    harness.dialog.showMessageBox.mockResolvedValue({ response: 1 })
    const restarted = harness.nextHostStart()
    harness.publishUpdate({ phase: 'error', version: '1.0.1-nightly.1', failedOperation: 'install', message: 'Task teardown failed' })
    await restarted
    const replacement = harness.hosts[1]!
    if (mandatory) replacement.updateTasks.mockResolvedValue(true)
    const retry = harness.prepareUpdate()
    expect(replacement.updateTasks).not.toHaveBeenCalled()
    replacement.ready.resolve()
    await vi.waitFor(() => { expect(harness.windows[0]!.urls).toEqual(['dsh-app://app/', 'dsh-app://app/']) })
    if (mandatory) await answerMandatory('later')
    await expect(retry).resolves.toBe(false)
    expect(replacement.updateTasks.mock.calls).toEqual([['inspect']])
    expect(replacement.stop).not.toHaveBeenCalled()
    if (mandatory) {
      expect(harness.windows).toHaveLength(1)
      expect(harness.windows[0]!.isDestroyed()).toBe(false)
    }
  })

  it('does not replace a Host whose failed stop has not confirmed process exit', async () => {
    const host = await readyForUpdate()
    harness.dialog.showMessageBox.mockResolvedValueOnce({ response: 0 })
    const preparing = harness.prepareUpdate()
    const rejected = expect(preparing).rejects.toThrow('child did not exit')
    await host.stopping.promise
    host.exited.reject(new Error('child did not exit'))
    await rejected
    harness.dialog.showMessageBox.mockResolvedValue({ response: 1 })
    harness.publishUpdate({ phase: 'error', version: '1.0.1-nightly.1', failedOperation: 'install', message: 'child did not exit' })
    await expect(harness.prepareUpdate()).rejects.toThrow('Task status is unavailable')
    expect(harness.hosts).toHaveLength(1)
    expect(host.updateTasks.mock.calls).toEqual([['inspect'], ['lock'], ['unlock']])
  })

  it('reports replacement startup failure without authorizing installation or retrying automatically', async () => {
    const host = await readyForUpdate()
    harness.dialog.showMessageBox.mockResolvedValueOnce({ response: 0 })
    const preparing = harness.prepareUpdate()
    const rejected = expect(preparing).rejects.toMatchObject(new DesktopUpdatePreparationError('stop-failed', en.updateStopFailed, 'Task teardown failed after child exit'))
    await host.stopping.promise
    host.exited.reject(new DesktopHostUncleanExitError('Task teardown failed after child exit'))
    await rejected
    harness.dialog.showMessageBox.mockResolvedValue({ response: 1 })
    const restarted = harness.nextHostStart()
    harness.publishUpdate({ phase: 'error', version: '1.0.1-nightly.1', failedOperation: 'install', message: 'Task teardown failed' })
    await restarted
    const replacement = harness.hosts[1]!
    harness.dialog.showMessageBox.mockImplementation(() => { harness.dialogShown.resolve(); return new Promise(() => {}) })
    replacement.ready.reject(new Error('replacement startup failed'))
    replacement.exited.resolve()
    await harness.dialogShown.promise
    expect(harness.dialog.showMessageBox.mock.calls.some(call =>
      (call.at(-1) as MessageBoxOptions).detail?.includes('replacement startup failed'))).toBe(true)
    await expect(harness.prepareUpdate()).rejects.toThrow('replacement startup failed')
    expect(harness.hosts).toHaveLength(2)
  })

  it('opens fatal recovery when the replacement page cannot reload', async () => {
    const host = await readyForUpdate()
    harness.dialog.showMessageBox.mockResolvedValueOnce({ response: 0 })
    const preparing = harness.prepareUpdate()
    await host.stopping.promise
    host.exited.resolve()
    await expect(preparing).resolves.toBe(true)
    const window = harness.windows[0]!
    vi.spyOn(window, 'loadURL').mockRejectedValueOnce(new Error('replacement page failed to load'))
    harness.dialog.showMessageBox.mockImplementation((options: MessageBoxOptions) => {
      if (options.detail?.includes('replacement page failed to load')) {
        harness.dialogShown.resolve()
        return new Promise(() => {})
      }
      return Promise.resolve({ response: 1 })
    })
    const restarted = harness.nextHostStart()
    harness.publishUpdate({ phase: 'error', version: '1.0.1-nightly.1', failedOperation: 'install', message: 'Installer failed' })
    await restarted
    harness.hosts[1]!.ready.resolve()
    await harness.dialogShown.promise
    expect(harness.dialog.showMessageBox.mock.calls.some(call =>
      (call.at(-1) as MessageBoxOptions).detail?.includes('replacement page failed to load'))).toBe(true)
  })

  it('reports a window construction failure without requiring a window', async () => {
    const shown = Promise.withResolvers<undefined>()
    harness.dialog.showMessageBox.mockImplementation(() => { shown.resolve(undefined); return new Promise(() => {}) })
    harness.failWindow(new Error('window creation failed'))
    await import('../src/main.ts')
    await shown.promise
    expect(harness.windows).toHaveLength(0)
    expect((harness.dialog.showMessageBox.mock.calls[0]![0] as MessageBoxOptions).detail).toContain('window creation failed')
  })

  it('accepts Web fatal reports only from the primary application frame', async () => {
    await import('../src/main.ts')
    await harness.preparing.promise
    const window = harness.windows[0]!
    const frame = { url: 'dsh-app://app/' }
    Object.assign(window.webContents, { mainFrame: frame })
    const handler = harness.handlers.get(DESKTOP_IPC.bootFailed)! as (event: unknown, message: unknown) => void
    const event = { sender: window.webContents, senderFrame: frame }
    expect(() => { handler({ ...event, senderFrame: { url: 'https://other.example/' } }, 'untrusted') }).toThrow('unowned renderer')
    expect(() => { handler({ ...event, senderFrame: { ...frame } }, 'subframe') }).toThrow('non-primary frame')
    expect(() => { handler(event, {}) }).toThrow('must be text')
    expect(harness.dialog.showMessageBox).not.toHaveBeenCalled()
    handler(event, 'client mount failed')
    await harness.dialogShown.promise
    expect((harness.dialog.showMessageBox.mock.calls[0]![0] as MessageBoxOptions).detail).toContain('client mount failed')
    expect((harness.dialog.showMessageBox.mock.calls[0]![0] as MessageBoxOptions).detail).toContain(join(harness.app.getPath('logs'), 'crash-test.log'))
    expect(writeCrashReport).toHaveBeenCalledWith(harness.app.getPath('logs'), expect.objectContaining({ source: 'web-boot', phase: 'startup' }))
    expect(window.urls).toEqual(['dsh-app://app/'])
  })

  it('ignores subresource failures and navigation cancellation but reports a failed main document', async () => {
    await import('../src/main.ts')
    await harness.preparing.promise
    const window = harness.windows[0]!
    window.webContents.emit('did-fail-load', {}, -2, 'failed', 'dsh-app://app/image.png', false)
    window.webContents.emit('did-fail-load', {}, -3, 'aborted', 'dsh-app://app/', true)
    expect(harness.dialog.showMessageBox).not.toHaveBeenCalled()
    window.webContents.emit('did-fail-load', {}, -2, 'failed', 'dsh-app://app/', true)
    await harness.dialogShown.promise
    expect((harness.dialog.showMessageBox.mock.calls[0]![0] as MessageBoxOptions).detail).toContain('Desktop page failed to load')
    expect(writeCrashReport).toHaveBeenCalledWith(harness.app.getPath('logs'), expect.objectContaining({ source: 'renderer' }))
  })

  it('offers all recovery choices when resources fail before the Host starts', async () => {
    await import('../src/main.ts')
    await harness.preparing.promise
    harness.prepared.reject(new Error('runtime resources missing'))
    await harness.dialogShown.promise
    expect((harness.dialog.showMessageBox.mock.calls[0]![0] as MessageBoxOptions).detail).toContain('runtime resources missing')
    expect((harness.dialog.showMessageBox.mock.calls[0]![0] as MessageBoxOptions).buttons).toEqual(['Exit', 'Restart', 'Disable third-party plugins, back up profile patch, and restart', 'Get diagnostic report'])
    expect(harness.windows[0]!.urls).toEqual(['dsh-app://app/'])
  })

  it.each(['preload', 'renderer'])('retains the document after a fatal %s failure and reports only the first error', async (kind) => {
    await import('../src/main.ts')
    await harness.preparing.promise
    const window = harness.windows[0]!
    if (kind === 'preload') window.webContents.emit('preload-error', {}, 'preload-app.cjs', new Error('preload unavailable'))
    else window.webContents.emit('render-process-gone', {}, { reason: 'crashed' })
    window.webContents.emit('preload-error', {}, 'preload-app.cjs', new Error('secondary failure'))
    harness.prepared.reject(new Error('backend also failed'))
    await harness.dialogShown.promise
    expect(harness.dialog.showMessageBox).toHaveBeenCalledOnce()
    expect((harness.dialog.showMessageBox.mock.calls[0]![0] as MessageBoxOptions).detail).not.toContain('secondary failure')
    expect(window.urls).toEqual(['dsh-app://app/'])
  })

  it('ignores clean renderer exits and exits of a destroyed window', async () => {
    await import('../src/main.ts')
    await harness.preparing.promise
    const window = harness.windows[0]!
    window.webContents.emit('render-process-gone', {}, { reason: 'clean-exit' })
    window.destroy()
    window.webContents.emit('render-process-gone', {}, { reason: 'crashed' })
    await vi.advanceTimersByTimeAsync(0)
    expect(harness.dialog.showMessageBox).not.toHaveBeenCalled()
  })

  it('reports a rejected document load without navigating to a recovery page', async () => {
    const shown = Promise.withResolvers<undefined>()
    harness.dialog.showMessageBox.mockImplementation(() => { shown.resolve(undefined); return new Promise(() => {}) })
    vi.spyOn(harness.FakeWindow.prototype, 'loadURL').mockRejectedValueOnce(new Error('document missing'))
    await import('../src/main.ts')
    await shown.promise
    expect(harness.dialog.showMessageBox).toHaveBeenCalledOnce()
    expect((harness.dialog.showMessageBox.mock.calls[0]![0] as MessageBoxOptions).detail).toContain('document missing')
    expect(harness.hosts).toHaveLength(0)
  })

  it('writes operation history under the instance userData instead of the shared logs directory', async () => {
    await import('../src/main.ts')
    await harness.preparing.promise
    harness.prepared.resolve()
    await harness.hostStarted.promise
    const record = parsePluginOperationRecord({ runId: 'c254ab28-97c9-4382-95e6-2db9c66f98c8', transportDropped: 0,
      operation: { id: 'c254ab28-97c9-4382-95e6-2db9c66f98c9', time: '2026-10-20T00:00:00.000Z',
        reason: 'bundle', phase: 'started', target: 'test', stage: 'enable' } })!
    harness.hosts[0]!.onPluginOperation!(record)
    const file = join(harness.app.getPath('userData'), 'plugin-operations', 'operations.jsonl')
    await vi.waitFor(() => { expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(record) })
    expect(existsSync(join(harness.app.getPath('logs'), 'plugin-operations'))).toBe(false)
  })

  it('writes the Host\'s own diagnostic into a startup-phase crash report when the Host reports a fatal error before ready', async () => {
    await import('../src/main.ts')
    await harness.preparing.promise
    harness.prepared.resolve()
    await harness.hostStarted.promise
    const host = harness.hosts[0]!
    const diagnostic = "Error: profile has no cordis.yml\n    at loadProfileDirectory (app-boot/lib/index.js:12:3) {\n  code: 'ENOENT',\n  path: '/profiles/desktop/cordis.yml'\n}"
    // DesktopHostProcess.fail() rejects start() and calls onFailure with the same error object.
    const failure = new DesktopHostFatalError('profile has no cordis.yml', diagnostic)
    host.onFailure!(failure)
    host.ready.reject(failure)
    await host.stopping.promise
    host.exited.resolve()
    await harness.dialogShown.promise
    const [directory, report] = vi.mocked(writeCrashReport).mock.calls[0]!
    expect(directory).toBe(harness.app.getPath('logs'))
    expect(report.source).toBe('host')
    expect(report.phase).toBe('startup')
    expect(report.error).toBeInstanceOf(DesktopHostFatalError)
    expect(report.hostDiagnostic).toBe(diagnostic)
    expect(runOperationReportJob).toHaveBeenCalledWith({
      reportPath: join(harness.app.getPath('logs'), 'crash-test.log'), directory: join(harness.app.getPath('userData'), 'plugin-operations'),
      limits: { bytes: 65536, recordBytes: 4096, records: 100, outputBytes: 65536 }, journal: null,
    }, { timeoutMs: 500, cancellationGraceMs: 100 }, expect.any(AbortSignal))
    expect((harness.dialog.showMessageBox.mock.calls[0]![0] as MessageBoxOptions).detail).toContain('profile has no cordis.yml')
  })

  it('attaches the primary window\'s error-level console output to a running-phase Host crash report', async () => {
    harness.dialog.showMessageBox.mockResolvedValue({ response: 0, checkboxChecked: false })
    await import('../src/main.ts')
    await harness.preparing.promise
    harness.prepared.resolve()
    await harness.hostStarted.promise
    const host = harness.hosts[0]!
    host.ready.resolve()
    await Promise.resolve(invoke(DESKTOP_IPC.boot))
    const window = harness.windows[0]!
    window.webContents.emit('console-message', { level: 'info', message: 'boot ok', sourceId: 'dsh-app://app/assets/entry.js', lineNumber: 1 })
    window.webContents.emit('console-message', {
      level: 'error', message: 'client-modules: bundle script plugins/??a/client.js&rev=1 failed to load',
      sourceId: 'dsh-app://app/assets/entry.js', lineNumber: 12,
    })
    host.onFailure!(new Error('ocean desktop host exited with 1: fatal uncaught exception: ENOENT'))
    await host.stopping.promise
    expect(writeCrashReport).toHaveBeenCalledOnce()
    const [directory, report] = vi.mocked(writeCrashReport).mock.calls[0]!
    expect(directory).toBe(harness.app.getPath('logs'))
    expect(report.source).toBe('host')
    expect(report.phase).toBe('running')
    expect(report.error).toBeInstanceOf(Error)
    expect((report.error as Error).message).toContain('fatal uncaught exception: ENOENT')
    expect(report.rendererConsole).toEqual(['dsh-app://app/assets/entry.js:12 client-modules: bundle script plugins/??a/client.js&rev=1 failed to load'])
    expect(report.app).toMatchObject({ name: 'Desktop test', version: '1.0.0', platform: process.platform, locale: 'en' })
    expect(report.time).toBeInstanceOf(Date)
    host.exited.resolve()
    await harness.quitCompleted.promise
  })

  it.each([{ rejectCleanup: false, stuck: false }, { rejectCleanup: true, stuck: false },
    { rejectCleanup: true, stuck: true }])('waits for the diagnostic Worker (policy rejects=$rejectCleanup, stuck=$stuck)', async ({ rejectCleanup, stuck }) => {
    harness.embeddedPolicy = { origin: 'https://policy.example.com', authentication: 'feishu-test',
      allowedAuthOrigins: ['https://login.example.com'], allowedPageOrigins: ['https://downloads.example.com'] }
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockImplementation(async () =>
      Response.json({ error: { code: 'UNAUTHENTICATED' } }, { status: 401 })))
    let finishReport!: () => void
    let reportSignal: AbortSignal | undefined
    let workerExited = false
    const report = new Promise<{ appended: boolean; timedOut: boolean; cancelled: boolean }>((resolve) => {
      finishReport = () => { workerExited = true; resolve({ appended: false, timedOut: false, cancelled: true }) }
    })
    vi.mocked(runOperationReportJob).mockImplementationOnce((_input, _options, signal) => {
      reportSignal = signal
      return report
    })
    let finishPolicy!: () => void
    let failPolicy!: (error: Error) => void
    const policy = new Promise<void>((resolve, reject) => { finishPolicy = resolve; failPolicy = reject })
    testAuth.dispose.mockImplementationOnce(() => policy)
    const failure = new Error('policy Session storage cleanup failed')
    const host = await readyForUpdate()
    let quitCompleted = false
    void harness.quitCompleted.promise.then(() => { quitCompleted = true })
    try {
      const window = harness.windows[0]!
      window.webContents.emit('render-process-gone', {}, { reason: 'crashed' })
      await harness.dialogShown.promise
      expect(runOperationReportJob).toHaveBeenCalledOnce()
      host.exited.resolve()
      window.emit('session-end', { reasons: ['shutdown'] })
      harness.app.quit()
      await vi.advanceTimersByTimeAsync(0)
      expect(testAuth.dispose).toHaveBeenCalledOnce()
      expect(reportSignal?.aborted).toBe(true)
      expect(quitCompleted).toBe(false)
      if (rejectCleanup) failPolicy(failure)
      else finishPolicy()
      await vi.advanceTimersByTimeAsync(0)
      if (rejectCleanup) expect(console.error).toHaveBeenCalledWith(failure)
      expect(workerExited).toBe(false)
      expect(quitCompleted).toBe(false)
      if (stuck) {
        await vi.advanceTimersByTimeAsync(499)
        expect(quitCompleted).toBe(false)
        await vi.advanceTimersByTimeAsync(1)
        expect(workerExited).toBe(false)
        expect(console.error).toHaveBeenCalledWith('ocean desktop: operation report Worker has not exited; continuing shutdown')
      } else {
        finishReport()
        await vi.advanceTimersByTimeAsync(0)
      }
      expect(quitCompleted).toBe(true)
    } finally {
      finishPolicy()
      finishReport()
      host.exited.resolve()
      await vi.advanceTimersByTimeAsync(0)
      await harness.quitCompleted.promise
    }
  })

  it.each([{ response: 0, stuck: false }, { response: 1, stuck: false }, { response: 2, stuck: false },
    { response: 0, stuck: true }])('waits for Host exit and bounds Worker cleanup for recovery $response (stuck=$stuck)', async ({ response, stuck }) => {
    let finishReport!: (result: { appended: boolean; timedOut: boolean; cancelled: boolean }) => void
    let reportSignal: AbortSignal | undefined
    vi.mocked(runOperationReportJob).mockImplementationOnce(async (_input, _options, signal) => {
      reportSignal = signal
      return new Promise((resolve) => { finishReport = resolve })
    })
    harness.dialog.showMessageBox.mockResolvedValue({ response, checkboxChecked: false })
    await import('../src/main.ts')
    await harness.preparing.promise
    harness.prepared.resolve()
    await harness.hostStarted.promise
    const host = harness.hosts[0]!
    host.ready.resolve()
    await Promise.resolve(invoke(DESKTOP_IPC.boot))
    host.onFailure!(new Error('backend exited'))
    await host.stopping.promise
    expect(harness.app.relaunch).not.toHaveBeenCalled()
    expect(harness.disableAllPlugins).not.toHaveBeenCalled()
    host.exited.resolve()
    await vi.advanceTimersByTimeAsync(0)
    expect(reportSignal?.aborted).toBe(true)
    expect(harness.app.quit).not.toHaveBeenCalled()
    if (stuck) await vi.advanceTimersByTimeAsync(500)
    else finishReport({ appended: false, timedOut: false, cancelled: true })
    await harness.quitCompleted.promise
    if (stuck) {
      expect(console.error).toHaveBeenCalledWith('ocean desktop: operation report Worker has not exited; continuing shutdown')
      finishReport({ appended: false, timedOut: false, cancelled: true })
    }
    expect(harness.app.relaunch).toHaveBeenCalledTimes(response === 0 ? 0 : 1)
    expect(harness.disableAllPlugins).toHaveBeenCalledTimes(response === 2 ? 1 : 0)
    if (response === 2) {
      expect(console.info).toHaveBeenCalledWith('Desktop profile recovery completed:', {
        profilePatchBackup: 'desktop-test-profile/cordis.patch.yml.bak-1789555200000', homePatch: 'unchanged',
      })
    } else {
      expect(console.info).not.toHaveBeenCalled()
    }
    expect(harness.dialog.showMessageBox).toHaveBeenCalledOnce()
    expect(harness.windows[0]!.urls).toEqual(['dsh-app://app/'])
  })

  it('creates the Host only after the login-shell read and ends the read on quit', async () => {
    let finishRead!: () => void
    const read = new Promise<void>((resolve) => { finishRead = resolve })
    harness.loginShell.mockImplementation(async (base) => { await read; return harness.readLoginShell(base) })
    await import('../src/main.ts')
    await harness.preparing.promise
    const boot = invoke(DESKTOP_IPC.boot)
    harness.prepared.resolve()
    await vi.advanceTimersByTimeAsync(0)
    expect(harness.hosts).toHaveLength(0)
    finishRead()
    await harness.hostStarted.promise
    expect(harness.hosts[0]!.environment?.OCEAN_TEST_LOGIN_SHELL).toBe('login')
    harness.hosts[0]!.ready.resolve()
    await Promise.all([boot, harness.navigated.promise])
    const { signal } = harness.loginShell.mock.calls[0]![2]
    expect(signal?.aborted).toBe(false)
    harness.app.emit('will-quit')
    expect(signal?.aborted).toBe(true)
  })

  it('prepares recovery offscreen and starts one Host before choosing the first visible window', async () => {
    await import('../src/main.ts')
    await harness.preparing.promise
    expect(harness.windows).toHaveLength(1)
    const window = harness.windows[0]!
    expect(window.options.show).toBe(false)
    expect(window.show).not.toHaveBeenCalled()
    expect(window.urls).toEqual(['dsh-app://app/'])
    expect(harness.hosts).toHaveLength(0)
    const retry = invoke(DESKTOP_IPC.boot)
    const secondRetry = invoke(DESKTOP_IPC.boot)
    harness.prepared.resolve()
    await harness.hostStarted.promise
    expect(harness.hosts).toHaveLength(1)
    expect(window.urls).toEqual(['dsh-app://app/'])
    harness.hosts[0]!.ready.resolve()
    await Promise.all([retry, secondRetry, harness.navigated.promise])
    expect(harness.applyRelease).toHaveBeenCalledTimes(1)
    expect(harness.hosts[0]).toMatchObject({
      node: process.execPath,
      runtime: join(harness.app.getAppPath(), 'ocean'),
      primaryRuntime: join('desktop-test-resources', 'runtime', 'primary-runtime'),
      profile: 'desktop-test-profile',
    })
    expect(harness.hosts[0]!.environment).not.toBe(process.env)
    expect(harness.hosts[0]!.environment?.OCEAN_CLIENT_VERSION).toBe('1.2.3')
    expect(harness.hosts[0]!.environment?.OCEAN_TEST_LOGIN_SHELL).toBe('login')
    expect(console.warn).toHaveBeenCalledWith('desktop login shell: /account/shell failed (timeout)')
    expect(harness.analytics).toHaveBeenCalledExactlyOnceWith({ eventName: 'desktop_app_launch', timestamp: Date.now(), attributes: {} })
    expect(harness.hosts[0]!.start).toHaveBeenCalledTimes(1)
    expect(harness.windows).toHaveLength(1)
    expect(window.urls).toEqual(['dsh-app://app/'])
  })

  it('prepares an independent plugin profile for the unpackaged Host', async () => {
    harness.app.isPackaged = false
    vi.stubEnv('OCEAN_DESKTOP_OCEAN_DIR', undefined)
    await import('../src/main.ts')
    await harness.preparing.promise
    harness.prepared.resolve()
    await harness.hostStarted.promise
    const project = join(harness.app.getAppPath(), '.desktop-build', 'development', 'project')
    expect(harness.hosts[0]).toMatchObject({ node: join('test-primary-runtime', 'dependencies', 'node', 'bin', 'node'), runtime: project,
      primaryRuntime: 'test-primary-runtime', profile: 'desktop-test-profile' })
    expect(harness.applyRelease).toHaveBeenCalledOnce()
    harness.hosts[0]!.ready.resolve()
    await harness.navigated.promise
    expect(harness.dialog.showErrorBox).not.toHaveBeenCalled()
  })

  it('fails an unpackaged launch that receives no primary runtime directory', async () => {
    harness.app.isPackaged = false
    vi.stubEnv('OCEAN_DESKTOP_PRIMARY_RUNTIME_DIR', undefined)
    await import('../src/main.ts')
    await harness.dialogShown.promise
    const options = harness.dialog.showMessageBox.mock.calls[0]![0] as MessageBoxOptions
    expect(options.detail).toContain('OCEAN_DESKTOP_PRIMARY_RUNTIME_DIR is required for an unpackaged launch')
    expect(harness.hosts).toHaveLength(0)
  })

  it('keeps startup errors in the existing window without a retry handler', async () => {
    await import('../src/main.ts')
    await harness.preparing.promise
    harness.prepared.resolve()
    await harness.hostStarted.promise
    const first = harness.hosts[0]!
    first.exited.resolve()
    first.ready.reject(new Error('plugin composition failed'))
    await harness.dialogShown.promise
    expect(harness.windows[0]!.urls).toEqual(['dsh-app://app/'])
    expect(harness.dialog.showMessageBox).toHaveBeenCalledOnce()
    expect(harness.handlers.has('ocean-desktop:backend-retry')).toBe(false)
    expect(harness.hosts).toHaveLength(1)
  })

  it('keeps recovery visible when the backend fails during the welcome preference read', async () => {
    const preferences = Promise.withResolvers<Response>()
    await import('../src/main.ts')
    await harness.preparing.promise
    harness.prepared.resolve()
    await harness.hostStarted.promise
    const host = harness.hosts[0]!
    host.fetch.mockReturnValueOnce(preferences.promise)
    const startup = expect(Promise.resolve(invoke(DESKTOP_IPC.boot))).rejects.toThrow('Desktop Host is unavailable')
    host.ready.resolve()
    await vi.waitFor(() => { expect(host.fetch).toHaveBeenCalledOnce() })
    host.exited.resolve()
    host.onFailure!(new Error('backend exited during startup preferences'))
    await harness.dialogShown.promise
    preferences.resolve(Response.json({ hasApiKey: true, localePreference: null }))
    await startup
    expect(harness.windows[0]!.urls).not.toContain('http://127.0.0.1:3080/?token=test')
    const failureDialog = harness.dialog.showMessageBox.mock.calls[0]![0] as { detail: string }
    expect(failureDialog.detail).toContain('backend exited during startup preferences')
    expect(harness.windows[0]!.show).not.toHaveBeenCalled()
  })

  it('waits for a pending child to exit on quit without late window navigation', async () => {
    await import('../src/main.ts')
    await harness.preparing.promise
    harness.prepared.resolve()
    await harness.hostStarted.promise
    const window = harness.windows[0]!
    const host = harness.hosts[0]!
    host.stop.mockImplementation(() => { host.stopping.resolve(); return host.exited.promise })
    window.close()
    harness.app.quit()
    await host.stopping.promise
    expect(harness.app.quit).toHaveBeenCalledTimes(1)
    host.ready.resolve()
    host.exited.resolve()
    await harness.quitCompleted.promise
    expect(host.stop).toHaveBeenCalledTimes(1)
    expect(window.urls).toEqual(['dsh-app://app/'])
    expect(harness.windows).toHaveLength(1)
  })
})

it.each(['failed', 'expired'] as const)('focuses OCEAN once when browser authorization becomes %s', async (phase) => {
  await import('../src/main.ts')
  await harness.preparing.promise
  harness.prepared.resolve()
  await harness.hostStarted.promise
  harness.hosts[0]!.ready.resolve()
  await Promise.resolve(invoke(DESKTOP_IPC.boot))
  const window = harness.windows[0]!
  window.focus.mockClear()
  const state: AccountView = {
    status: 'signed-out', links: { usageUrl: 'https://platform.deepseek.com/usage', topUpUrl: 'https://platform.deepseek.com/top_up' },
    attempt: { id: 'test-failed-attempt' as NonNullable<AccountView['attempt']>['id'], phase },
  }
  harness.publishAccount(state)
  harness.publishAccount(state)
  expect(window.focus).toHaveBeenCalledTimes(1)
})

it.each([['light', false], ['dark', true]] as const)('opens Platform authorization in the effective %s palette', async (theme, shouldUseDarkColors) => {
  await import('../src/main.ts')
  await harness.preparing.promise
  harness.prepared.resolve()
  await harness.hostStarted.promise
  harness.hosts[0]!.ready.resolve()
  await Promise.resolve(invoke(DESKTOP_IPC.boot))
  harness.nativeTheme.shouldUseDarkColors = shouldUseDarkColors
  const state: AccountView = {
    status: 'signed-out', links: { usageUrl: 'https://platform.deepseek.com/usage', topUpUrl: 'https://platform.deepseek.com/top_up' },
    attempt: { id: 'test-theme-attempt' as NonNullable<AccountView['attempt']>['id'], phase: 'waiting-browser',
      authorizeUrl: 'https://platform.deepseek.com/dsh/authorize?state=state-1' },
  }
  harness.publishAccount(state)
  harness.publishAccount(state)
  expect(harness.openExternal).toHaveBeenCalledExactlyOnceWith(`https://platform.deepseek.com/dsh/authorize?state=state-1&theme=${theme}`)
})

it('disables native product events for a disabled Desktop launch', async () => {
  harness.analyticsEnabled = false
  await import('../src/main.ts')
  await harness.preparing.promise
  harness.prepared.resolve()
  await harness.hostStarted.promise
  harness.hosts[0]!.ready.resolve()
  await harness.navigated.promise
  expect(harness.analytics).not.toHaveBeenCalled()
  harness.analyticsEnabled = true
})
