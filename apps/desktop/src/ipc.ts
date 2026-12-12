import type { DesktopFileActions } from '@ocean/ocean-client-ui-file-actions/types'
/** Typed preload operations exposed only by the Electron shell. */

export type { DesktopChannelState, DesktopChannelChangeResult } from '@ocean/ocean-client-ui-settings-general/types'
import type { DesktopChannelBridge, DesktopChannelState } from '@ocean/ocean-client-ui-settings-general/types'
import type { DesktopKeyboardApi, DesktopShortcutsApi } from '@ocean/ocean-client-shortcuts/protocol'
import type { IpcMainInvokeEvent } from 'electron'
import type { DesktopBrowserBridge } from '@ocean/ocean-client-ui-sidebar-browser/types'
import type { DesktopFileDrag } from '@ocean/ocean-util-file-drag'

/** IPC channel names kept private to the desktop application bundle. */
export const DESKTOP_IPC = {
  pendingPromptDraftRead: 'ocean-desktop:pending-prompt-draft-read',
  pendingPromptDraftWrite: 'ocean-desktop:pending-prompt-draft-write',
  pendingPromptList: 'ocean-desktop:pending-prompt-list',
  pendingPromptPut: 'ocean-desktop:pending-prompt-put',
  pendingPromptRemove: 'ocean-desktop:pending-prompt-remove',
  fileSave: 'ocean-desktop:file-save',
  clipboardImageRead: 'ocean-desktop:clipboard-image-read',
  shortcutsInput: 'ocean-desktop:shortcuts-input',
  shortcutsCloseWindow: 'ocean-desktop:shortcuts-close-window',
  shortcutsGet: 'ocean-desktop:shortcuts-get',
  shortcutsEdit: 'ocean-desktop:shortcuts-edit',
  shortcutsChanged: 'ocean-desktop:shortcuts-changed',
  shortcutsRecording: 'ocean-desktop:shortcuts-recording',
  boot: 'ocean-desktop:boot',
  remoteForm: 'ocean-desktop:remote-form',
  remoteConnect: 'ocean-desktop:remote-connect',
  remoteForget: 'ocean-desktop:remote-forget',
  remoteProbe: 'ocean-desktop:remote-probe',
  remoteSshStart: 'ocean-desktop:remote-ssh-start',
  remoteSshProgress: 'ocean-desktop:remote-ssh-progress',
  remoteRelay: 'ocean-desktop:remote-relay',
  remotePhone: 'ocean-desktop:remote-phone',
  remoteQr: 'ocean-desktop:remote-qr',
  remotePairLink: 'ocean-desktop:remote-pair-link',
  remotePair: 'ocean-desktop:remote-pair',
  remoteDiscover: 'ocean-desktop:remote-discover',
  remotePairPassword: 'ocean-desktop:remote-pair-password',
  remoteClose: 'ocean-desktop:remote-close',
  hostSelection: 'ocean-desktop:host-selection',
  hostSelectionChanged: 'ocean-desktop:host-selection-changed',
  openDevices: 'ocean-desktop:open-devices',
  selectHost: 'ocean-desktop:select-host',
  publishHostSessions: 'ocean-desktop:publish-host-sessions',
  startHostSession: 'ocean-desktop:start-host-session',
  startOwnedSession: 'ocean-desktop:start-owned-session',
  openHostSession: 'ocean-desktop:open-host-session',
  openOwnedSession: 'ocean-desktop:open-owned-session',
  enterWorkspace: 'ocean-desktop:enter-workspace',
  onboardingActive: 'ocean-desktop:onboarding-active',
  onboardingApiKey: 'ocean-desktop:onboarding-api-key',
  bootFailed: 'ocean-desktop:boot-failed',
  connectionLost: 'ocean-desktop:connection-lost',
  routeChanged: 'ocean-desktop:route-changed',
  forwardedPorts: 'ocean-desktop:forwarded-ports',
  browserProfile: 'ocean-desktop:browser-profile',
  browserAcquire: 'ocean-desktop:browser-acquire',
  browserRelease: 'ocean-desktop:browser-release',
  browserAgentBind: 'ocean-desktop:browser-agent-bind',
  browserAgentUnbind: 'ocean-desktop:browser-agent-unbind',
  browserAgentResume: 'ocean-desktop:browser-agent-resume',
  browserAgentHandoff: 'ocean-desktop:browser-agent-handoff',
  browserOpenRequested: 'ocean-desktop:browser-open-requested',
  directoryPick: 'ocean-desktop:directory-pick',
  fileDragPrepare: 'ocean-desktop:file-drag-prepare',
  fileDragCancel: 'ocean-desktop:file-drag-cancel',
  fileDragStart: 'ocean-desktop:file-drag-start',
  fileDragRelease: 'ocean-desktop:file-drag-release',
  deviceInfo: 'ocean-desktop:device-info',
  localeBootstrap: 'ocean-desktop:locale-bootstrap',
  localeChanged: 'ocean-desktop:locale-changed',
  updatesChannelGet: 'ocean-desktop:updates-channel-get',
  updatesChannelSet: 'ocean-desktop:updates-channel-set',
  updatesChannelChanged: 'ocean-desktop:updates-channel-changed',
  updatesStatus: 'ocean-desktop:updates-status',
  updatesOpen: 'ocean-desktop:updates-open',
  updatesPresentation: 'ocean-desktop:updates-presentation',
  nativeThemeSet: 'ocean-desktop:native-theme-set',
  windowFullscreen: 'ocean-desktop:window-fullscreen',
  windowsAppearance: 'ocean-desktop:windows-appearance',
  windowsMenu: 'ocean-desktop:windows-menu',
} as const

