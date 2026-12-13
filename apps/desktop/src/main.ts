/** Electron shell: desktop project ownership, custom protocol, windows, and lifecycle. */

import { encode } from 'uqr'
import { BrowserPasswordStore } from './browser-password-store.ts'
import { installFileActions } from './file-actions.ts'
import { setMacDockIcon } from './mac-dock-icon.ts'
import { configurationFailure, channelSaveFailure, configurationMessage } from './update-configuration.ts'
import type { DesktopChannelState, DesktopChannelChangeResult } from '@ocean/ocean-client-ui-settings-general/types'
import { DesktopUpdateSettings } from './update-settings.ts'
import { isDesktopUpdateChannel } from './settings-file.ts'
import type { ProductEventMap, ProductEvent } from '@ocean/ocean-client-product-analytics/types'
import { WINDOWS_TITLEBAR_HEIGHT } from './windows-layout.ts'
import { randomUUID } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { access, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { hostname } from 'node:os'
import { fileURLToPath } from 'node:url'
import {
  app,
  BrowserWindow,
  WebContentsView,
  dialog,
  systemPreferences,
  ipcMain,
  Menu,
  powerMonitor,
  nativeImage,
  nativeTheme,
  Notification,
  protocol,
  safeStorage,
  session,
  shell,
  type IpcMainInvokeEvent,
  type MenuItemConstructorOptions,
  type NativeImage,
  type Session,
  type WebContents,
} from 'electron'
import { DeviceClient, parsePairing, type PairingLink } from '@ocean/ocean-client-connection/device'
import { provisionRemoteHost, SERVE_PORT_CANDIDATES } from './remote-ssh.ts'
import { discoverHosts, discoverLanHosts, readSshTargets, readTailscalePeers, type RemoteDiscovery } from './remote-discovery.ts'
import { HarnessError } from '@ocean/ocean-error'
import { resolveDesktopPaths } from './paths.ts'
import { DesktopProjectManager } from './project-manager.ts'
import { DesktopHostFatalError, DesktopHostProcess, DesktopHostUncleanExitError } from './host-process.ts'
import { DesktopPlatformView, PLATFORM_IPC, platformBounds } from './platform-view.ts'
import { installDesktopFileDrag } from './file-drag.ts'
import { installDesktopDirectoryPicker } from './directory-picker.ts'
import { installMicrophonePermissions } from './microphone-permissions.ts'
import { DesktopPendingPrompts, installPendingPromptIpc } from './pending-prompts.ts'
import { RemoteConnectionStore } from './remote-connection-store.ts'
import { DesktopRelay } from './remote-relay.ts'
import { phoneCode } from './remote-phone.ts'
import { findPairingArgument } from './remote-pairing.ts'
import { answeringRoute, probeRoute } from './remote-routes.ts'
import { currentHost, forwardHostPort, type PortForward } from './remote-port-forward.ts'
import { openDeviceStreamSocket, RemoteStreamMuxClient } from '@ocean/ocean-api-gateway/device'
import { createSessionNotifications } from './session-notifications.ts'
import { startSessionNotificationStream } from './session-notification-stream.ts'
import { RemoteDesktopHost } from './remote-host.ts'
import { readDesktopHostPublication, type DesktopHostPublication } from './remote-publication.ts'
import { resolveDesktopRemoteConfig } from './remote-configuration.ts'
import { remoteErrorResult, remoteFailure, remotePasswordErrorResult, type DesktopRemoteResult } from './remote-result.ts'
import { DesktopBackendController } from './backend-controller.ts'
import { DESKTOP_IPC, SCHEME, assertDesktopSender, type DesktopUpdateState } from './ipc.ts'
import { readDeviceInfo } from './device-info.ts'
import { desktopUpdateReadyConfirmation, formatDesktopMessage, resolveDesktopLocale, resolveDesktopStartupLocale } from './locale.ts'
import type { DesktopMessages } from './locale.ts'
import { claimDesktopSingleInstance } from './single-instance.ts'
import { desktopUpdateChannel } from './update-channel.ts'
import { DesktopUpdateCoordinator } from './update-coordinator.ts'
import { prepareDesktopUpdateWindow } from './update-window.ts'
import { DesktopCommandManager } from './command-management.ts'
import { serveWebDocument, authenticateWebHost, forwardWebRequest, removeLegacyHostCookies } from './web-document.ts'
import { DesktopFatalRecovery } from './fatal-recovery.ts'
import { pruneCrashReports, RendererConsoleTail, writeCrashReport, type CrashReportSource } from './crash-report.ts'
import { OperationJournal } from './operation-journal.ts'
import { runOperationReportJob, type OperationReportJobResult } from './operation-report-job.ts'
import { connectDesktopWelcome, type DesktopWelcomeBackend } from './welcome-backend.ts'
import { DesktopUpdateJournal } from './update-journal.ts'
import { DesktopUpdatePreparationError } from './update-error.ts'
import { DesktopUpdateSchedule, resolveDesktopUpdateScheduleConfig } from './update-schedule.ts'
import { desktopUpdateErrorSummary, presentDesktopUpdate } from './update-presentation.ts'
import { desktopErrorState } from './startup-error.ts'
import { readDesktopLoginShellEnvironment, resolveDesktopLoginShellConfig } from './login-shell-environment.ts'
import { DesktopMandatoryUpdatePolicy, resolveDesktopPolicyConfig, type DesktopPolicyState } from './mandatory-update-policy.ts'
import { desktopClientMetadata, desktopClientVersion } from './client-metadata.ts'
import { DesktopMandatoryUpdateWindow } from './mandatory-update-window.ts'
import { DesktopPolicyTestAuth } from './policy-test-auth.ts'
import { readDesktopSettings } from './settings.ts'
import { DesktopSettingsFile } from './settings-file.ts'
import { readDesktopLocaleCache, writeDesktopLocaleCache } from './locale-cache.ts'
import { DesktopUpdateDialog, type UpdateDialogOptions } from './update-dialog.ts'
import { readDesktopRuntime } from './runtime-tree.ts'
import { DesktopBrowserGuests } from './browser-guests.ts'
import { isBrowserAgentCommand } from './browser-agent.ts'
import { browserFallbackResult } from './browser-guests.ts'
import { installDesktopShortcuts } from './keyboard.ts'
import { DesktopUpdateOverlays } from './update-overlay.ts'
import { DesktopQuitConfirmation } from './quit-confirmation.ts'
import { DesktopTray } from './tray.ts'
import { DesktopBackgroundNotice } from './background-notice.ts'

// Wayland app_id and desktop-file identity must agree for shell icon lookup.
if (process.platform === 'linux') {
  app.setDesktopName(app.isPackaged ? 'ocean.desktop' : 'Ocean.desktop')
  app.commandLine.appendSwitch('class', app.isPackaged ? 'ocean' : 'Ocean')
}

let focusPrimaryWindow = (): void => {}
let openPairingArgument = (_argv: readonly string[]): void => {}
let stopForRecovery = async (): Promise<void> => { await stopOperationReports() }
let shuttingDown = false
/**
 * Set by quit entries that must not ask: crash recovery exit and restart, and the
 * development restart command. The installer handoff has its own before-quit branch.
 */
let skipQuitConfirmation = false
let windowsLanguage: string | undefined = readDesktopLocaleCache(app.getPath('userData'))
/**
 * Whether the backend has reached ready: false until the first ready, back to
 * false when a restart returns it to starting, frozen during shutdown so a
 * failure while tearing down a ready backend still reads as `running`.
 */
let backendReady = false
/** Error-level console output of the primary window, attached to crash reports. */
const rendererConsole = new RendererConsoleTail()

/** Deadline for preparing and starting a Host on a remote machine over SSH. */
const REMOTE_SSH_TIMEOUT_MS = 900_000
/** Deadline for exchanging a pairing password for a device token. */
const REMOTE_PAIR_PASSWORD_TIMEOUT_MS = 15_000
/** Device label a Host without an ASCII hostname receives. */
const DEVICE_LABEL_FALLBACK = 'Ocean Desktop'

/**
 * The label a password-paired device receives on the Host: this machine's name when the Host would
 * accept it, else a fixed name.
 * @returns A label of 1 to 128 printable ASCII characters.
 */
function deviceLabel(): string {
  const name = hostname().trim()
  return name.length > 0 && name.length <= 128 && /^[\x20-\x7e]+$/u.test(name) ? name : DEVICE_LABEL_FALLBACK
}

// Platform-conventional logs directory (macOS ~/Library/Logs/<name>, otherwise under userData);
// set before ready so the first fatal report already resolves under it.
app.setAppLogsPath()

function currentDesktopLocale(): ReturnType<typeof resolveDesktopLocale> {
  return resolveDesktopLocale(windowsLanguage ?? app.getLocale())
}
/** Quit without the task confirmation; the caller has already decided the application must stop. */
function quitWithoutConfirmation(): void {
  skipQuitConfirmation = true
  app.quit()
}
const recovery = new DesktopFatalRecovery({
  messages: () => currentDesktopLocale().messages,
  show: options => dialog.showMessageBox(options),
  stop: () => { shuttingDown = true; return stopForRecovery() },
  disablePlugins: async () => {
    const manager = new DesktopProjectManager(resolveDesktopPaths(), runtimeResources())
    const backupPath = await manager.disableAllPlugins()
    console.info('Desktop profile recovery completed:', { profilePatchBackup: backupPath ?? null, homePatch: 'unchanged' })
  },
  exit: () => { quitWithoutConfirmation() },
  restart: () => { app.relaunch(); quitWithoutConfirmation() },
  writeReport: (error, source) => persistCrashReport(error, source),
  revealReport: async (path) => { await access(path); shell.showItemInFolder(path) },
})

let operationJournal: OperationJournal | undefined
let operationReportJob: Promise<OperationReportJobResult> | undefined
let operationReportAbort: AbortController | undefined
let operationReportsStopping = false
let operationReportStop: Promise<void> | undefined

/** Bound application shutdown waiting without claiming that an unresponsive Worker has exited. */
function stopOperationReports(): Promise<void> {
  operationReportStop ??= waitForOperationReports()
  return operationReportStop
}

async function waitForOperationReports(): Promise<void> {
  operationReportsStopping = true
  operationReportAbort?.abort()
  const job = operationReportJob
  if (job === undefined) return
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const exited = await Promise.race([job.then(() => true), new Promise<false>((resolve) => {
      timer = setTimeout(() => { resolve(false) }, 500)
    })])
    if (!exited) console.error('ocean desktop: operation report Worker has not exited; continuing shutdown')
  } finally { clearTimeout(timer) }
}

function persistCrashReport(error: unknown, source: CrashReportSource): Promise<string | undefined> {
  const directory = app.getPath('logs')
  const report = writeCrashReport(directory, {
    operationHistoryPlanned: !shuttingDown && !operationReportsStopping,
    source,
    phase: backendReady ? 'running' : 'startup',
    error,
    ...(error instanceof DesktopHostFatalError && error.diagnostic !== undefined ? { hostDiagnostic: error.diagnostic } : {}),
    rendererConsole: rendererConsole.snapshot(),
    app: {
      name: app.name, version: app.getVersion(), platform: process.platform, arch: process.arch,
      electron: process.versions.electron, node: process.versions.node, locale: currentDesktopLocale().id,
    },
    time: new Date(),
  })
  void report.then((path) => {
    if (path !== undefined && operationReportJob === undefined && !shuttingDown && !operationReportsStopping) {
      operationReportAbort = new AbortController()
      operationReportJob = runOperationReportJob({ reportPath: path, directory: join(app.getPath('userData'), 'plugin-operations'),
        limits: { bytes: 64 * 1024, recordBytes: 4096, records: 100, outputBytes: 64 * 1024 },
        journal: operationJournal?.status() ?? null,
      }, { timeoutMs: 500, cancellationGraceMs: 100 }, operationReportAbort.signal)
      void operationReportJob.finally(() => { operationReportJob = undefined; operationReportAbort = undefined })
    }
  }).catch((_error: unknown) => { /* Basic persistence failure is owned by fatal recovery. */ })
  return report
}

function reportFatal(error: unknown, source: CrashReportSource): void {
  console.error(error)
  if (shuttingDown) {
    // No dialog during shutdown, but the report still records what failed on the way out.
    void persistCrashReport(error, source)
    return
  }
  void recovery.report(error, source).catch(async (failure: unknown) => {
    console.error(failure)
    shuttingDown = true
    await stopOperationReports()
    app.exit(1)
  })
}

protocol.registerSchemesAsPrivileged([{
  scheme: SCHEME,
  privileges: {
    standard: true,
    secure: true,
    supportFetchAPI: true,
    corsEnabled: true,
    stream: true,
    codeCache: true,
  },
}])

interface RuntimeResources {
  readonly nodeBin: string
  readonly node: string
  readonly pnpm: string
  readonly ocean: string
}

function runtimeResources(): RuntimeResources {
  const development = !app.isPackaged
  // Linux Electron leaks GLib symbols into native addons such as sharp. In development every
  // platform runs the Host under the bundled plain Node: the internal-module addon validates the
  // runtime fingerprint, and an unpackaged Electron can be ahead of its supported matrix.
  const node = development
    ? join(developmentPrimaryRuntime(), 'dependencies', 'node', 'bin', 'node')
    : process.platform === 'linux'
      ? join(process.resourcesPath, 'runtime', 'primary-runtime', 'dependencies', 'node', 'bin', 'node')
      : process.execPath
  const nodeBin = development ? join(app.getAppPath(), 'scripts', 'node-bin') : join(process.resourcesPath, 'runtime', 'bin')
  const pnpm = (development ? process.env.OCEAN_DESKTOP_PNPM_ENTRY : undefined)
    ?? (development ? join(app.getAppPath(), 'node_modules', 'pnpm', 'bin', 'pnpm.mjs')
      : join(process.resourcesPath, 'runtime', 'primary-runtime', 'dependencies', 'pnpm', 'bin', 'pnpm.mjs'))
  const ocean = (development ? process.env.OCEAN_DESKTOP_OCEAN_DIR : undefined)
    ?? (development ? join(app.getAppPath(), '.desktop-build', 'development', 'project') : join(process.platform === 'linux' ? process.resourcesPath : app.getAppPath(), 'ocean'))
  return { node, nodeBin, pnpm, ocean }
}

function developmentPrimaryRuntime(): string {
  const directory = process.env.OCEAN_DESKTOP_PRIMARY_RUNTIME_DIR
  if (directory === undefined || directory === '') {
    throw new Error('ocean desktop: OCEAN_DESKTOP_PRIMARY_RUNTIME_DIR is required for an unpackaged launch')
  }
  return directory
}

function developmentHostInspectPort(enabled: boolean): number | undefined {
  const configured = process.env.OCEAN_DESKTOP_HOST_INSPECT_PORT
  if (!enabled || configured === undefined || configured === '') return undefined
  const port = Number(configured)
  if (!Number.isSafeInteger(port) || port < 1 || port > 65_535) {
    throw new Error('ocean desktop: OCEAN_DESKTOP_HOST_INSPECT_PORT must be an integer from 1 through 65535')
  }
  return port
}

/**
 * Opaque chrome fallback matching the built-in sidebar palette (the resolved
 * `--dsw-static-neutral-bluish-900` / `-50` tokens). An approximation for
 * custom themes: Windows captions use the renderer's measured palette over
 * windowsAppearance IPC. The Windows workspace base stays opaque and follows
 * the effective light/dark theme; macOS uses it only while minimized or hidden.
 * @returns the sidebar fill hex for the effective application color scheme.
 */
function chromeFallbackFill(): string {
  return nativeTheme.shouldUseDarkColors ? '#1b1b1c' : '#f9fafb'
}

/**
 * Add the effective Desktop palette to a Platform authorization URL so the
 * login page opens in the application's theme. `system` resolves through
 * `nativeTheme.shouldUseDarkColors`, which follows the theme source the
 * application preload publishes.
 * @param authorizeUrl - validated Platform authorization URL.
 * @returns the authorization URL carrying `theme=light` or `theme=dark`.
 */
function platformLoginUrl(authorizeUrl: string): string {
  const url = new URL(authorizeUrl)
  url.searchParams.set('theme', nativeTheme.shouldUseDarkColors ? 'dark' : 'light')
  return url.href
}

function createWindow(preload: string, show = false, primary = false): BrowserWindow {
  const window = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 520,
    minHeight: 600,
    show,
    ...(process.platform === 'linux' ? {
      autoHideMenuBar: true,
      icon: app.isPackaged ? join(process.resourcesPath, 'icon.png') : join(app.getAppPath(), 'resources', 'icon.png'),
    } : {}),
    ...(process.platform === 'win32' && primary ? {
      backgroundColor: chromeFallbackFill(),
      titleBarStyle: 'hidden' as const,
      titleBarOverlay: { height: WINDOWS_TITLEBAR_HEIGHT, color: chromeFallbackFill(),
        symbolColor: nativeTheme.shouldUseDarkColors ? '#f9fafb' : '#0f1115' },
    } : {}),
    // hiddenInset places traffic lights inside the sidebar; sidebar vibrancy
    // needs a transparent window background to show through the page.
    ...(process.platform === 'darwin' ? {
      titleBarStyle: 'hiddenInset' as const,
      trafficLightPosition: { x: 16, y: 18 },
      vibrancy: 'sidebar' as const,
      // 'active' keeps the vibrancy material stable when the window blurs;
      // 'followWindow' washes the sidebar out behind an unfocused window.
      visualEffectState: 'active' as const,
      backgroundColor: '#00000000',
    } : {}),
    webPreferences: {
      preload,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      webviewTag: primary,
      devTools: true,
    },
  })
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (['http:', 'https:'].includes(new URL(url).protocol)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  if (process.platform === 'darwin' || process.platform === 'win32') {
    // Fullscreen hides native window controls; overlays drop their caption clearance.
    const sendFullscreen = (): void => {
      if (!window.isDestroyed()) window.webContents.send(DESKTOP_IPC.windowFullscreen, window.isFullScreen())
    }
    window.on('enter-full-screen', sendFullscreen)
    window.on('leave-full-screen', sendFullscreen)
    // Reloads and navigations re-register the preload listener; resend the
    // current state so a fullscreen reload does not fall back to windowed CSS.
    window.webContents.on('did-finish-load', sendFullscreen)
  }
  if (process.platform === 'win32' && primary) {
    const updateBackground = (): void => {
      if (!window.isDestroyed()) window.setBackgroundColor(chromeFallbackFill())
    }
    nativeTheme.on('updated', updateBackground)
    window.once('closed', () => { nativeTheme.removeListener('updated', updateBackground) })
  }
  if (process.platform === 'darwin') {
    // Deminiaturize reattaches the NSVisualEffectView material late
    // (electron/electron#25368), so a transparent window shows the desktop
    // through the sidebar until then. Paint an opaque base while minimized or
    // hidden so the deminiaturize animation and the reattachment gap show a
    // solid fill; restoring flips back, and the null -> 'sidebar' transition
    // forces the material to reattach.
    const applyBackdrop = (): void => {
      if (window.isDestroyed()) return
      if (window.isMinimized() || !window.isVisible()) {
        window.setVibrancy(null)
        window.setBackgroundColor(chromeFallbackFill())
      } else {
        window.setVibrancy('sidebar')
        window.setBackgroundColor('#00000000')
      }
    }
    window.on('minimize', applyBackdrop)
    window.on('hide', applyBackdrop)
    window.on('restore', applyBackdrop)
    window.on('show', applyBackdrop)
  }
  window.webContents.on('context-menu', (_event, { isEditable, selectionText, editFlags }) => {
    const items: MenuItemConstructorOptions[] = []
    if (isEditable) {
      items.push(
        { role: 'undo', enabled: editFlags.canUndo },
        { role: 'redo', enabled: editFlags.canRedo },
        { type: 'separator' },
        { role: 'cut', enabled: editFlags.canCut },
        { role: 'copy', enabled: editFlags.canCopy },
        { role: 'paste', enabled: editFlags.canPaste },
        { type: 'separator' },
        { role: 'selectAll', enabled: editFlags.canSelectAll },
      )
    } else if (selectionText.length > 0) {
      items.push({ role: 'copy', enabled: editFlags.canCopy })
    }
    // Empty accelerators suppress Electron's default shortcut labels for native roles.
    if (items.length > 0) {
      const messages = currentDesktopLocale().messages
      Menu.buildFromTemplate(items.map(item => ({
        ...item,
        ...(process.platform === 'win32' && item.role !== undefined && item.role in messages
          ? { label: messages[item.role as keyof typeof messages] } : {}),
        accelerator: '',
      }))).popup({ window })
    }
  })
  window.webContents.on('will-navigate', (event, url) => {
    const destination = new URL(url)
    const current = new URL(window.webContents.getURL())
    if (destination.protocol !== `${SCHEME}:`
      && !(destination.protocol === 'http:' && destination.origin === current.origin)) {
      event.preventDefault()
      if (['http:', 'https:'].includes(destination.protocol)) void shell.openExternal(url)
    }
  })
  return window
}