/** Desktop release update state rendered by desktop-owned UI. */
export type DesktopUpdatePreparationFailureKind = 'stop-failed' | 'tasks-changed' | 'tasks-unavailable' | 'fullscreen-timeout'

export interface DesktopUpdateState {
  readonly phase: 'idle' | 'checking' | 'available' | 'downloading' | 'verifying' | 'installing' | 'ready' | 'error'
  readonly version?: string
  readonly message?: string
  /** Main-owned diagnostics without subprocess output or credentials; hidden until expanded. */
  readonly technicalDetails?: string
  readonly percent?: number
  readonly failedOperation?: 'check' | 'download' | 'install' | 'configuration'
  /** Main-owned preparation cause; UI wording is selected by the active locale. */
  readonly preparationFailure?: DesktopUpdatePreparationFailureKind
  /** Current filesystem failure, independent of previous cache cleanup attempts. */
  readonly downloadFailure?: 'space' | 'permission' | 'busy'
}

/** Classified failure copy selected by the Web locale without exposing raw updater diagnostics. */
export type DesktopUpdateFailureKind =
  | 'configuration'
  | 'check'
  | 'check-network'
  | 'download'
  | 'download-network'
  | 'download-space'
  | 'download-permission'
  | 'download-busy'
  | 'install'
  | 'install-network'
  | 'stop-failed'
  | 'tasks-changed'
  | 'tasks-unavailable'
  | 'fullscreen-timeout'

/** Semantic status content; actions open main-process confirmation dialogs only. */
export interface DesktopUpdatePresentation {
  readonly phase: DesktopUpdateState['phase']
  readonly version?: string
  readonly percent?: number
  readonly failure?: DesktopUpdateFailureKind
  readonly configurationError?: DesktopChannelState['error']
}

/** Product documents cannot supply update versions, package URLs, or installation authorization. */
export interface OceanDesktopProductApi {
  readonly pendingPrompts: {
    readDraft(sessionId: string): Promise<{ value: string; revision: string | null } | null>
    writeDraft(sessionId: string, draft: string | null, guard: { revision: string; expected?: string | null }): Promise<void>
    list(sessionId: string): Promise<readonly unknown[]>
    put(sessionId: string, prompt: unknown): Promise<void>
    remove(sessionId: string, requestId: string): Promise<void>
  }
  readonly fileActions: DesktopFileActions
  readonly protocolVersion: 1
  /** Available in the local application window, which supports native browser guests. */
  readonly browser?: DesktopBrowserBridge
  readonly fileDrag: DesktopFileDrag
  readonly keyboard: DesktopKeyboardApi
  readonly shortcuts: DesktopShortcutsApi
  /**
   * Local machine description for the feedback questionnaire.
   * @returns `name=value` fields separated by `; `, with no hostname, user name, or serial number.
   */
  deviceInfo(): Promise<string>
  readonly updates: {
    readonly channels: DesktopChannelBridge
    status(): Promise<DesktopUpdatePresentation>
    open(): Promise<void>
    subscribe(listener: (state: DesktopUpdatePresentation) => void): () => void
  }
}

/** Scheme of Desktop-owned application documents. */
export const SCHEME = 'dsh-app'

/**
 * Reject IPC outside the allowed Desktop document origins.
 * @param event - IPC caller whose frame URL supplies the origin.
 * @param hostnames - Desktop document hosts allowed for this operation.
 */
export function assertDesktopSender(event: IpcMainInvokeEvent, hostnames: readonly string[]): void {
  const senderFrame = event.senderFrame
  if (senderFrame === null) throw new Error('ocean desktop: rejected IPC without a sender frame')
  const url = new URL(senderFrame.url)
  if (url.protocol !== `${SCHEME}:` || !hostnames.includes(url.hostname)) {
    throw new Error('ocean desktop: rejected IPC from an unowned renderer')
  }
}