async function main(): Promise<void> {
  const desktopSettings = await readDesktopSettings(app.getPath('userData'))
  // Without a local Host the app only drives remote machines: nothing of the local workspace starts.
  let startLocalHostAtLaunch = desktopSettings.localHost.startAtLaunch
  const remoteOnly = !startLocalHostAtLaunch
  const desktopSettingsFile = new DesktopSettingsFile(app.getPath('userData'))
  void pruneCrashReports(app.getPath('logs'))
  const journalDirectory = process.env.OCEAN_DESKTOP_UPDATE_JOURNAL_DIR
  const updateJournal = journalDirectory === undefined ? undefined : new DesktopUpdateJournal(journalDirectory, app.getVersion())
  const resources = runtimeResources()
  const paths = resolveDesktopPaths()
  const development = !app.isPackaged
  const primaryRuntime = development
    ? developmentPrimaryRuntime()
    : join(process.resourcesPath, 'runtime', 'primary-runtime')
  const activeProject = paths.profile
  const manager = new DesktopProjectManager(paths, resources)
  // Dock and Finder launches inherit only launchd's environment; every Host shares one login-shell read.
  const loginShellRead = new AbortController()
  // The probe runs in its own process group, which outlives Desktop unless the read is aborted.
  app.on('will-quit', () => { loginShellRead.abort() })
  const loginShell = readDesktopLoginShellEnvironment(process.env, resolveDesktopLoginShellConfig(process.env), {
    signal: loginShellRead.signal,
  }).then((result) => {
    for (const failure of result.failures) console.warn(`desktop login shell: ${failure.shell} failed (${failure.reason})`)
    return result.environment
  })
  const relayRoot = join(app.getPath('home'), '.config', 'ocean-relay')
  let relayPort: number | undefined
  let clearPhones: (() => void) | undefined
  const relay = app.isPackaged && process.platform !== 'win32'
    ? new DesktopRelay(relayRoot, () => relayPort, () => { clearPhones?.() }) : undefined
  const stopRelay = (): void => {
    relayPort = undefined
    relay?.stop()
    clearPhones = undefined
  }
  let hostEnvironment: NodeJS.ProcessEnv = process.env
  const prepareHostEnvironment = async (): Promise<void> => {
    hostEnvironment = { ...await loginShell }
    delete hostEnvironment.OCEAN_DESKTOP_RELAY_URL
    delete hostEnvironment.OCEAN_DESKTOP_RELAY_SOCKET
    Object.assign(hostEnvironment, await relay?.prepare())
  }
  let quitting = false
  let startup: Promise<void> | undefined
  let workspaceRecovery: Promise<void> | undefined
  let mainWindow: BrowserWindow | undefined
  const installFileDrag = (): (() => Promise<void>) => installDesktopFileDrag(
    event => assertProductSender(event),
    (address, signal) => {
      const host = remoteConnection === undefined ? backend.host : undefined
      if (host === undefined) return Promise.reject(new Error('File drag Host unavailable'))
      return host.resolveDragResource(address, signal)
    },
  )
  const fileDragCleanups = new Set([installFileDrag()])
  let fileDragStopped = false
  const disposeFileDrag = async (): Promise<void> => {
    fileDragStopped = true
    const results = await Promise.allSettled([...fileDragCleanups].map(async (release) => {
      await release()
      fileDragCleanups.delete(release)
    }))
    const failure = results.find(result => result.status === 'rejected')
    if (failure?.status === 'rejected') throw failure.reason
  }
  let enteredWorkspace = false
  // NSIS passes --updated when it launches the application after installation.
  let raiseAfterUpdate = process.platform === 'win32' && process.argv.includes('--updated')
  let shellInstallerOwnsQuit = false
  let requireCleanStop = false
  let updateStoppedHost = false
  let updateStopFailure: DesktopHostUncleanExitError | undefined
  let updateState: DesktopUpdateState = { phase: 'idle' }
  let channelState: DesktopChannelState | undefined
  const updatePresentation = (state: DesktopUpdateState) => ({ ...presentDesktopUpdate(state),
    ...(channelState?.error === undefined ? {} : { configurationError: channelState.error }) })
  const systemLanguages = app.getPreferredSystemLanguages()
  let locale = windowsLanguage === undefined
    ? resolveDesktopStartupLocale(null, systemLanguages) : resolveDesktopLocale(windowsLanguage)
  windowsLanguage = locale.id
  let mandatoryPolicy: DesktopMandatoryUpdatePolicy | undefined
  let mandatoryUI: DesktopMandatoryUpdateWindow | undefined
  let policyAuth: DesktopPolicyTestAuth | undefined
  let tray: DesktopTray | undefined
  /**
   * The operating system is ending the session: the quit skips its confirmation. Windows sets it
   * on the definitive session-end message. macOS sets it on the power-off notification, which
   * another application can still cancel, so the next focus or show of the main window clears it.
   */
  let sessionEnding = false
  const isQuitting = (): boolean => quitting
  const currentMainWindow = (): BrowserWindow | undefined => mainWindow
  const ordinaryDialogs = new Set<AbortController>()
  const currentDialogWindow = (): BrowserWindow | undefined => mainWindow
  const updateOverlays = new DesktopUpdateOverlays()
  const updateDialog = new DesktopUpdateDialog(fileURLToPath(new URL('./preload-update-dialog.cjs', import.meta.url)), () => locale, updateOverlays)
  const isMandatory = (): boolean => mandatoryPolicy?.state.blocking === true
  const ordinaryMessageBox = async (options: UpdateDialogOptions,
    parent = currentDialogWindow()): Promise<Electron.MessageBoxReturnValue> => {
    const controller = new AbortController()
    ordinaryDialogs.add(controller)
    try {
      if (parent === undefined) return { response: options.cancelId ?? 0, checkboxChecked: false }
      return await updateDialog.show(parent, { ...options, signal: controller.signal })
    }
    finally { ordinaryDialogs.delete(controller) }
  }
  // Copy comes from the same locale as the update prompts so the dialog
  // chrome and its content never mix languages.
  const showAbout = async (): Promise<void> => {
    await ordinaryMessageBox({ type: 'info', title: locale.messages.aboutMenu, message: locale.messages.aboutProduct,
      detail: formatDesktopMessage(locale.messages.aboutVersion, { version: app.getVersion() }),
      buttons: [locale.messages.updateAcknowledge], cancelId: 0 })
  }
  const commandManager = new DesktopCommandManager({
    resources: process.resourcesPath,
    isPackaged: app.isPackaged,
    isInstalledLocation: () => process.platform !== 'darwin' || app.isInApplicationsFolder(),
    isInstalling: () => updateState.phase === 'installing',
    isQuitting,
    messages: () => currentDesktopLocale().messages,
    show: ordinaryMessageBox,
  })
  const appPreload = fileURLToPath(new URL('./preload-app.cjs', import.meta.url))
  const applicationUrl = `${SCHEME}://app/`
  let hostUrl: string | undefined
  let hostCookie: string | undefined
  type RemoteConnection = {
    host: RemoteDesktopHost
    browserSession: Session
    contents?: WebContents
    removeView?: () => void
    setVisible?: (visible: boolean) => void
    publication?: DesktopHostPublication
    notifications?: { stop(): Promise<void> }
    notificationClosing?: Promise<void>
    bootFailed?: boolean
    dispose(): Promise<void>
  }
  const remoteConnections = new Map<string, RemoteConnection>()
  const removingRemoteRoutes = new Set<Promise<readonly string[]>>()
  let localHostPublication: DesktopHostPublication | undefined
  let hostSelectionRevision = 0
  let remoteConnection: RemoteConnection | undefined
  const remoteByContents = new WeakMap<WebContents, RemoteConnection>()
  const applicationOwners = new WeakMap<WebContents, BrowserWindow>()
  const activeContents = (): WebContents | undefined => remoteConnection?.contents ?? mainWindow?.webContents
  let switchingHost = false
  let remoteConnectionsClosing = false
  let remoteConnectAbort: AbortController | undefined
  let remoteDialog: BrowserWindow | undefined
  let disconnectedRemoteAddress: string | undefined
  let pendingPairing: PairingLink | undefined
  let queuedPairing: PairingLink | undefined
  const remoteDialogUrl = `${SCHEME}://shell/remote-connection.html`
  const browserPasswords = new BrowserPasswordStore(app.getPath('userData'), safeStorage)
  const remoteStore = new RemoteConnectionStore(app.getPath('userData'), safeStorage)
  const remoteConfig = resolveDesktopRemoteConfig(process.env)
  const activeHostAddress = (): string | undefined => remoteConnection?.host.address ?? hostUrl
  const browserGuests = new DesktopBrowserGuests(activeHostAddress, (request) => {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) window.webContents.send(DESKTOP_IPC.browserAgentHandoff, request)
    }
  }, async () => {
    if (process.platform === 'darwin' && systemPreferences.canPromptTouchID()) {
      await systemPreferences.promptTouchID(app.getLocale().startsWith('ru') ? 'управлять паролями Ocean' : 'manage Ocean passwords')
    }
  }, async () => {
    const result = await dialog.showOpenDialog({ properties: ['openFile'], filters: [{ name: 'Chrome CSV', extensions: ['csv'] }] })
    return result.canceled ? undefined : result.filePaths[0]
  })
  let injections: readonly unknown[] = []
  let welcomeBackend: DesktopWelcomeBackend | undefined
  let reportedLaunch = false
  let analyticsEnabled = false
  const track = async <K extends keyof ProductEventMap>(eventName: K, attributes: ProductEventMap[K]): Promise<void> => {
    const event = { eventName, attributes, timestamp: Date.now() } as ProductEvent
    try {
      if (analyticsEnabled) await welcomeBackend?.report(event)
    } catch (_error) { /* Analytics cannot interrupt native actions. */ }
  }
  let stopAccount: (() => void) | undefined
  let openedAttempt: string | undefined
  let returnedAttempt: string | undefined
  const assertOwnedApplication = (event: IpcMainInvokeEvent): BrowserWindow => {
    assertDesktopSender(event, ['app'])
    const owner = applicationOwners.get(event.sender)
    if (owner === undefined || owner.isDestroyed() || event.senderFrame === null
      || event.senderFrame !== event.sender.mainFrame) {
      throw new Error('ocean desktop: rejected IPC from an unowned renderer')
    }
    return owner
  }
  const pendingPrompts = new DesktopPendingPrompts(app.getPath('userData'), safeStorage, () => remoteStore.canSave)
  installPendingPromptIpc(ipcMain, pendingPrompts, (event) => {
    const owner = assertOwnedApplication(event)
    const remote = remoteByContents.get(event.sender)
    if (remote !== undefined && remoteConnections.get(remote.host.hostId) === remote) return `remote:${remote.host.hostId}`
    if (event.sender !== owner.webContents || backend.host === undefined) throw new Error('Desktop prompt Host is unavailable.')
    return `local:${realpathSync(paths.profile)}`
  })
  const assertProductSender = (event: IpcMainInvokeEvent): BrowserWindow => {
    const owner = assertOwnedApplication(event)
    if (owner !== mainWindow || event.sender !== activeContents()) throw new Error('ocean desktop: rejected IPC from an inactive window')
    return owner
  }
  let navigation: { window: BrowserWindow; url: string; promise: Promise<void> } | undefined
  const navigateMain = (url: string): Promise<void> => {
    const window = mainWindow
    if (quitting || window === undefined || window.isDestroyed()) return Promise.resolve()
    if (navigation?.window === window && navigation.url === url) return navigation.promise
    const next = { window, url, promise: Promise.resolve() }
    next.promise = window.loadURL(url).catch((error: unknown) => {
      if (quitting || shuttingDown || window.isDestroyed() || navigation !== next
        || (error instanceof Error && 'code' in error && error.code === 'ERR_ABORTED')) return
      navigation = undefined
      throw error
    })
    navigation = next
    return next.promise
  }
  const platformView = new DesktopPlatformView(join(app.getAppPath(), 'lib', 'preload-platform-account.cjs'),
    () => locale.id === 'zh-CN' ? 'zh_CN' : 'en_US', process.platform === 'win32' ? 'win32' : 'darwin',
    owner => isMandatory() || updateOverlays.input(owner).blocked)
  const startNotifications = (mux: RemoteStreamMuxClient): { stop(): Promise<void> } => {
    const consumer = createSessionNotifications({
      locale: { get id() { return currentDesktopLocale().id }, get messages() { return currentDesktopLocale().messages } },
      isFocused: () => BrowserWindow.getFocusedWindow() !== null,
      focus: () => { focusPrimaryWindow() },
      clock: { setTimeout, clearTimeout },
      show: (copy, click, closed) => {
        if (!Notification.isSupported()) throw new Error('Notifications unavailable')
        const notification = new Notification(copy)
        notification.once('click', click)
        notification.once('close', () => { notification.removeAllListeners(); closed() })
        notification.once('failed', () => { notification.removeAllListeners(); closed() })
        try { notification.show() } catch (error) { notification.removeAllListeners(); throw error }
        return { close: () => { notification.removeAllListeners(); notification.close() } }
      },
    })
    return startSessionNotificationStream({ mux, consumer })
  }
  const backend = new DesktopBackendController((onFailure) => {
    const hostInspectPort = developmentHostInspectPort(development)
    const host = new DesktopHostProcess(resources.node, resources.ocean, activeProject,
      hostInspectPort, { ...hostEnvironment, OCEAN_CLIENT_VERSION: desktopClientVersion() }, (error) => { stopRelay(); onFailure(error) },
      primaryRuntime,
      resources, (next) => { platformView.setSession(next) }, (record) => {
        operationJournal ??= new OperationJournal(join(app.getPath('userData'), 'plugin-operations'), {
          segmentBytes: 256 * 1024, recordBytes: 4096, queuedBytes: 64 * 1024,
        })
        operationJournal.enqueue(JSON.stringify(record))
      })
    let sharing: { watcher: string; stop: () => void } | undefined
    host.onMessage((message) => {
      if (typeof message === 'object' && message !== null && 'type' in message && message.type === 'browser-agent-watch-sharing'
        && 'watcher' in message && typeof message.watcher === 'string' && 'enabled' in message && typeof message.enabled === 'boolean') {
        if (message.enabled) {
          sharing?.stop()
          const stop = browserGuests.observeSharing((sessions) => {
            void host.send({ type: 'browser-agent-sharing', sessions }).catch((error: unknown) => {
              console.error('desktop browser sharing update failed', error)
            })
          })
          sharing = { watcher: message.watcher, stop }
        } else if (sharing?.watcher === message.watcher) {
          sharing.stop()
          sharing = undefined
        }
        return true
      }
      if (!isBrowserAgentCommand(message)) return false
      void browserGuests.executeAgent(message.sessionId, message.method, message.args).then(
        result => host.send({ ...result, requestId: message.requestId }),
        () => host.send(browserFallbackResult(message.requestId)),
      ).catch((error: unknown) => { console.error('desktop browser agent result delivery failed', error) })
      return true
    })
    let notifications: { stop(): Promise<void> } | undefined
    return {
      start: async () => {
        const ready = await host.start()
        const cookie = await authenticateWebHost(ready.url)
        hostCookie = cookie
        hostUrl = ready.url
        relayPort = Number(new URL(ready.url).port)
        clearPhones = () => {
          void host.send({ type: 'relay-stopped' }).catch(() => { console.warn('Desktop Host unavailable during Relay shutdown') })
        }
        notifications = startNotifications(new RemoteStreamMuxClient(path => openDeviceStreamSocket(new URL(path, ready.url), cookie)))
        void removeLegacyHostCookies(session.defaultSession.cookies, ready.url)
          .catch((error: unknown) => { console.error('desktop: legacy Host cookie cleanup failed', error) })
        if (ready.injections === undefined) throw new Error('Desktop Host did not provide boot injections')
        injections = ready.injections
        welcomeBackend = connectDesktopWelcome(ready.url, cookie)
        analyticsEnabled = await welcomeBackend.analyticsEnabled().catch(() => false)
        if (!reportedLaunch) { reportedLaunch = true; void track('desktop_app_launch', {}) }
        stopAccount?.()
        const accountBackend = welcomeBackend.account
        stopAccount = accountBackend.watch((state) => {
          if (quitting) return
          const attempt = state.attempt
          if (attempt?.phase === 'waiting-browser' && attempt.authorizeUrl !== undefined && openedAttempt !== attempt.id) {
            openedAttempt = attempt.id
            void shell.openExternal(platformLoginUrl(attempt.authorizeUrl)).catch(() => undefined)
          }
          if ((attempt?.phase === 'failed' || attempt?.phase === 'expired') && returnedAttempt !== attempt.id) {
            returnedAttempt = attempt.id
            focusPrimaryWindow()
          }
        }, () => {
          // The stream reconnects; a transport failure does not change account state.
        }, () => {
          // Expired provider credentials remain visible in Settings; they do not replace the workspace.
        }, (enabled) => { analyticsEnabled = enabled })
      },
      stop: async () => {
        stopRelay()
        sharing?.stop()
        analyticsEnabled = false
        stopAccount?.()
        try { await notifications?.stop() } catch (_error) { console.warn('desktop: notification stream cleanup failed') }
        try { await host.stop(requireCleanStop) }
        catch (error) {
          if (!requireCleanStop || !(error instanceof DesktopHostUncleanExitError)) throw error
          // Backend cleanup succeeded; installation still rejects the unsuccessful task teardown.
          updateStopFailure = error
        }
      },
      updateTasks: (action: 'inspect' | 'lock' | 'unlock') => host.updateTasks(action),
      inspectQuit: () => host.inspectQuit(),
      resolveDragResource: (address: string, signal?: AbortSignal) => host.resolveDragResource(address, signal),
    }
  }, (state) => {
    if (state.phase === 'error') reportFatal(state.failure, 'host')
    else if (!shuttingDown) backendReady = state.phase === 'ready'
  })

  const updateErrors = new WeakMap<DesktopUpdateState, Promise<void>>()
  const showUpdateFailure = (state: DesktopUpdateState): Promise<void> => {
    if (state.phase !== 'error') return Promise.resolve()
    if (isMandatory()) { mandatoryUI?.sync(); return Promise.resolve() }
    let shown = updateErrors.get(state)
    if (shown === undefined) {
      shown = ordinaryMessageBox({ type: 'error', title: locale.messages.updateFailedTitle,
        message: desktopUpdateErrorSummary(state, locale.messages),
        technicalDetails: state.technicalDetails ?? state.message ?? '' }).then(() => {})
      updateErrors.set(state, shown)
    }
    return shown
  }
  const publishUpdate = (state: DesktopUpdateState): DesktopUpdateState => {
    updateJournal?.state(state)
    updateState = state
    mandatoryUI?.sync()
    publishApplicationEvent(DESKTOP_IPC.updatesPresentation, updatePresentation(state))
    if (state.phase === 'error' && state.failedOperation !== 'check' && state.failedOperation !== 'configuration') {
      if (state.failedOperation === 'install' && fileDragStopped && !quitting) {
        fileDragCleanups.add(installFileDrag())
        fileDragStopped = false
      }
      const restoreHost = state.failedOperation === 'install' && updateStoppedHost && !quitting
      if (state.failedOperation === 'install' && !quitting) {
        operationReportsStopping = shuttingDown
        operationReportStop = undefined
      }
      shellInstallerOwnsQuit = false
      remoteConnectionsClosing = shuttingDown
      updateStoppedHost = false
      if (restoreHost) {
        // Only confirmed process exit permits replacement before another installation confirmation.
        const hostReady = backend.start(prepareHostEnvironment)
        startup = hostReady
        const recovery = hostReady.then(async () => {
          if (quitting) return
          // A replacement Host can have a new port, cookie, or boot injections even at the same URL.
          navigation = undefined
          await navigateMain(applicationUrl)
          if (backend.host !== undefined) updateJournal?.action('workspace-ready')
        })
        workspaceRecovery = recovery
        void recovery.catch((error: unknown) => { reportFatal(error, 'main') }).finally(() => {
          if (startup === hostReady) startup = undefined
          if (workspaceRecovery === recovery) workspaceRecovery = undefined
        })
      }
      void showUpdateFailure(state).catch((error: unknown) => { console.error(error) })
    }
    return state
  }

  const readWelcomeState = async () => {
    if (backend.host === undefined || welcomeBackend === undefined) throw new Error('desktop welcome: backend unavailable')
    return welcomeBackend.read()
  }
  stopForRecovery = async () => {
    const reports = stopOperationReports()
    try { await backend.close() }
    finally { await Promise.all([operationJournal?.drain(500), reports]) }
  }

  const reconcileBackend = (): Promise<void> => {
    startup ??= (async () => {
      await navigateMain(applicationUrl)
      await backend.start(async () => {
        await Promise.all([manager.applyRelease(), prepareHostEnvironment()])
      })
      if (backend.host !== undefined) await openInitialWindow()
      if (backend.host !== undefined) updateJournal?.action('workspace-ready')
      // The existing Web document resumes through the boot IPC response.
    })().catch((error: unknown) => {
      updateJournal?.action('workspace-failed')
      reportFatal(error, 'main')
      throw error
    }).finally(() => { startup = undefined })
    return startup
  }

  const manifest: unknown = JSON.parse(await readFile(join(app.getAppPath(), 'package.json'), 'utf8'))
  const packagedChannel = desktopUpdateChannel(manifest)
  const channelSettings = new DesktopUpdateSettings(app.getPath('userData'), packagedChannel)
  const initialChannel = await channelSettings.load()
  channelState = { channel: initialChannel.kind === 'ready' ? initialChannel.channel : null,
    packagedChannel, changing: false,
    ...(initialChannel.kind === 'error' ? { error: configurationFailure(initialChannel.error) } : {}) }
  const updateChannel = initialChannel.kind === 'ready' ? initialChannel.channel : packagedChannel
  const updates = new DesktopUpdateCoordinator(
    publishUpdate,
    async () => {
      await commandManager.idle()
      await workspaceRecovery
      await startup?.catch(() => undefined)
      const host = backend.host
      if (host === undefined) throw new DesktopUpdatePreparationError('tasks-unavailable', locale.messages.updateTasksUnavailable)
      const active = await host.updateTasks('inspect')
      const parent = currentDialogWindow()
      if (parent === undefined || !await prepareDesktopUpdateWindow(parent, locale.messages.updateFullscreenTimeout)) return false
      const ready = desktopUpdateReadyConfirmation(locale.messages, updates.state.version ?? '', process.platform)
      const confirmation: Electron.MessageBoxOptions = {
        type: active ? 'warning' : 'info', title: locale.messages.updateTitle,
        message: active ? locale.messages.updateActiveTasks : ready.message,
        detail: active ? locale.messages.updateActiveTasksDetail : ready.detail,
        buttons: active ? [locale.messages.updateStopTasks, locale.messages.updateLater] : [locale.messages.installAndRestart],
        defaultId: 1, cancelId: 1,
      }
      if (isMandatory()) {
        if (!await mandatoryUI?.confirm(updates.state.version ?? '', active)) return false
      } else {
        const result = await updateDialog.show(parent, confirmation)
        if (result.response !== 0 || isMandatory()) return false
      }
      // The update lock rejects new HTTP requests, including analytics intake.
      await track('desktop_upgrade_install_restart_click', {})
      if (backend.host !== host) throw new DesktopUpdatePreparationError('tasks-unavailable', locale.messages.updateTasksUnavailable)
      try {
        const stillActive = await host.updateTasks('lock')
        if (stillActive && !active) throw new DesktopUpdatePreparationError('tasks-changed', locale.messages.updateTasksChanged)
        mandatoryUI?.preparingRestart(stillActive)
        // The embedded Platform document holds credentials issued by the Host that is about to stop.
        await platformView.closeAndWait()
        await disposeFileDrag().catch((error: unknown) => { console.error(error) })
        requireCleanStop = true
        updateStopFailure = undefined
        await Promise.all([backend.stop(), stopOperationReports()])
        updateStoppedHost = true
        // The backend's async cleanup callback can assign this after the reset above.
        const stopFailure = updateStopFailure as DesktopHostUncleanExitError | undefined
        if (stopFailure !== undefined) throw new DesktopUpdatePreparationError('stop-failed', locale.messages.updateStopFailed, stopFailure.message)
        await operationJournal?.drain(500)
        await closeRemoteConnections()
        updateJournal?.action('install-confirmed')
        shellInstallerOwnsQuit = true
      } catch (error) {
        operationReportsStopping = shuttingDown
        operationReportStop = undefined
        if (!updateStoppedHost) await host.updateTasks('unlock').catch((unlockError: unknown) => { console.error(unlockError) })
        throw error
      } finally {
        requireCleanStop = false
      }
      return true
    },
    undefined, undefined, undefined,
    (success, reason) => { void track('desktop_upgrade_download_result', { is_success: success, ...reason === undefined ? {} : { error_reason: reason } }) },
    updateChannel,
  )

  if (initialChannel.kind === 'error') updates.suspendConfiguration(initialChannel.error.path)
  const publishChannel = (state: DesktopChannelState): DesktopChannelState => {
    channelState = state
    publishApplicationEvent(DESKTOP_IPC.updatesChannelChanged, state)
    publishApplicationEvent(DESKTOP_IPC.updatesPresentation, updatePresentation(updates.state))
    return state
  }

  const updateSchedule = new DesktopUpdateSchedule(updates, resolveDesktopUpdateScheduleConfig(process.env))

  const downloadUpdate = async (version: string, revision = updates.revision): Promise<DesktopUpdateState> => {
    void track('desktop_upgrade_click', {})
    updateJournal?.action('download-requested')
    const state = await updates.download(version, revision)
    if (state.phase !== 'ready' || quitting) return state
    // Only a completed user-driven download opens this prompt; cancelling installation does not reopen it.
    // A confirmation on a hidden window would go unseen, so it waits for the next show; the mandatory
    // flow keeps its own taskbar and Dock attention instead.
    if (!isMandatory()) await windowShown()
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- A quit can begin while the show is awaited.
    if (quitting) return state
    return updates.install(version, revision)
  }
  const windowShown = (): Promise<void> => new Promise((resolve) => {
    const window = currentDialogWindow()
    if (window === undefined || window.isDestroyed() || window.isVisible()) { resolve(); return }
    window.once('show', () => { resolve() })
    window.once('closed', () => { resolve() })
  })

  const serveApplication = (request: Request, connection?: RemoteConnection): Response | Promise<Response> => {
    const url = new URL(request.url)
    // Shell-owned documents live in the application bundle and never pass through the Host.
    if (connection === undefined && url.hostname === 'shell') return serveWebDocument(request, join(app.getAppPath(),
      url.pathname === '/design-platform.css' ? 'lib/welcome' : 'renderer'))
    if (url.hostname === 'app') {
      if (url.pathname === '/' || url.pathname === '/index.html' || url.pathname.startsWith('/assets/')
        || ['/favicon.svg', '/manifest.webmanifest'].includes(url.pathname)) {
        return serveWebDocument(request, join(resources.ocean, 'node_modules', '@ocean', 'ocean-web-frontend', 'dist'))
      }
      if (shuttingDown) return new Response(null, { status: 503 })
      if (connection !== undefined) {
        return connection.contents === undefined ? new Response(null, { status: 503 }) : connection.host.forward(request)
      }
      if (backend.host === undefined || hostUrl === undefined || hostCookie === undefined) {
        return Promise.resolve(new Response(null, { status: 503 }))
      }
      return forwardWebRequest(request, hostUrl, hostCookie)
    }
    return new Response(null, { status: 404 })
  }
  protocol.handle(SCHEME, request => serveApplication(request))

  installDesktopDirectoryPicker(() => remoteConnection === undefined ? mainWindow : undefined)
  installMicrophonePermissions(session.defaultSession, () => mainWindow?.webContents, 'local')
  const shortcuts = installDesktopShortcuts(() => mainWindow, app.getPath('userData'),
    process.platform === 'darwin' ? 'macos' : process.platform === 'win32' ? 'windows' : 'linux', () => { refreshApplicationMenu() }, window => updateOverlays.input(window), activeContents)
  app.on('will-quit', () => { shortcuts.dispose() })

  ipcMain.handle(DESKTOP_IPC.boot, async (event) => {
    const owner = assertOwnedApplication(event)
    if (shuttingDown) throw new Error('Desktop Host is shutting down')
    const selected = remoteByContents.get(event.sender)
    if (selected !== undefined) {
      delete selected.publication
      publishHostSelection()
      return {
        injections: selected.host.injections, streamBaseUrl: selected.host.address, ownsHost: false,
        forwardedPorts: forwardedPorts(),
      }
    }
    await startup
    if (assertOwnedApplication(event) !== owner) throw new Error('Desktop application owner changed during startup')
    if (backend.host === undefined || hostUrl === undefined) throw new Error('Desktop Host is unavailable')
    localHostPublication = undefined
    publishHostSelection()
    return { injections, streamBaseUrl: new URL(hostUrl).origin, ownsHost: true, forwardedPorts: [] }
  })

  ipcMain.handle(DESKTOP_IPC.bootFailed, (event, message: unknown) => {
    assertDesktopSender(event, ['app'])
    const remote = remoteByContents.get(event.sender)
    if (remote !== undefined) {
      assertOwnedApplication(event)
      if (typeof message !== 'string') throw new Error('ocean desktop: startup failure must be text')
      failRemoteView(remote)
      return
    }
    if (event.sender !== activeContents() || event.senderFrame !== event.sender.mainFrame) {
      throw new Error('ocean desktop: rejected startup failure from a non-primary frame')
    }
    if (typeof message !== 'string') throw new Error('ocean desktop: startup failure must be text')
    reportFatal(new Error(message), 'web-boot')
  })

  ipcMain.handle(DESKTOP_IPC.browserProfile, (event, lease: unknown, request: unknown) => {
    assertProductSender(event)
    return browserGuests.runProfile(event.sender, lease, request, browserPasswords)
  })
  ipcMain.handle(DESKTOP_IPC.browserAcquire, (event, workspace: unknown) => {
    assertProductSender(event)
    const remote = remoteByContents.get(event.sender)
    const host = remote === undefined ? `local:${paths.profile}` : `remote:${remote.host.hostId}`
    return browserGuests.acquire(event.sender, host, workspace)
  })
  ipcMain.handle(DESKTOP_IPC.browserRelease, (event, lease: unknown) => {
    assertProductSender(event)
    return browserGuests.release(event.sender, lease)
  })
  ipcMain.handle(DESKTOP_IPC.browserAgentBind, (event, lease: unknown, sessionId: unknown) => {
    assertProductSender(event)
    browserGuests.bindAgent(event.sender, lease, sessionId)
  })
  ipcMain.handle(DESKTOP_IPC.browserAgentUnbind, (event, lease: unknown) => {
    assertProductSender(event)
    return browserGuests.unbindAgent(event.sender, lease)
  })
  ipcMain.handle(DESKTOP_IPC.browserAgentResume, (event, lease: unknown) => {
    assertProductSender(event)
    browserGuests.resumeAgent(lease)
  })

  const installHostSockets = (browserSession: Session, connection?: RemoteConnection): void => {
    browserSession.webRequest.onBeforeSendHeaders({ urls: ['ws://127.0.0.1/*', 'wss://*/*'] }, (details, callback) => {
      const owner = connection === undefined ? mainWindow?.webContents : connection.contents
      if (shuttingDown || owner === undefined || details.webContentsId !== owner.id || details.resourceType !== 'webSocket') {
        callback({})
        return
      }
      if (remoteByContents.get(owner) !== connection) { callback({ cancel: true }); return }
      const remote = connection?.host.transport
      const address = remote?.address ?? hostUrl
      const cookie = remote?.cookie ?? hostCookie
      if (address === undefined || cookie === undefined) { callback({}); return }
      const target = new URL(address)
      const requested = new URL(details.url)
      if (requested.host !== target.host || requested.protocol !== (target.protocol === 'https:' ? 'wss:' : 'ws:')) {
        callback({})
        return
      }
      const headers = Object.fromEntries(Object.entries(details.requestHeaders).map(([name, value]) => [name.toLowerCase(), value]))
      if (headers.origin !== 'dsh-app://app') { callback({ cancel: true }); return }
      if (remote !== undefined) {
        const mux = new URL('api/remote.mux', target)
        if (requested.pathname !== mux.pathname || requested.search !== '') { callback({ cancel: true }); return }
      }
      callback({ requestHeaders: { ...headers, origin: target.origin, cookie, 'sec-fetch-site': 'same-origin' } })
    })
  }
  installHostSockets(session.defaultSession)

  const assertMainApplication = (event: IpcMainInvokeEvent): BrowserWindow => {
    if (!event.senderFrame?.url.startsWith('dsh-app://app/')) throw new Error('Rejected Platform command')
    return assertProductSender(event)
  }
  const releaseDownloads = installFileActions(assertMainApplication,
    contents => remoteByContents.get(contents)?.host.address ?? hostUrl,
    contents => !remoteByContents.has(contents))
  ipcMain.on(PLATFORM_IPC.bootstrap, (event) => {
    try { event.returnValue = platformView.bootstrap(event) }
    catch { event.returnValue = null }
  })
  ipcMain.handle(PLATFORM_IPC.open, (event, page: unknown, bounds: unknown) => {
    const owner = assertMainApplication(event)
    if (remoteConnection !== undefined) throw new Error('Platform view requires the local Host')
    if (page !== 'usage' && page !== 'top-up') throw new Error('Invalid Platform page')
    return platformView.open(owner, page, platformBounds(bounds))
  })
  ipcMain.handle(PLATFORM_IPC.bounds, (event, bounds: unknown) => {
    assertMainApplication(event)
    platformView.setBounds(platformBounds(bounds))
  })
  ipcMain.handle(PLATFORM_IPC.close, (event) => { assertMainApplication(event); platformView.close() })
  // The selected application frame owns the native palette.
  ipcMain.on(DESKTOP_IPC.nativeThemeSet, (event, source: unknown) => {
    if (event.sender !== activeContents()
      || event.senderFrame !== event.sender.mainFrame
      || !event.senderFrame.url.startsWith(`${SCHEME}://app/`)) return
    if (source !== 'light' && source !== 'dark' && source !== 'system') return
    nativeTheme.themeSource = source
  })
  ipcMain.handle(DESKTOP_IPC.localeBootstrap, async (event) => {
    assertOwnedApplication(event)
    if (remoteByContents.has(event.sender)) return { languages: systemLanguages, preference: null }
    if (welcomeBackend === undefined) throw new Error('desktop welcome: backend unavailable')
    return { languages: systemLanguages, preference: (await welcomeBackend.readAppearance()).localePreference }
  })
  ipcMain.on(DESKTOP_IPC.localeChanged, (event, next: unknown) => {
    const window = mainWindow
    if (window === undefined || event.sender !== activeContents() || event.senderFrame !== event.sender.mainFrame
      || typeof next !== 'string') return
    const current = resolveDesktopStartupLocale(next, systemLanguages)
    writeDesktopLocaleCache(app.getPath('userData'), current.id)
    if (current.id === locale.id) return
    locale = current
    platformView.notifyLocaleChanged()
    windowsLanguage = locale.id
    refreshApplicationMenu()
  })
  ipcMain.handle(DESKTOP_IPC.updatesChannelGet, (event) => {
    assertProductSender(event)
    return channelState
  })
  let channelRequests = 0
  ipcMain.handle(DESKTOP_IPC.updatesChannelSet, async (event, channel: unknown): Promise<DesktopChannelChangeResult> => {
    assertProductSender(event)
    if (!isDesktopUpdateChannel(channel)) throw new Error('desktop update: unsupported channel')
    if (channelState === undefined) throw new Error('desktop update: settings are not initialized')
    channelRequests++
    publishChannel({ ...channelState, changing: true })
    try {
      const kind = await updates.switchChannel(channel, async () => {
        try { await channelSettings.save(channel) } catch (error) {
          if (channelSaveFailure(error) === 'uncertain') {
            updates.suspendConfiguration('desktop update: settings save outcome is unknown')
            publishChannel({ channel: updates.selectedChannel, packagedChannel, changing: true, error: 'read' })
          }
          throw error
        }
      })
      if (kind === 'applied') void mandatoryPolicy?.check('channel-change', true).catch((error: unknown) => { console.error(error) })
      return { kind, state: publishChannel({ channel: updates.selectedChannel, packagedChannel, changing: --channelRequests > 0 }) }
    } catch (error) {
      console.error('desktop update: channel change failed', error)
      const state = publishChannel({ ...channelState, changing: --channelRequests > 0,
        ...(updates.configurationFailure === 'cleanup' ? { error: 'cleanup' as const } : {}) })
      return { kind: 'failed', state, reason: channelSaveFailure(error) }
    }
  })
  ipcMain.handle(DESKTOP_IPC.updatesStatus, (event) => {
    assertProductSender(event)
    return updatePresentation(updates.state)
  })
  ipcMain.handle(DESKTOP_IPC.deviceInfo, (event) => {
    assertProductSender(event)
    return readDeviceInfo()
  })
  ipcMain.handle(DESKTOP_IPC.onboardingApiKey, async (event) => {
    assertProductSender(event)
    return (await readWelcomeState()).hasApiKey
  })
  ipcMain.on(DESKTOP_IPC.onboardingActive, (event, active: unknown) => {
    const window = mainWindow
    if (window === undefined || window.isDestroyed() || event.sender !== window.webContents
      || event.senderFrame !== window.webContents.mainFrame
      || !event.senderFrame.url.startsWith(`${SCHEME}://app/`) || typeof active !== 'boolean') return
    window.setMinimumSize(active ? 960 : 520, 600)
    if (active) {
      const { width, height } = window.getBounds()
      if (width < 960) window.setSize(960, height)
    }
  })
  ipcMain.handle(DESKTOP_IPC.updatesOpen, async (event) => {
    assertProductSender(event)
    await openUpdatePrompt()
  })

  let configurationPrompt: Promise<void> | undefined
  const showConfigurationError = (): Promise<void> => {
    configurationPrompt ??= Promise.resolve().then(async () => {
      while (channelState?.error !== undefined) {
        const result = await ordinaryMessageBox({ type: 'error', title: locale.messages.updateFailedTitle,
          message: configurationMessage(channelState.error, locale.messages),
          ...{ detail: channelSettings.path,
            buttons: [locale.messages.updateReloadSettings, locale.messages.updateShowSettingsFile, locale.messages.updateClose],
            defaultId: 0, cancelId: 2,
            keepOpenAction: { index: 1, run: () => { shell.showItemInFolder(channelSettings.path) } },
            action: { index: 0, run: async () => {
              if (channelRequests > 0 || channelState === undefined) return false
              channelRequests++
              publishChannel({ ...channelState, changing: true })
              try {
                const loaded = await channelSettings.load()
                if (loaded.kind === 'error') {
                  publishChannel({ ...channelState, changing: true, error: configurationFailure(loaded.error) })
                  return false
                }
                await updates.switchChannel(loaded.channel, async () => {})
                publishChannel({ channel: updates.selectedChannel, packagedChannel, changing: true })
                return true
              } catch (error) {
                console.error('desktop update: settings reload failed', error)
                publishChannel({ ...channelState,
                  ...(updates.configurationFailure === 'cleanup' ? { error: 'cleanup' as const } : {}) })
                return false
              } finally {
                publishChannel({ ...channelState, changing: --channelRequests > 0 })
              }
            } } },
        }, mandatoryUI?.confirmationWindow ?? currentDialogWindow())
        if (result.response !== 0) return
      }
    }).finally(() => { configurationPrompt = undefined })
    return configurationPrompt
  }

  let promptOperation: Promise<void> | undefined
  let policyAuthenticationQueued = false
  /** Present check results only while their captured channel revision remains current. */
  const openUpdatePrompt = (manual = false): Promise<void> => {
    if (channelState?.error !== undefined) {
      return showConfigurationError()
    }
    if (authenticationOperation !== undefined) {
      policyAuth?.focus(); updateDialog.focus()
    }
    if (!isMandatory() && (updates.state.phase === 'downloading' || updates.state.phase === 'verifying')) {
      if (updateDialog.isOpen) {
        updateDialog.focus()
        return Promise.resolve()
      }
      const options = { type: 'info' as const, title: locale.messages.updateCheckTitle,
        message: updates.state.phase === 'downloading' ? locale.messages.updateDownloadInProgress : locale.messages.updateVerifying,
        detail: updates.state.phase === 'downloading' ? locale.messages.updateDownloadDetail : '', buttons: [locale.messages.updateClose], cancelId: 0,
      }
      return ordinaryMessageBox(options).then(() => {}).catch(async (error: unknown) => {
        console.error(error)
        try { await dialog.showMessageBox(options) }
        catch (nativeError) { console.error(nativeError) }
      })
    }
    let failedOperation: 'check' | 'download' | 'install' = 'check'
    promptOperation ??= Promise.resolve().then(async () => {
      if (manual) updateJournal?.action('check-requested')
      const joinedPolicyAuthentication = authenticationOperation !== undefined
      if (joinedPolicyAuthentication) await authenticatePolicy()
      if (isMandatory()) {
        mandatoryUI?.focus()
        if (manual) await Promise.all([checkPolicyManually(), updateSchedule.check(true)])
        return
      }
      let controller: AbortController | undefined
      let progress: Promise<unknown> | undefined
      try {
        let state = updates.state
        const revision = updates.revision
        if (manual || state.phase === 'idle' || (state.phase === 'error' && state.failedOperation === 'check')) {
          controller = new AbortController()
          ordinaryDialogs.add(controller)
          const parent = currentDialogWindow()
          progress = parent === undefined ? Promise.resolve() : updateDialog.show(parent, { type: 'info', title: locale.messages.updateCheckTitle,
            message: locale.messages.updateChecking, buttons: [locale.messages.later], cancelId: 0, signal: controller.signal })
          if (!joinedPolicyAuthentication) {
            void checkPolicyManually('deferred').catch((error: unknown) => { console.error(error) })
          }
          state = await updateSchedule.check(true)
        }
        if (revision !== updates.revision) return
        if (isMandatory()) { mandatoryUI?.focus(); return }
        if (state.phase === 'error' && state.failedOperation === 'check') { await showUpdateFailure(state); return }
        if (state.phase === 'idle') {
          await ordinaryMessageBox({ type: 'info', title: locale.messages.updateCheckTitle,
            message: locale.messages.updateCurrent,
            detail: formatDesktopMessage(locale.messages.updateCurrentDetail, { version: app.getVersion() }) })
          return
        }
        if (state.phase === 'ready' || (state.phase === 'error' && state.failedOperation === 'install')) {
          if (state.version !== undefined) {
            failedOperation = 'install'
            await showUpdateFailure(await updates.install(state.version, revision))
          }
          return
        }
        if (state.phase !== 'available' && !(state.phase === 'error' && state.failedOperation === 'download')) return
        if (manual) {
          const result = await ordinaryMessageBox({ title: locale.messages.updateCheckTitle,
            message: formatDesktopMessage(locale.messages.updateAvailable, { version: state.version ?? '' }),
            detail: locale.messages.updateDetail,
            buttons: [locale.messages.updateDownload], cancelId: 1 })
          if (result.response !== 0) return
        }
        if (!isMandatory() && state.version !== undefined) {
          controller?.abort()
          failedOperation = 'download'
          await showUpdateFailure(await downloadUpdate(state.version, revision))
        }
      } finally {
        controller?.abort()
        if (controller !== undefined) ordinaryDialogs.delete(controller)
        await progress
      }
    }).catch((error: unknown) => showUpdateFailure({ phase: 'error', failedOperation,
      message: desktopErrorState(error).message }))
      .finally(() => { promptOperation = undefined; flushQueuedPolicyAuthentication() })
    return promptOperation
  }

  let authenticationOperation: Promise<DesktopPolicyState | undefined> | undefined
  const authenticatePolicy = () => {
    if (authenticationOperation !== undefined) { policyAuth?.focus(); updateDialog.focus() }
    authenticationOperation ??= runPolicyAuthentication().finally(() => { authenticationOperation = undefined })
    return authenticationOperation
  }
  const flushQueuedPolicyAuthentication = (): void => {
    if (!policyAuthenticationQueued || promptOperation !== undefined || authenticationOperation !== undefined
      || isMandatory() || quitting) return
    policyAuthenticationQueued = false
    void authenticatePolicy().catch((error: unknown) => { console.error(error) })
  }
  const queuePolicyAuthentication = (): void => {
    if (!desktopSettings.updates.allowTestAuthPopupWindow) return
    if (authenticationOperation !== undefined) {
      policyAuth?.focus(); updateDialog.focus()
      return
    }
    policyAuthenticationQueued = true
    flushQueuedPolicyAuthentication()
  }
  const runPolicyAuthentication = async () => {
    if (!desktopSettings.updates.allowTestAuthPopupWindow
      || policyAuth === undefined || mandatoryPolicy === undefined || quitting) return undefined
    const parent = mandatoryUI?.confirmationWindow ?? currentDialogWindow()
    if (parent === undefined) return undefined
    const consent = await updateDialog.show(parent, { type: 'info', title: locale.messages.policyLoginTitle,
      message: locale.messages.policyLoginRequired, buttons: [locale.messages.policyLogin, locale.messages.later], cancelId: 1 })
    if (consent.response !== 0 || isQuitting()) return undefined
    const outcome = await policyAuth.login()
    if (isQuitting() || outcome === 'cancelled') return undefined
    if (outcome === 'failed') {
      await updateDialog.show(parent, { type: 'error', title: locale.messages.policyLoginTitle,
        message: locale.messages.policyLoginFailed, buttons: [locale.messages.updateAcknowledge], cancelId: 0 })
      return undefined
    }
    // Drain a pre-login request before asking the server to evaluate the new cookies.
    await mandatoryPolicy.check('login-return')
    if (isQuitting()) return undefined
    return mandatoryPolicy.check('login-return', true)
  }

  const checkPolicyManually = async (authentication: 'immediate' | 'deferred' = 'immediate') => {
    if (authenticationOperation !== undefined) return authenticatePolicy()
    const policy = await mandatoryPolicy?.check('manual', true)
    if (policy?.error !== 'authentication-required' || !desktopSettings.updates.allowTestAuthPopupWindow) return policy
    if (authentication === 'immediate') return authenticatePolicy()
    queuePolicyAuthentication()
    return policy
  }

  const automaticCheck = (): void => {
    if (!quitting) void mandatoryPolicy?.check('foreground-or-resume').catch((error: unknown) => { console.error(error) })
    if (!quitting) void updateSchedule.check().catch((error: unknown) => { console.error(error) })
  }
  powerMonitor.on('resume', automaticCheck)
  app.on('will-quit', () => {
    updateSchedule.dispose()
    powerMonitor.off('resume', automaticCheck)
    updates.dispose()
  })

  if (process.platform === 'darwin' && app.dock !== undefined) {
    const resources = development ? join(app.getAppPath(), 'resources') : process.resourcesPath
    setMacDockIcon<NativeImage>(resources, path => nativeImage.createFromPath(path), app.dock)
  }

  const applicationIconPath = development ? join(app.getAppPath(), 'resources', 'icon-windows.png')
    : join(process.resourcesPath, 'icon.png')
  app.setAboutPanelOptions({
    applicationName: 'Ocean',
    applicationVersion: app.getVersion(),
    // The release has no separate build number; omit Electron's bundle version.
    version: '',
    copyright: '',
    iconPath: applicationIconPath,
  })
  // A custom application menu replaces Electron's default menu, so macOS needs
  // its standard menus and application hide commands declared explicitly.
  // Keep app.name stable: Electron derives its default userData directory from it.
  const darwin = process.platform === 'darwin'
  // A copy of Electron 44's macOS Edit menu that binds Paste and Match Style to Shift+Command+V
  // (#7782) and keeps Electron's Option+Shift+Command+V as a hidden alias.
  const macEditMenu = (messages: DesktopMessages): MenuItemConstructorOptions => ({ role: 'editMenu', submenu: [
    { role: 'undo' },
    { role: 'redo' },
    { type: 'separator' },
    { role: 'cut' },
    { role: 'copy' },
    { role: 'paste' },
    { role: 'pasteAndMatchStyle', accelerator: 'Shift+Command+V' },
    { role: 'pasteAndMatchStyle', accelerator: 'Option+Shift+Command+V', visible: false, acceleratorWorksWhenHidden: true },
    { role: 'delete' },
    { role: 'selectAll' },
    { type: 'separator' },
    { label: messages.substitutionsMenu, submenu: [
      { role: 'showSubstitutions' },
      { type: 'separator' },
      { role: 'toggleSmartQuotes' },
      { role: 'toggleSmartDashes' },
      { role: 'toggleTextReplacement' },
    ] },
    { label: messages.speechMenu, submenu: [{ role: 'startSpeaking' }, { role: 'stopSpeaking' }] },
  ] })
  const platformMenus = (): MenuItemConstructorOptions[] => darwin
    ? [shortcuts.fileMenu(currentDesktopLocale().messages), macEditMenu(currentDesktopLocale().messages), { role: 'windowMenu' }]
    : [{ role: 'editMenu' }]
  const hideCommands: MenuItemConstructorOptions[] = darwin
    ? [{ role: 'hide', label: currentDesktopLocale().messages.hideApplication },
      { role: 'hideOthers', label: currentDesktopLocale().messages.hideOtherApplications },
      { role: 'unhide', label: currentDesktopLocale().messages.showAllApplications }, { type: 'separator' }]
    : []
  const applicationItems = (): MenuItemConstructorOptions[] => [
    // Windows has no system About panel; Electron's fallback is a plain
    // message box, so the shell shows its own dimmed dialog instead.
    process.platform === 'win32'
      ? { label: currentDesktopLocale().messages.aboutMenu,
        click: () => { void showAbout().catch((error: unknown) => { console.error(error) }) } }
      : { label: currentDesktopLocale().messages.aboutMenu, role: 'about' },
    { type: 'separator' },
    { label: currentDesktopLocale().messages.remoteConnectMenu, enabled: !switchingHost,
      click: () => { void openRemoteDialog() } },
    { label: currentDesktopLocale().messages.remoteLocalHostLaunchMenu, type: 'checkbox', checked: startLocalHostAtLaunch,
      click: () => { void toggleLocalHostAtLaunch() } },
    ...(remoteOnly ? [] : [{
      label: currentDesktopLocale().messages.remoteLocalMenu, enabled: remoteConnection !== undefined && !switchingHost,
      click: () => { selectRemoteConnection() } },
    ]),
    ...remoteConnections.size === 0 ? [] : [{
      label: currentDesktopLocale().messages.remoteHostsMenu, enabled: !switchingHost,
      submenu: [...remoteConnections.values()].map(connection => ({
        label: connection.host.address,
        type: 'radio' as const,
        checked: connection === remoteConnection,
        click: () => { selectRemoteConnection(connection) },
      })),
    }],
    ...remoteConnection === undefined ? [] : [{
      label: currentDesktopLocale().messages.remoteDisconnectMenu, enabled: !switchingHost,
      click: () => {
        const connection = remoteConnection
        if (connection === undefined) return
        const disconnected = disconnectRemoteConnection(connection)
        // Without a local workspace to return to, the form is what remains.
        if (remoteOnly) void disconnected.then(() => { return openRemoteDialog() }).catch(reportRemoteCleanupFailure)
        else void disconnected.catch(reportRemoteCleanupFailure)
      },
    }],
    { label: currentDesktopLocale().messages.checkUpdatesMenu, click: () => { void openUpdatePrompt(true) } },
    ...process.platform === 'darwin' || process.platform === 'win32'
      ? [{ label: currentDesktopLocale().messages.cliCommandMenu, click: () => { void commandManager.show() } }] : [],
    { type: 'separator' },
    ...development ? [
      { label: currentDesktopLocale().messages.reloadPageMenu, role: 'reload' as const },
      { label: currentDesktopLocale().messages.restartAppHostMenu, click: () => {
        if (quitting) return
        app.relaunch()
        quitWithoutConfirmation()
      } },
    ] : [],
    { role: 'toggleDevTools', label: currentDesktopLocale().messages.toggleDevToolsMenu },
    { type: 'separator' },
    ...hideCommands,
    { role: 'quit', ...(darwin ? { label: currentDesktopLocale().messages.quitApplication }
      : process.platform === 'win32' ? { label: currentDesktopLocale().messages.exitApplication } : {}) },
  ]
  const devToolsF12Shortcut: MenuItemConstructorOptions = { role: 'toggleDevTools', visible: false, accelerator: 'F12' }
  const windowsDevToolsShortcuts: MenuItemConstructorOptions[] = [
    { role: 'toggleDevTools', visible: false },
    devToolsF12Shortcut,
  ]
  const refreshApplicationMenu = (): void => {
    Menu.setApplicationMenu(Menu.buildFromTemplate(process.platform === 'win32'
      ? windowsDevToolsShortcuts : [{
        label: darwin ? app.name : currentDesktopLocale().messages.application,
        submenu: [...applicationItems(), devToolsF12Shortcut],
      }, ...platformMenus()]))
    tray?.relabel()
  }
  refreshApplicationMenu()
  const trayIconPath = development ? join(app.getAppPath(), 'resources', 'tray-windows.ico') : join(process.resourcesPath, 'tray.ico')
  if (process.platform === 'win32' || process.platform === 'linux') {
    // The tray is the way back to a hidden window; without it, relaunching the application still focuses it.
    try {
      tray = new DesktopTray({ iconPath: process.platform === 'linux' ? applicationIconPath : trayIconPath, locale: currentDesktopLocale,
        open: () => { focusPrimaryWindow() }, quit: () => { app.quit() } })
    } catch (error) { console.warn('desktop tray: unavailable', error) }
  }
  const backgroundNotice = process.platform === 'win32'
    ? new DesktopBackgroundNotice({ markerPath: join(app.getPath('userData'), 'background-close-confirmed'),
      locale: () => locale, show: ordinaryMessageBox, focus: () => { updateDialog.focus() } })
    : undefined
  const quitConfirmation = new DesktopQuitConfirmation({
    locale: () => locale,
    inspect: () => backend.host?.inspectQuit(),
    // No owner window: a hidden window stays hidden and the native box is its own top-level window.
    show: options => dialog.showMessageBox(options),
    // macOS raises the open alert with the application; Electron exposes no handle to the Windows task
    // dialog, so a repeated request there only joins the open decision.
    focus: () => { if (process.platform === 'darwin') app.focus({ steal: true }) },
    // The task dialog draws its main icon at the system icon size; the multi-size ICO yields that
    // size directly, where the 1024 px PNG would be scaled down by GDI.
    ...(process.platform === 'win32' ? { icon: nativeImage.createFromPath(trayIconPath) } : {}),
  })

  if (process.platform === 'win32') {
    ipcMain.handle(DESKTOP_IPC.windowsMenu, (event, name: unknown, x: unknown, y: unknown) => {
      assertDesktopSender(event, ['app'])
      if (mainWindow === undefined || event.sender !== activeContents()
        || event.senderFrame !== event.sender.mainFrame) throw new Error('desktop menu: rejected sender')
      if ((name !== 'application' && name !== 'edit')
        || typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)
        || x < 0 || y < 0 || x > 100_000 || y > 100_000) throw new Error('desktop menu: invalid popup request')
      const window = mainWindow
      // Editor-owned history listens to key events rather than Chromium's native undo stack.
      const editItem = (label: string, keyCode: string, modifiers: Array<'control'>, accelerator?: string): MenuItemConstructorOptions => ({
        label,
        ...(accelerator === undefined ? {} : { accelerator }),
        click: () => {
          shortcuts.sendEditingKey(keyCode, modifiers)
        },
      })
      const items: MenuItemConstructorOptions[] = name === 'application' ? applicationItems() : [
        editItem(currentDesktopLocale().messages.undo, 'Z', ['control'], 'Ctrl+Z'),
        editItem(currentDesktopLocale().messages.redo, 'Y', ['control'], 'Ctrl+Y'),
        { type: 'separator' },
        editItem(currentDesktopLocale().messages.cut, 'X', ['control'], 'Ctrl+X'),
        editItem(currentDesktopLocale().messages.copy, 'C', ['control'], 'Ctrl+C'),
        editItem(currentDesktopLocale().messages.paste, 'V', ['control'], 'Ctrl+V'),
        editItem(currentDesktopLocale().messages.delete, 'Delete', []),
        { type: 'separator' },
        editItem(currentDesktopLocale().messages.selectAll, 'A', ['control'], 'Ctrl+A'),
      ]
      const zoom = event.sender.getZoomFactor()
      return new Promise<void>((resolve) => {
        Menu.buildFromTemplate(items).popup({ window, x: Math.round(x * zoom), y: Math.round(y * zoom), callback: resolve })
      })
    })
    ipcMain.on(DESKTOP_IPC.windowsAppearance, (event, _language: unknown, color: unknown, symbolColor: unknown) => {
      if (mainWindow === undefined || event.sender !== mainWindow.webContents
        || event.senderFrame !== mainWindow.webContents.mainFrame) return
      if (!event.senderFrame.url.startsWith(`${SCHEME}://app/`)) return
      // Document lang starts as English before Host locale bootstrap; only localeChanged owns shell language.
      // Empty colors precede client stylesheet installation; only CSS color values cross IPC.
      const validColor = (value: unknown): value is string => typeof value === 'string'
        && /^(?:#[\da-f]{3,8}|rgba?\([\d.,%\s]+\))$/iu.test(value)
      if (validColor(color) && validColor(symbolColor)) mainWindow.setTitleBarOverlay({ color, symbolColor })
    })
  }

  const hideMainWindow = (window: BrowserWindow): void => {
    if (process.platform === 'darwin' && window.isFullScreen()) {
      // Hiding a fullscreen window leaves an empty black space; leave fullscreen first.
      window.once('leave-full-screen', () => { if (!window.isDestroyed()) window.hide() })
      window.setFullScreen(false)
    } else {
      window.hide()
    }
  }
  const createMainWindow = (): BrowserWindow => {
    const window = createWindow(appPreload, false, true)
    const contents = window.webContents
    applicationOwners.set(contents, window)
    mainWindow = window
    browserGuests.bind(window, (guest, name) => shortcuts.attachGuest(window, guest, name))
    shortcuts.attach(window)
    window.on('focus', automaticCheck)
    // Closing hides: the page and the Host keep running, and the next show resumes the same document.
    window.on('close', (event) => {
      if (quitting || shellInstallerOwnsQuit || sessionEnding) return
      event.preventDefault()
      if (updateDialog.isOpen) { updateDialog.focus(); return }
      const hide = (): void => {
        if (!quitting && !shellInstallerOwnsQuit && !sessionEnding && !window.isDestroyed()) hideMainWindow(window)
      }
      if (backgroundNotice === undefined) hide()
      else backgroundNotice.close(hide)
    })
    if (process.platform === 'win32') {
      // Shutdown, restart, and log-off must not wait on a confirmation. query-session-end is only a
      // question that another application can veto without any follow-up message, so it does not count.
      window.on('session-end', () => { sessionEnding = true })
    } else {
      // The macOS power-off notification arrives before the terminate request; a cancelled shutdown
      // leaves the process running, and user attention on the window shows the session continues.
      window.on('focus', () => { sessionEnding = false })
      window.on('show', () => { sessionEnding = false })
    }
    window.on('closed', () => {
      applicationOwners.delete(contents)
      if (mainWindow === window) mainWindow = undefined
    })
    window.webContents.on('console-message', (details) => {
      if (details.level !== 'error') return
      rendererConsole.push(`${details.sourceId}:${String(details.lineNumber)} ${details.message}`)
    })
    window.webContents.on('did-fail-load', (_event, code, description, url, isMainFrame) => {
      if (isMainFrame && code !== -3 && !quitting && !window.isDestroyed()) {
        reportFatal(new Error(`Desktop page failed to load: ${url} (${String(code)}: ${description})`), 'renderer')
      }
    })
    window.webContents.on('preload-error', (_event, _path, error) => {
      if (!quitting && !window.isDestroyed()) reportFatal(error, 'renderer')
    })
    window.webContents.on('render-process-gone', (_event, details) => {
      navigation = undefined
      if (!quitting && !window.isDestroyed() && details.reason !== 'clean-exit') {
        reportFatal(new Error(`Desktop renderer exited: ${details.reason}`), 'renderer')
      }
    })
    return window
  }
  const enterWorkspace = async ({ activate = true }: { activate?: boolean } = {}): Promise<void> => {
    if (quitting) return
    const window = mainWindow ?? createMainWindow()
    await navigateMain(applicationUrl)
    if (isQuitting() || recovery.active || window.isDestroyed()) return
    if (process.platform === 'win32') window.setBackgroundColor(chromeFallbackFill())
    if (activate) window.show()
    else window.showInactive()
    enteredWorkspace = true
    if (queuedPairing !== undefined) {
      const pairing = queuedPairing
      queuedPairing = undefined
      void openRemoteDialog(undefined, pairing)
    }
    if (raiseAfterUpdate) {
      raiseAfterUpdate = false
      window.moveTop()
      window.focus()
    }
    if (activate && development && process.env.OCEAN_DESKTOP_OPEN_DEVTOOLS !== '0') {
      window.webContents.openDevTools({ mode: 'detach' })
    }
  }
  /**
   * Show the connection form as the window's own document, the home of a Desktop that starts no local Host.
   * The form and its handlers are the dialog's; the window differs, so nothing closes it.
   * @param disconnectedAddress - Address to offer first, when a connection just ended.
   * @returns After the form document loaded, or at once when it already shows.
   */
  async function showRemoteHome(disconnectedAddress?: string): Promise<void> {
    const window = mainWindow
    if (window === undefined || window.isDestroyed() || isQuitting() || isMandatory()) return
    disconnectedRemoteAddress = disconnectedAddress
    remoteDialog = window
    await window.loadURL(remoteDialogUrl).catch((error: unknown) => { reportFatal(error, 'main') })
  }

  async function openRemoteDialog(disconnectedAddress?: string, pairing?: PairingLink): Promise<void> {
    const parent = mainWindow
    if (parent === undefined || parent.isDestroyed() || isQuitting() || isMandatory()) return
    if (remoteOnly) {
      pendingPairing = pairing
      await showRemoteHome(disconnectedAddress)
      return
    }
    if (remoteDialog !== undefined && pairing === undefined) { remoteDialog.focus(); return }
    if (remoteDialog !== undefined) {
      // A pairing link replaces whatever the open form was showing.
      const replaced = remoteDialog
      remoteDialog = undefined
      remoteConnectAbort?.abort()
      replaced.destroy()
    }
    pendingPairing = pairing
    const window = new BrowserWindow({
      parent, modal: true, show: false, useContentSize: true, width: 560, height: 620,
      resizable: false, maximizable: false, fullscreenable: false,
      title: locale.messages.remoteDialogTitle, autoHideMenuBar: true,
      webPreferences: { preload: appPreload, sandbox: true, contextIsolation: true, nodeIntegration: false },
    })
    remoteDialog = window
    disconnectedRemoteAddress = disconnectedAddress
    window.setMenu(null)
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    window.webContents.on('will-navigate', (event) => { event.preventDefault() })
    window.once('closed', () => {
      if (remoteDialog !== window) return
      remoteConnectAbort?.abort()
      remoteDialog = undefined
      disconnectedRemoteAddress = undefined
      pendingPairing = undefined
    })
    try {
      await window.loadURL(remoteDialogUrl)
      if (!window.isDestroyed()) window.show()
    } catch (_error) {
      if (!window.isDestroyed()) window.destroy()
      await ordinaryMessageBox({ type: 'error', message: locale.messages.remoteSwitchFailed })
    }
  }

  const assertRemoteDialog = (event: IpcMainInvokeEvent): BrowserWindow => {
    const window = remoteDialog
    if (window === undefined || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame
      || event.senderFrame.url !== remoteDialogUrl) throw new Error('Rejected remote connection command')
    return window
  }
  app.on('will-quit', () => { relay?.stop() })
  ipcMain.handle(DESKTOP_IPC.remoteRelay, async (event, enable: unknown) => {
    assertRemoteDialog(event)
    if (!relay || typeof enable !== 'boolean') return false
    if (!enable) {
      relay.stop()
      return true
    }
    if (isQuitting() || isMandatory()) return false
    const cancel = (): void => { relay.stop() }
    event.sender.once('destroyed', cancel)
    event.sender.once('did-start-loading', cancel)
    try {
      return await relay.start()
    } finally {
      event.sender.off('destroyed', cancel)
      event.sender.off('did-start-loading', cancel)
    }
  })
  ipcMain.handle(DESKTOP_IPC.remoteForm, async (event) => {
    assertRemoteDialog(event)
    const disconnectedAddress = disconnectedRemoteAddress
    // The list needs identities and routes only; tokens stay in the main process.
    const saved = await remoteStore.machines().then(
      machines => ({
        addresses: machines.flatMap(machine => machine.routes),
        machines: machines.map(({ hostId, routes }) => ({ hostId, routes })), unreadable: false,
      }),
      () => ({ addresses: [], machines: [], unreadable: true }),
    )
    return {
      relay: await relay?.status(),
      ...saved, address: disconnectedAddress ?? saved.addresses.at(-1), canSave: remoteStore.canSave,
      pairing: pendingPairing === undefined ? undefined : { address: pendingPairing.address },
      notice: disconnectedAddress !== undefined ? locale.messages.remoteSessionEnded
        : saved.unreadable ? locale.messages.remoteSavedUnreadable : undefined,
      messages: {
        relayStart: locale.messages.remoteRelayStart, relayStop: locale.messages.remoteRelayStop,
        relayHint: locale.messages.remoteRelayHint, relayFailed: locale.messages.remoteRelayFailed,
        phone: locale.messages.remotePhone, phoneHint: locale.messages.remotePhoneHint,
        phoneUnavailable: locale.messages.remotePhoneUnavailable, phoneExpired: locale.messages.remotePhoneExpired,
        showQr: locale.messages.remoteShowQr, qrHint: locale.messages.remoteQrHint,
        title: locale.messages.remoteDialogTitle, hint: locale.messages.remoteDialogHint, pairHint: locale.messages.remotePairHint,
        address: locale.messages.remoteAddress, token: locale.messages.remoteToken, remember: locale.messages.remoteRemember,
        connect: locale.messages.remoteConnect, forget: locale.messages.remoteForget,
        cancel: locale.messages.cancel, failure: locale.messages.remoteSwitchFailed,
        invalidAddress: locale.messages.remoteAddressInvalid, saveUnavailable: locale.messages.remoteSaveUnavailable,
        incompatible: locale.messages.remoteProtocolIncompatible,
        hostIdentity: locale.messages.remoteHostIdentity, hostRoutes: locale.messages.remoteHostRoutes,
        hostDifferent: locale.messages.remoteHostDifferent,
        sshLabel: locale.messages.remoteSshLabel, sshHint: locale.messages.remoteSshHint,
        sshStart: locale.messages.remoteSshStart, sshStarting: locale.messages.remoteSshStarting,
        sshSteps: {
          inspect: locale.messages.remoteSshInspect, download: locale.messages.remoteSshDownload,
          verify: locale.messages.remoteSshVerify, extract: locale.messages.remoteSshExtract,
          serve: locale.messages.remoteSshStarting, pair: locale.messages.remoteSshPair,
        },
        setupHint: locale.messages.remoteSetupHint, sshInstall: locale.messages.remoteSshInstall,
        nearby: locale.messages.remoteNearby, retry: locale.messages.remoteRetry,
        empty: locale.messages.remoteEmpty, discoveryFailed: locale.messages.remoteDiscoveryFailed,
        logoutUnconfirmed: locale.messages.remoteLogoutUnconfirmed,
        done: locale.messages.remoteDone, connecting: locale.messages.remoteConnecting,
        machines: locale.messages.remoteMachinesLabel, savedBadge: locale.messages.remoteSavedBadge,
        sshBadge: locale.messages.remoteSshBadge, tailscaleBadge: locale.messages.remoteTailscaleBadge,
        lanBadge: locale.messages.remoteLanBadge,
        setup: locale.messages.remoteSetupAction, pair: locale.messages.remotePairAction,
        forgetMachine: locale.messages.remoteForgetMachine, discovering: locale.messages.remoteDiscovering,
        refresh: locale.messages.remoteRefresh, tailscaleMissing: locale.messages.remoteTailscaleMissing,
        otherWays: locale.messages.remoteOtherWays, password: locale.messages.remotePasswordLabel,
        passwordHint: locale.messages.remotePasswordHint, back: locale.messages.remotePasswordBack,
      },
    }
  })
  ipcMain.handle(DESKTOP_IPC.remoteProbe, async (event, address: unknown) => {
    assertRemoteDialog(event)
    const messages = currentDesktopLocale().messages
    if (typeof address !== 'string' || address.length > 2048) return remoteFailure('invalid-input', messages)
    try {
      const mount = DeviceClient.parseAddress(address).href
      const machines = await remoteStore.machines().catch(() => [])
      const routed = machines.find(machine => machine.routes.includes(mount))
      if (routed !== undefined) return { hostId: routed.hostId, known: true, saved: true, routes: routed.routes }
      // A route the record does not know yet may still reach a saved machine; report it without sending a token.
      const probe = await new DeviceClient(mount).probe(AbortSignal.timeout(10_000))
      const machine = machines.find(entry => entry.hostId === probe.id)
      return {
        hostId: probe.id, known: machine !== undefined, saved: false,
        ...machine === undefined ? {} : { routes: machine.routes },
      }
    } catch (error) { return remoteErrorResult(error, messages) }
  })
  ipcMain.handle(DESKTOP_IPC.remoteSshStart, async (event, host: unknown) => {
    const window = assertRemoteDialog(event)
    const messages = currentDesktopLocale().messages
    if (switchingHost || remoteConnectionsClosing || isQuitting() || isMandatory()) return remoteFailure('busy', messages)
    if (typeof host !== 'string' || host.length > 255) return remoteFailure('invalid-input', messages)
    // Preparing a machine downloads and unpacks a release, so the deadline covers the whole run.
    const cancellation = new AbortController()
    const signal = AbortSignal.any([cancellation.signal, AbortSignal.timeout(REMOTE_SSH_TIMEOUT_MS)])
    const cancel = (): void => { cancellation.abort() }
    switchingHost = true
    remoteConnectAbort = cancellation
    event.sender.once('did-start-loading', cancel)
    event.sender.once('destroyed', cancel)
    refreshApplicationMenu()
    let provisioned: Awaited<ReturnType<typeof provisionRemoteHost>>
    try {
      provisioned = await provisionRemoteHost({
        host, version: app.getVersion(), signal,
        onProgress: ({ step, done }) => {
          if (!signal.aborted) event.sender.send(DESKTOP_IPC.remoteSshProgress, { step, done })
        },
      })
      signal.throwIfAborted()
    } catch (error) {
      return remoteErrorResult(error, messages)
    } finally {
      event.sender.off('did-start-loading', cancel)
      event.sender.off('destroyed', cancel)
      remoteConnectAbort = undefined
      switchingHost = false
      if (!isQuitting()) refreshApplicationMenu()
    }
    const pairing = parsePairing(provisioned.link)
    if (pairing === undefined || URL.parse(provisioned.address)?.href !== pairing.address) {
      return remoteFailure('pair-link-invalid', messages)
    }
    queuedPairing = undefined
    const endpoint = new URL(pairing.address)
    if (endpoint.hostname.endsWith('.ts.net') && endpoint.pathname === '/') {
      return connectRemoteHost({
        address: pairing.address, token: '', remember: remoteStore.canSave, window, pairing: pairing.secret,
      })
    }
    pendingPairing = pairing
    return { kind: 'pairing', address: pairing.address }
  })
  ipcMain.handle(DESKTOP_IPC.remoteClose, (event) => {
    const window = assertRemoteDialog(event)
    // The home form has no window to close; a fresh form is what its Done state offers.
    if (window === mainWindow) { void showRemoteHome(); return }
    window.destroy()
  })
  ipcMain.handle(DESKTOP_IPC.remoteForget, async (event, address: unknown) => {
    assertRemoteDialog(event)
    const messages = currentDesktopLocale().messages
    if (switchingHost) return remoteFailure('busy', messages)
    if (address !== undefined && (typeof address !== 'string' || address.length > 2048)) return remoteFailure('invalid-input', messages)
    let mount: string | undefined
    let logout: Promise<void> | undefined
    let removed: readonly string[]
    try {
      mount = address === undefined ? undefined : DeviceClient.parseAddress(address).href
      const connection = [...remoteConnections.values()].find(entry => entry.host.address === mount)
      const removing = remoteStore.remove(mount).then((removedHosts) => {
        // The old view detaches synchronously. Its cookie and browser session can finish closing independently.
        if (connection !== undefined) logout = disconnectRemoteConnection(connection)
        return removedHosts
      })
      removingRemoteRoutes.add(removing)
      try { removed = await removing } finally { removingRemoteRoutes.delete(removing) }
    } catch (error) { return remoteErrorResult(error, messages) }
    let loggedOut = true
    try { await logout } catch (_error) { loggedOut = false }
    try {
      if (mount !== undefined) await remoteStore.clearForgottenRecovery(mount, removed, hostId => pendingPrompts.forget(`remote:${hostId}`))
    }
    catch (error) { return remoteErrorResult(error, messages) }
    return loggedOut ? { kind: 'forgotten', logout: 'confirmed' }
      : { kind: 'forgotten', logout: 'unconfirmed', message: messages.remoteLogoutUnconfirmed }
  })
  ipcMain.handle(DESKTOP_IPC.remoteConnect, async (event, address: unknown, token: unknown, remember: unknown) => {
    const window = assertRemoteDialog(event)
    if (typeof address !== 'string' || address.length > 2048 || typeof token !== 'string' || token.length > 512
      || typeof remember !== 'boolean') return remoteFailure('invalid-input', currentDesktopLocale().messages)
    return connectRemoteHost({ address, token, remember, window })
  })
  ipcMain.handle(DESKTOP_IPC.remotePhone, async (event, viaRelay: unknown) => {
    assertRemoteDialog(event)
    if (typeof viaRelay !== 'boolean' || isQuitting() || isMandatory()) return undefined
    if (viaRelay) {
      if (await relay?.status() !== 'active') return undefined
      return phoneCode(join(relayRoot, 'desktop.sock'), true)
    }
    const path = process.env.OCEAN_DESKTOP_DEVICE_ADMIN_SOCKET
      ?? join(app.getPath('home'), '.ocean-server', process.platform === 'darwin' ? 'macos' : 'run', 'admin.sock')
    return phoneCode(path)
  })
  ipcMain.handle(DESKTOP_IPC.remoteQr, (event) => {
    assertRemoteDialog(event)
    if (pendingPairing === undefined) return undefined
    const { address, secret } = pendingPairing
    return encode(`${address}#pair=${secret}`, { border: 4, ecc: 'L' }).data
  })
  ipcMain.handle(DESKTOP_IPC.remotePairLink, (event, link: unknown) => {
    assertRemoteDialog(event)
    const messages = currentDesktopLocale().messages
    const parsed = typeof link === 'string' && link.length <= 2048 ? parsePairing(link) : undefined
    if (parsed === undefined) return remoteFailure('pair-link-invalid', messages)
    pendingPairing = parsed
    return { kind: 'pairing', address: parsed.address } satisfies DesktopRemoteResult
  })
  ipcMain.handle(DESKTOP_IPC.remotePair, async (event) => {
    const window = assertRemoteDialog(event)
    const pairing = pendingPairing
    if (pairing === undefined) return remoteFailure('pair-link-invalid', currentDesktopLocale().messages)
    const result = await connectRemoteHost({
      address: pairing.address, token: '', remember: remoteStore.canSave, window, pairing: pairing.secret,
    })
    if (result.kind === 'connected' && pendingPairing === pairing) pendingPairing = undefined
    return result
  })
  ipcMain.handle(DESKTOP_IPC.remoteDiscover, async (event): Promise<RemoteDiscovery> => {
    assertRemoteDialog(event)
    const [targets, peers, machines, local] = await Promise.all([
      readSshTargets(app.getPath('home')), readTailscalePeers(), remoteStore.machines().catch(() => []), discoverLanHosts(probeRoute),
    ])
    const tailscaleAvailable = Array.isArray(peers)
    const hosts = tailscaleAvailable ? await discoverHosts({ peers, ports: SERVE_PORT_CANDIDATES, probe: probeRoute }) : []
    const addresses = [...machines.flatMap(machine => machine.routes), ...[...hosts, ...local].map(host => host.address)]
    const knownNames = new Set(addresses.map(route => new URL(route).hostname.toLowerCase()))
    const identities = new Set(machines.map(machine => machine.hostId))
    // LAN advertisements can add a pairing choice, never a new destination for an existing token.
    const seen = new Set([...identities, ...hosts.map(host => host.hostId)])
    const lan = local.filter(({ hostId }) => {
      if (seen.has(hostId)) return false
      seen.add(hostId)
      return true
    })
    const ssh = targets.filter(target => !knownNames.has(target.hostName.toLowerCase())).map(({ host, label }) => ({ host, label }))
    return {
      kind: 'discovered', ssh, tailscaleAvailable,
      ...lan.length > 0 && { lan },
      tailscale: hosts.map(host => ({ ...host, known: identities.has(host.hostId) })),
    }
  })
  ipcMain.handle(DESKTOP_IPC.remotePairPassword, async (
    event, address: unknown, password: unknown, expectedHostId?: unknown,
  ): Promise<DesktopRemoteResult> => {
    const window = assertRemoteDialog(event)
    const messages = currentDesktopLocale().messages
    if (typeof address !== 'string' || address.length > 2048 || typeof password !== 'string' || password.length === 0 || password.length > 256
      || (expectedHostId !== undefined && (typeof expectedHostId !== 'string' || !expectedHostId || expectedHostId.length > 256))) {
      return remoteFailure('invalid-input', messages)
    }
    let token: string
    try {
      const signal = AbortSignal.timeout(REMOTE_PAIR_PASSWORD_TIMEOUT_MS)
      const paired = await new DeviceClient(address).pairWithPassword({
        password, label: deviceLabel(), signal, ...expectedHostId !== undefined && { expectedHostId },
      })
      token = paired.token
    } catch (error) { return remotePasswordErrorResult(error, address, messages) }
    return connectRemoteHost({ address, token, remember: remoteStore.canSave, window })
  })

  function attachRemoteView(owner: BrowserWindow, connection: RemoteConnection): WebContents {
    const view = new WebContentsView({ webPreferences: {
      session: connection.browserSession,
      preload: appPreload,
      additionalArguments: ['--ocean-remote-host'],
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
    } })
    const contents = view.webContents
    connection.contents = contents
    applicationOwners.set(contents, owner)
    remoteByContents.set(contents, connection)
    const detachShortcuts = shortcuts.attachView(owner, contents)
    const resize = (): void => {
      const { width, height } = owner.getContentBounds()
      view.setBounds({ x: 0, y: 0, width, height })
    }
    const release = (): void => {
      if (connection.contents !== contents) return
      owner.removeListener('resize', resize)
      owner.removeListener('closed', release)
      detachShortcuts()
      delete connection.contents
      applicationOwners.delete(contents)
      remoteByContents.delete(contents)
      if (!owner.isDestroyed()) owner.contentView.removeChildView(view)
      if (!contents.isDestroyed()) contents.close({ waitForBeforeUnload: false })
    }
    connection.removeView = release
    connection.setVisible = (visible) => { view.setVisible(visible) }
    owner.on('resize', resize)
    owner.once('closed', release)
    contents.setWindowOpenHandler(({ url }) => {
      if (['http:', 'https:'].includes(new URL(url).protocol)) void shell.openExternal(url)
      return { action: 'deny' }
    })
    contents.on('will-navigate', (event) => { event.preventDefault() })
    contents.on('will-redirect', (event) => { event.preventDefault() })
    contents.on('preload-error', () => { failRemoteView(connection) })
    contents.on('render-process-gone', (_event, details) => {
      if (details.reason !== 'clean-exit') failRemoteView(connection)
    })
    view.setVisible(false)
    owner.contentView.addChildView(view)
    resize()
    return contents
  }

  function configureRemoteBrowserSession(connection: RemoteConnection): void {
    const { browserSession } = connection
    browserSession.protocol.handle(SCHEME, request => serveApplication(request, connection))
    installHostSockets(browserSession, connection)
    installMuxSignOut(connection)
    installMicrophonePermissions(browserSession, () => connection.contents, 'remote')
  }

  /** Watch the stream socket of the connection's current route; a refused sign-in there ends the connection. */
  function installMuxSignOut(connection: RemoteConnection): void {
    const { browserSession } = connection
    const mux = new URL('api/remote.mux', connection.host.address)
    mux.protocol = 'wss:'
    browserSession.webRequest.onHeadersReceived({ urls: [mux.href] }, (details, reply) => {
      reply({})
      const owner = connection.contents
      if (details.statusCode !== 401 || details.resourceType !== 'webSocket' || details.url !== mux.href
        || owner === undefined || details.webContentsId !== owner.id || remoteConnections.get(connection.host.hostId) !== connection) return
      const wasSelected = remoteConnection === connection
      void disconnectRemoteConnection(connection).then(async () => {
        if (wasSelected && remoteConnection === undefined) await openRemoteDialog(connection.host.address)
      }).catch(reportRemoteError)
    })
  }

  const routeSwitches = new Set<RemoteConnection>()

  /**
   * Move a connection whose route stopped answering to the first other route of its saved machine.
   * A machine whose token is not saved cannot sign in again, and a route that still answers is kept.
   * @param connection - Open connection whose page reported a lost Host.
   * @returns After the connection follows a new route, or after nothing changed.
   */
  async function switchRemoteRoute(connection: RemoteConnection): Promise<void> {
    if (routeSwitches.has(connection) || remoteConnections.get(connection.host.hostId) !== connection || isQuitting()) return
    routeSwitches.add(connection)
    const messages = currentDesktopLocale().messages
    try {
      const machine = (await remoteStore.machines().catch(() => [])).find(entry => entry.hostId === connection.host.hostId)
      if (machine === undefined || isQuitting()) return
      const current = connection.host.address
      const signal = AbortSignal.timeout(15_000)
      const route = await answeringRoute(machine, current, signal)
      if (route === current || isQuitting() || remoteConnections.get(machine.hostId) !== connection) return
      const next = await RemoteDesktopHost.connect(route, machine.token, signal, machine.hostId)
      if (isQuitting() || remoteConnections.get(machine.hostId) !== connection) {
        await next.close(AbortSignal.timeout(5_000))
        return
      }
      const previous = connection.host
      await stopRemoteNotifications(connection)
      if (isQuitting() || remoteConnections.get(machine.hostId) !== connection) {
        await next.close(AbortSignal.timeout(5_000))
        return
      }
      connection.host = next
      connection.notifications = startNotifications(new RemoteStreamMuxClient(path => next.openSocket(path, openDeviceStreamSocket)))
      // The page dials the previous route until told; a refused sign-in there must not end the connection meanwhile.
      installMuxSignOut(connection)
      connection.contents?.send(DESKTOP_IPC.routeChanged, { streamBaseUrl: next.address })
      const owner = mainWindow
      if (remoteConnection === connection && owner !== undefined && !owner.isDestroyed()) {
        owner.setTitle(formatDesktopMessage(messages.remoteWindowTitle, { host: new URL(next.address).host }))
      }
      refreshApplicationMenu()
      publishHostSelection()
      // The previous login ends when the route can be reached; otherwise the Host expires it.
      await previous.close(AbortSignal.timeout(5_000)).catch(() => {
        console.warn('ocean desktop: the login on the previous route of a switched Host was not closed')
      })
    } catch (error) {
      reportRemoteError(error)
    } finally {
      routeSwitches.delete(connection)
    }
  }

  ipcMain.on(DESKTOP_IPC.connectionLost, (event) => {
    if (event.senderFrame === null || event.senderFrame !== event.sender.mainFrame) return
    const connection = remoteByContents.get(event.sender)
    if (connection !== undefined) void switchRemoteRoute(connection)
  })

  async function releaseRemoteBrowserSession(browserSession: Session): Promise<void> {
    releaseDownloads(browserSession)
    browserSession.protocol.unhandle(SCHEME)
    browserSession.webRequest.onBeforeSendHeaders(null)
    browserSession.webRequest.onHeadersReceived(null)
    browserSession.setPermissionCheckHandler(() => false)
    browserSession.setPermissionRequestHandler((_contents, _permission, reply) => { reply(false) })
    await browserSession.closeAllConnections()
    await browserSession.clearStorageData()
  }

  function stopRemoteNotifications(connection: RemoteConnection): Promise<void> {
    if (connection.notificationClosing !== undefined) return connection.notificationClosing
    const notifications = connection.notifications
    delete connection.notifications
    if (notifications === undefined) return Promise.resolve()
    const closing = notifications.stop().catch((_error: unknown) => { console.warn('desktop: notification stream cleanup failed') })
      .finally(() => { if (connection.notificationClosing === closing) delete connection.notificationClosing })
    connection.notificationClosing = closing
    return closing
  }

  async function disposeRemoteConnection(connection: RemoteConnection): Promise<void> {
    const { host, browserSession } = connection
    const closing = stopRemoteNotifications(connection)
    const results = await Promise.allSettled([
      closing,
      host.close(AbortSignal.timeout(5_000)),
      releaseRemoteBrowserSession(browserSession),
    ])
    const failures: unknown[] = []
    for (const result of results) { if (result.status === 'rejected') failures.push(result.reason) }
    if (failures.length > 0) throw new AggregateError(failures, 'Remote Host cleanup failed')
  }

  ipcMain.handle(DESKTOP_IPC.hostSelection, (event) => {
    assertOwnedApplication(event)
    const { remoteHostsMenu, remoteLocalMenu } = currentDesktopLocale().messages
    const local = event.sender === mainWindow?.webContents
    return {
      label: remoteHostsMenu,
      revision: hostSelectionRevision,
      publicationRevision: (local ? localHostPublication : remoteByContents.get(event.sender)?.publication)?.revision ?? -1,
      selected: remoteConnection?.host.hostId ?? '',
      entries: [
        ...(remoteOnly ? [] : [{ id: '', label: remoteLocalMenu, ...pendingHostWork(localHostPublication),
          ...(local && localHostPublication?.projects !== undefined ? { projects: localHostPublication.projects } : {}) }]),
        ...[...remoteConnections.values()].map(({ host, publication }) => ({
          id: host.hostId, label: host.address, ...pendingHostWork(publication),
          ...(local && publication !== undefined ? {
            sessions: publication.sessions, projects: publication.projects, running: publication.running,
          } : {}),
        })),
      ],
    }
  })
  ipcMain.handle(DESKTOP_IPC.openDevices, (event) => {
    assertProductSender(event)
    if (switchingHost || remoteConnectionsClosing || isQuitting() || isMandatory()) throw hostNavigationUnavailable()
    return openRemoteDialog()
  })
  ipcMain.handle(DESKTOP_IPC.selectHost, (event, id: unknown) => {
    assertProductSender(event)
    selectRemoteConnection(resolveHostNavigation(id))
  })

  ipcMain.handle(DESKTOP_IPC.publishHostSessions, (event, values: unknown) => {
    assertOwnedApplication(event)
    const publication = readDesktopHostPublication(values)
    if (publication === undefined) return
    const connection = remoteByContents.get(event.sender)
    const previous = connection === undefined ? localHostPublication : connection.publication
    if (previous !== undefined && publication.revision <= previous.revision) return
    if (connection === undefined) localHostPublication = publication
    else connection.publication = publication
    publishHostSelection()
  })
  ipcMain.handle(DESKTOP_IPC.startHostSession, (event, hostId: unknown, workspaceId: unknown) => {
    const owner = assertProductSender(event)
    if (event.sender !== owner.webContents || typeof workspaceId !== 'string') throw hostNavigationUnavailable()
    const connection = resolveHostNavigation(hostId)
    const publication = connection === undefined ? localHostPublication : connection.publication
    const target = connection === undefined ? owner.webContents : connection.contents
    if (target === undefined || !publication?.projects?.some(row => row.id === workspaceId)) throw hostNavigationUnavailable()
    selectRemoteConnection(connection)
    target.send(DESKTOP_IPC.startOwnedSession, workspaceId)
  })
  ipcMain.handle(DESKTOP_IPC.openHostSession, (event, hostId: unknown, sessionId: unknown) => {
    const owner = assertProductSender(event)
    if (event.sender !== owner.webContents || typeof sessionId !== 'string') throw hostNavigationUnavailable()
    const connection = resolveHostNavigation(hostId)
    if (connection?.contents === undefined || !connection.publication?.sessions.some(row => row.id === sessionId)) {
      throw hostNavigationUnavailable()
    }
    selectRemoteConnection(connection)
    connection.contents.send(DESKTOP_IPC.openOwnedSession, sessionId)
  })

  function hostNavigationUnavailable(): HarnessError {
    return new HarnessError(currentDesktopLocale().messages.remoteSwitchFailed, 'DESKTOP_HOST_NAVIGATION_UNAVAILABLE')
  }

  /** Reject unavailable destinations before changing selection or sending a Session command. */
  function resolveHostNavigation(id: unknown): RemoteConnection | undefined {
    if (typeof id !== 'string' || switchingHost || remoteConnectionsClosing || isQuitting() || isMandatory()) {
      throw hostNavigationUnavailable()
    }
    if (id === '') {
      if (remoteOnly) throw hostNavigationUnavailable()
      return undefined
    }
    const connection = remoteConnections.get(id)
    if (connection?.contents === undefined || connection.contents.isDestroyed() || connection.bootFailed) {
      throw hostNavigationUnavailable()
    }
    return connection
  }

  function publishApplicationEvent(channel: string, ...values: readonly unknown[]): void {
    const contents = new Set([
      ...BrowserWindow.getAllWindows().map(window => window.webContents),
      ...[...remoteConnections.values()].map(connection => connection.contents),
    ])
    for (const view of contents) {
      if (view !== undefined && !view.isDestroyed()) view.send(channel, ...values)
    }
  }

  function publishHostSelection(): void {
    hostSelectionRevision++
    const local = mainWindow?.isDestroyed() === false ? mainWindow.webContents : undefined
    const contents = [local, ...[...remoteConnections.values()].map(connection => connection.contents)]
    for (const view of contents) {
      if (view !== undefined && !view.isDestroyed()) view.send(DESKTOP_IPC.hostSelectionChanged)
    }
  }

  function pendingHostWork(publication: DesktopHostPublication | undefined): {
    pendingApprovals?: number
    pendingQuestions?: number
  } {
    return publication === undefined ? {} : {
      pendingApprovals: publication.pendingApprovals, pendingQuestions: publication.pendingQuestions,
    }
  }

  let portForwards: { ports: PortForward[]; controller: AbortController } | undefined
  /** Bumped by every start and stop, so a start that awaited a previous stop cannot publish its own forwards. */
  let forwardEpoch = 0

  /** Loopback ports of this computer that reach the selected Host; empty when nothing is forwarded. */
  const forwardedPorts = (): number[] => portForwards?.ports.map(forward => forward.port) ?? []

  /** Tell the page on screen which Host ports it can reach on this computer's loopback. */
  const publishForwardedPorts = (): void => {
    const contents = activeContents()
    if (contents !== undefined && !contents.isDestroyed()) contents.send(DESKTOP_IPC.forwardedPorts, forwardedPorts())
  }

  /** Close the listeners of the current forwards without superseding a start that is still running. */
  const clearPortForwards = async (): Promise<void> => {
    const current = portForwards
    portForwards = undefined
    if (current === undefined) return
    publishForwardedPorts()
    current.controller.abort()
    await Promise.all(current.ports.map(port => port.close()))
  }

  const stopPortForwards = async (): Promise<void> => {
    forwardEpoch += 1
    await clearPortForwards()
  }

  /** Forward the configured Host ports of the selected connection to this computer's loopback. */
  const followPortForwards = async (connection: RemoteConnection): Promise<void> => {
    const epoch = ++forwardEpoch
    await clearPortForwards()
    // A newer selection or a stop superseded this one while the previous listeners closed.
    if (epoch !== forwardEpoch || remoteConfig.forwardPorts.length === 0 || isQuitting()) return
    const controller = new AbortController()
    const current = { ports: [] as PortForward[], controller }
    portForwards = current
    for (const port of remoteConfig.forwardPorts) {
      try {
        const forward = await forwardHostPort(currentHost(connection), port, { signal: controller.signal })
        if (epoch !== forwardEpoch) { await forward.close(); return }
        current.ports.push(forward)
      } catch (error) {
        if (epoch !== forwardEpoch) return
        // A port this computer already uses, or a Host that cannot be reached, leaves the other ports forwarded.
        console.warn(`ocean desktop: Host port ${String(port)} was not forwarded`, error)
      }
    }
    if (epoch === forwardEpoch) publishForwardedPorts()
  }

  function selectRemoteConnection(connection?: RemoteConnection): void {
    const owner = mainWindow
    if (owner === undefined || owner.isDestroyed() || isQuitting() || connection === remoteConnection) return
    if (connection !== undefined && isMandatory()) return
    if (connection !== undefined && remoteConnections.get(connection.host.hostId) !== connection) return
    platformView.close()
    remoteConnection?.setVisible?.(false)
    remoteConnection = connection
    connection?.setVisible?.(true)
    owner.setTitle(connection === undefined ? app.name : formatDesktopMessage(currentDesktopLocale().messages.remoteWindowTitle,
      { host: new URL(connection.host.address).host }))
    void (connection === undefined ? stopPortForwards() : followPortForwards(connection))
    const contents = activeContents()
    if (contents !== undefined && !contents.isDestroyed()) {
      contents.send(DESKTOP_IPC.updatesChannelChanged, channelState)
      contents.send(DESKTOP_IPC.updatesPresentation, updatePresentation(updates.state))
    }
    activeContents()?.focus()
    refreshApplicationMenu()
    publishHostSelection()
  }

  function reportRemoteError(error: unknown): void {
    console.error('Desktop remote operation failed', {
      name: error instanceof Error ? error.name : 'Error',
      code: error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : undefined,
    })
  }

  async function reportRemoteCleanupFailure(error: unknown): Promise<void> {
    reportRemoteError(error)
    if (isQuitting()) return
    try { await ordinaryMessageBox({ type: 'error', message: currentDesktopLocale().messages.remoteDisconnectUnconfirmed }) }
    catch (reportError) { reportRemoteError(reportError) }
  }

  function failRemoteView(connection: RemoteConnection): void {
    if (connection.contents === undefined || connection.bootFailed || isQuitting()) return
    connection.bootFailed = true
    const selected = remoteConnection === connection
    if (remoteConnections.get(connection.host.hostId) !== connection) return
    void disconnectRemoteConnection(connection).catch(reportRemoteError)
    if (selected) {
      void ordinaryMessageBox({ type: 'error', message: currentDesktopLocale().messages.remoteSwitchFailed })
        .catch(reportRemoteError)
    }
  }

  async function disconnectRemoteConnection(connection: RemoteConnection): Promise<void> {
    if (remoteConnections.get(connection.host.hostId) !== connection) return
    remoteConnections.delete(connection.host.hostId)
    if (remoteConnection === connection) selectRemoteConnection()
    connection.removeView?.()
    refreshApplicationMenu()
    publishHostSelection()
    await connection.dispose()
  }

  async function closeRemoteConnections(): Promise<void> {
    remoteConnectionsClosing = true
    remoteConnectAbort?.abort()
    await stopPortForwards()
    const openRemotes = [...remoteConnections.values()]
    remoteConnections.clear()
    remoteConnection = undefined
    for (const connection of openRemotes) connection.removeView?.()
    await Promise.all(openRemotes.map(connection => connection.dispose().catch(reportRemoteError)))
  }

  async function connectRemoteHost(input: {
    address: string
    token: string
    remember: boolean
    window: BrowserWindow
    /** One-time pairing grant to exchange for a device token before signing in. */
    pairing?: string
  }): Promise<DesktopRemoteResult> {
    const messages = currentDesktopLocale().messages
    if (switchingHost || remoteConnectionsClosing || isQuitting() || isMandatory()) return remoteFailure('busy', messages)
    switchingHost = true
    const cancellation = new AbortController()
    remoteConnectAbort = cancellation
    refreshApplicationMenu()
    let next: RemoteDesktopHost | undefined
    let prepared: RemoteConnection | undefined
    try {
      let token = input.token.trim()
      const enteredAddress = input.address.trim()
      const signal = AbortSignal.any([cancellation.signal, AbortSignal.timeout(15_000)])
      let pinnedHostId: string | undefined
      if (input.pairing !== undefined) {
        const paired = await new DeviceClient(enteredAddress).pair(input.pairing, signal)
        token = paired.token
        pinnedHostId = paired.host.id
      }
      const machines = await remoteStore.machines().catch(() => [])
      const address = enteredAddress || machines.at(-1)?.routes.at(-1)
      if (!address) return remoteFailure('invalid-input', messages)
      const mount = DeviceClient.parseAddress(address).href
      const routed = machines.find(machine => machine.routes.includes(mount))
      // An unsaved route with no entered token may still reach a known machine; ask the Host which one
      // without sending a secret, so its saved token carries over. A saved route needs no probe, and an
      // entered token is pinned by the login itself.
      let routeHostId = pinnedHostId
      if (routeHostId === undefined && routed === undefined && token === '') {
        try { routeHostId = (await new DeviceClient(mount).probe(signal)).id } catch (_error) {
          // The login reports the failure; the probe only decides whether a saved token can be reused.
        }
      }
      const saved = token ? undefined : machines.find(machine => machine.hostId === routeHostId) ?? routed
      if (token) next = await RemoteDesktopHost.connect(address, token, signal, routeHostId)
      else if (saved !== undefined) {
        // A saved machine may answer on another route when the chosen one does not; its token is pinned to its identity.
        const route = await answeringRoute(saved, address, signal)
        next = await RemoteDesktopHost.connect(route, saved.token, signal, saved.hostId)
      } else return remoteFailure('token-required', messages)
      // A concurrent Forget may still own the view this login would otherwise select.
      await Promise.allSettled(removingRemoteRoutes)
      signal.throwIfAborted()
      if (isQuitting() || isMandatory() || input.window.isDestroyed()) return remoteFailure('cancelled', messages)
      const authenticated = next
      const existing = remoteConnections.get(next.hostId)
      if (existing !== undefined) {
        selectRemoteConnection(existing)
      } else {
        if (remoteConnections.size >= remoteConfig.maxConnections) return remoteFailure('host-limit', messages)
        const owner = mainWindow
        if (owner === undefined || owner.isDestroyed()) return remoteFailure('cancelled', messages)
        const host = next
        const browserSession = session.fromPartition(`ocean-remote-${randomUUID()}`, { cache: false })
        let disposing: Promise<void> | undefined
        const connection: RemoteConnection = {
          host,
          browserSession,
          // A route switch replaces the host; disposal closes whichever one is current.
          dispose: () => disposing ??= disposeRemoteConnection(connection),
        }
        prepared = connection
        next = undefined
        configureRemoteBrowserSession(prepared)
        await attachRemoteView(owner, prepared).loadURL(applicationUrl)
        signal.throwIfAborted()
        if (prepared.bootFailed || isQuitting() || isMandatory() || owner.isDestroyed() || input.window.isDestroyed()) {
          return remoteFailure('cancelled', messages)
        }
        remoteConnections.set(host.hostId, prepared)
        prepared.notifications = startNotifications(new RemoteStreamMuxClient(path => host.openSocket(path, openDeviceStreamSocket)))
        selectRemoteConnection(prepared)
        prepared = undefined
      }
      let persistence: 'saved' | 'skipped' | 'failed' = 'skipped'
      if (input.remember && token) {
        try {
          await remoteStore.save({ address: authenticated.address, hostId: authenticated.hostId, token })
          persistence = 'saved'
        } catch (error) {
          reportRemoteError(error)
          persistence = 'failed'
        }
      }
      if (persistence !== 'failed' && !input.window.isDestroyed() && input.window !== mainWindow) input.window.destroy()
      return { kind: 'connected', persistence, ...(persistence === 'failed' ? { message: messages.remoteSaveFailed } : {}) }
    } catch (error) {
      return remoteErrorResult(error, messages)
    } finally {
      prepared?.removeView?.()
      await Promise.all([next?.close(AbortSignal.timeout(5_000)), prepared?.dispose()]).catch(reportRemoteCleanupFailure)
      remoteConnectAbort = undefined
      switchingHost = false
      if (!isQuitting()) { refreshApplicationMenu(); publishHostSelection() }
    }
  }

  /** Save whether the next launch starts a local Host; the running app keeps the mode it started in. */
  const toggleLocalHostAtLaunch = async (): Promise<void> => {
    const next = !startLocalHostAtLaunch
    try {
      await desktopSettingsFile.saveLocalHost(next)
    } catch (error) {
      console.error('desktop settings: could not save the local Host preference', error)
      return
    }
    startLocalHostAtLaunch = next
    refreshApplicationMenu()
    await ordinaryMessageBox({ type: 'info', message: currentDesktopLocale().messages.remoteLocalHostLaunchNote })
  }

  /** Start without a local Host: show the window, then sign in to the most recent saved machine or ask for one. */
  const openRemoteOnlyStart = async (): Promise<void> => {
    const window = currentMainWindow()
    if (window === undefined || window.isDestroyed() || isQuitting() || isMandatory()) return
    window.show()
    await openRemoteDialog()
    const dialog = remoteDialog
    if (dialog === undefined || dialog.isDestroyed() || switchingHost) return
    const address = (await remoteStore.addresses().catch(() => [])).at(-1)
    if (address === undefined) return
    await connectRemoteHost({ address, token: '', remember: false, window: dialog })
  }

  const openInitialWindow = async (): Promise<void> => {
    if (quitting || recovery.active) return
    if (welcomeBackend === undefined) throw new Error('desktop welcome: backend unavailable')
    const state = await welcomeBackend.readAppearance()
    if (isQuitting() || backend.state.phase !== 'ready') return
    nativeTheme.themeSource = state.themePreference
    locale = resolveDesktopStartupLocale(state.localePreference, systemLanguages)
    writeDesktopLocaleCache(app.getPath('userData'), locale.id)
    windowsLanguage = locale.id
    refreshApplicationMenu()
    // Provider configuration is optional at launch and remains available in Settings.
    await enterWorkspace()
  }
  focusPrimaryWindow = () => {
    if (quitting) return
    if (isMandatory()) { mandatoryUI?.focus(); return }
    const window = mainWindow
    if (window === undefined || window.isDestroyed()) {
      try { createMainWindow() } catch (error) { reportFatal(error, 'main'); return }
      void (remoteOnly ? openRemoteOnlyStart() : backend.state.phase === 'ready' ? openInitialWindow() : navigateMain(applicationUrl))
        .catch((error: unknown) => { reportFatal(error, 'main') })
      return
    }
    // Startup and sign-out select the visible window before activation may reveal the workspace.
    if (window === mainWindow && !enteredWorkspace && !remoteOnly) return
    if (window.isMinimized()) window.restore()
    window.show()
    window.focus()
    // With no local workspace behind it, a window without a remote Host shows the form.
    if (remoteOnly && remoteConnection === undefined) void openRemoteDialog()
  }

  if (app.isPackaged || process.env.OCEAN_DESKTOP_DEV_APP === '1') app.setAsDefaultProtocolClient('ocean')
  const openPairingLink = (link: string): void => {
    const parsed = parsePairing(link)
    if (parsed === undefined) {
      void ordinaryMessageBox({ type: 'error', message: locale.messages.remotePairLinkInvalid })
      return
    }
    if (!enteredWorkspace) { queuedPairing = parsed; return }
    focusPrimaryWindow()
    void openRemoteDialog(undefined, parsed)
  }
  openPairingArgument = (argv) => {
    const link = findPairingArgument(argv)
    if (link !== undefined) openPairingLink(link)
  }
  openPairingArgument(process.argv)
  app.on('open-url', (event, url) => {
    event.preventDefault()
    if (url === 'ocean://open' || url === 'ocean://open/' || url === 'dsh://open' || url === 'dsh://open/') focusPrimaryWindow()
    else if (url.startsWith('ocean://pair')) openPairingLink(url)
  })

  app.on('activate', (_event, hasVisibleWindows) => {
    if (!hasVisibleWindows) focusPrimaryWindow()
  })
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })
  if (process.platform !== 'win32') powerMonitor.on('shutdown', () => { sessionEnding = true })
  const finishQuit = (): void => {
    quitting = true
    shuttingDown = true
    updateJournal?.action('quit-requested')
    quitConfirmation.dispose()
    backgroundNotice?.dispose()
    tray?.dispose()
    stopAccount?.()
    if (mainWindow !== undefined && !mainWindow.isDestroyed()) mainWindow.hide()
    updateSchedule.dispose()
    updateDialog.dispose()
    mandatoryUI?.dispose()
    void Promise.all([stopOperationReports(), Promise.resolve(mandatoryPolicy?.dispose()).then(() => policyAuth?.dispose()),
      backend.close().then(async () => { await operationJournal?.drain(500) }, async (error: unknown) => {
        await operationJournal?.drain(500)
        throw error
      }),
      platformView.dispose(),
      closeRemoteConnections(),
      disposeFileDrag(),
    ].map(cleanup => cleanup.catch((error: unknown) => { console.error(error) })))
      .then(() => { app.quit() })
  }
  app.on('before-quit', (event) => {
    if (shellInstallerOwnsQuit) {
      shuttingDown = true
      quitConfirmation.dispose()
      backgroundNotice?.dispose()
      updateJournal?.action('quit-requested')
      tray?.dispose()
      updateDialog.dispose()
      mandatoryUI?.dispose()
      // Installation preparation already awaited Platform storage cleanup.
      void platformView.dispose().catch((error: unknown) => { console.error(error) })
      return
    }
    if (quitting) return
    event.preventDefault()
    if (skipQuitConfirmation || sessionEnding) { finishQuit(); return }
    void quitConfirmation.confirm().then((approved) => {
      if (quitting || shellInstallerOwnsQuit) return
      if (approved) { finishQuit(); return }
      if (!enteredWorkspace && !recovery.active) void enterWorkspace().catch((error: unknown) => { reportFatal(error, 'main') })
    }).catch((error: unknown) => { console.error(error); if (!quitting && !shellInstallerOwnsQuit) finishQuit() })
  })

  mainWindow = createMainWindow()
  if (typeof manifest !== 'object' || manifest === null) throw new Error('desktop policy: invalid application manifest')
  const developmentPolicy = app.isPackaged ? undefined : process.env.OCEAN_DESKTOP_MANDATORY_UPDATE_CONFIG
  const policyInput: unknown = app.isPackaged
    ? ('oceanMandatoryUpdatePolicy' in manifest ? manifest.oceanMandatoryUpdatePolicy : undefined)
    : developmentPolicy === undefined ? undefined : JSON.parse(developmentPolicy) as unknown
  const policyConfig = resolveDesktopPolicyConfig(policyInput, !app.isPackaged)
  if (policyConfig !== undefined) {
    if (policyConfig.authentication === 'feishu-test') {
      policyAuth = new DesktopPolicyTestAuth(policyConfig.origin, policyConfig.allowedAuthOrigins, locale,
        () => mandatoryUI?.confirmationWindow ?? currentDialogWindow(),
        (event) => { console.info(`desktop policy authentication: ${event}`); updateJournal?.action(`policy-login-${event}`) })
    }
    if (!['win32', 'darwin'].includes(process.platform) || !['x64', 'arm64'].includes(process.arch)) throw new Error('desktop policy: unsupported platform')
    let wasBlocking = false
    mandatoryPolicy = new DesktopMandatoryUpdatePolicy(policyConfig, {
      platform: process.platform as 'win32' | 'darwin', arch: process.arch as 'x64' | 'arm64',
      get channel() { return updates.selectedChannel },
      bundledOceanVersion: app.isPackaged ? readDesktopRuntime(resources.ocean).release.version : app.getVersion(),
    }, (state) => {
      if (state.error !== 'authentication-required') policyAuthenticationQueued = false
      if (state.blocking) {
        for (const controller of ordinaryDialogs) controller.abort()
        if (!wasBlocking) updateDialog.cancel()
      }
      mandatoryUI?.sync()
      if (state.blocking && !wasBlocking) void updateSchedule.check(false, true).catch((error: unknown) => { console.error(error) })
      wasBlocking = state.blocking
    }, policyAuth?.request, () => desktopClientMetadata(locale.id))
    const policy = mandatoryPolicy
    mandatoryUI = new DesktopMandatoryUpdateWindow({
      overlays: updateOverlays,
      preload: fileURLToPath(new URL('./preload-mandatory.cjs', import.meta.url)), locale,
      allowedPageOrigins: policyConfig.allowedPageOrigins, parent: () => mainWindow,
      policy: () => policy.state, update: () => updates.state,
      refresh: async () => {
        if (channelState?.error !== undefined) await showConfigurationError()
        if (channelState?.error === undefined) await Promise.all([checkPolicyManually(), updateSchedule.check(true)])
      },
      download: downloadUpdate, install: version => updates.install(version),
    })
    void mandatoryPolicy.check('launch').then((state) => {
      if (app.isPackaged && state.error === 'authentication-required' && !isQuitting()) queuePolicyAuthentication()
    }).catch((error: unknown) => { console.error(error) })
  }
  automaticCheck()
  if (remoteOnly) await openRemoteOnlyStart().catch((error: unknown) => { reportFatal(error, 'main') })
  else await reconcileBackend().catch(() => undefined)
  // Window lifecycle callbacks run while backend startup is pending.
  if (isQuitting()) return
  const window = currentMainWindow()
  if (window !== undefined && development && process.env.OCEAN_DESKTOP_OPEN_DEVTOOLS !== '0') {
    window.webContents.openDevTools({ mode: 'detach' })
  }
  publishUpdate(updateState)
}

const ownsDesktopInstance = claimDesktopSingleInstance(app, (argv) => {
  if (findPairingArgument(argv) === undefined) focusPrimaryWindow()
  else openPairingArgument(argv)
})

if (ownsDesktopInstance) void app.whenReady().then(main).catch(async (error: unknown) => {
  const message = error instanceof Error ? error.message : String(error)
  console.error(error)
  const diagnosticFile = process.env.OCEAN_DESKTOP_DIAGNOSTIC_FILE
  if (diagnosticFile !== undefined) {
    await writeFile(diagnosticFile, `${error instanceof Error ? error.stack ?? message : message}\n`).catch(() => undefined)
  }
  reportFatal(error, 'main')
}).catch(async (error: unknown) => {
  console.error(error)
  shuttingDown = true
  await stopOperationReports()
  app.exit(1)
})
