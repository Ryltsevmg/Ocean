/** Carrier-neutral page navigation and observable state. */
import type { DesktopBrowserProfileRequest, DesktopBrowserProfileResult } from '../../types.ts'
import type { HostObservable } from '@ocean/ocean-client-ui-slots'
import type { BrowserTarget } from './url.ts'

/** A loading failure, optionally carrying the underlying browser's diagnostic. */
export interface BrowserLoadError {
  readonly code: number | undefined
  readonly description: string | undefined
}

/** State consumed by common browser chrome, without DOM or carrier identifiers. */
export interface BrowserFrameState {
  readonly target: BrowserTarget | undefined
  readonly address: 'empty' | 'requested' | 'observed' | 'unknown'
  readonly loading: boolean
  readonly canGoBack: boolean
  readonly canGoForward: boolean
  readonly error: BrowserLoadError | undefined
  /** Undefined when this provider does not expose a sandbox control. */
  readonly sandboxEnabled: boolean | undefined
  /** Undefined when this carrier cannot expose a tab to the Agent. */
  readonly agentEnabled: boolean | undefined
  /** A bind or unbind is in flight; the toggle stays disabled until it settles. */
  readonly agentBusy: boolean
  /** Localized by the tab; carries the failure class rather than prose. */
  readonly agentFailure: 'bind' | 'unavailable' | undefined
  /** The Agent handed the tab back to the person and waits for resume. */
  readonly handoffActive: boolean
  /** The Agent's handoff message; user data, never localized. */
  readonly handoffMessage: string | undefined
}

/** Optional iframe policy control, not an Electron process-sandbox switch. */
export interface BrowserSandboxControl {
  /** @param enabled - whether the provider's embedding sandbox is enforced. */
  setEnabled(enabled: boolean): void
}

/** Desktop-only control over the Session's Agent access to this tab. */
export interface BrowserAgentControl {
  /** @param enabled - whether the Agent may read and act on this tab. */
  setEnabled(enabled: boolean): void
  /** Release a pending handoff so the Agent may act again. */
  resume(): void
}

/** Navigation owns page lifetime; mounting and hiding belong to BrowserPresentation. */
export interface BrowserFrame extends HostObservable<BrowserFrameState> {
  /** @param request - action selected in browser chrome. @returns local profile outcome. */
  runProfile?(request: DesktopBrowserProfileRequest): Promise<DesktopBrowserProfileResult>
  readonly sandbox?: BrowserSandboxControl
  readonly agent?: BrowserAgentControl | undefined
  /** @param target - validated HTTP(S) address; loading failures are published in state. */
  loadUrl(target: BrowserTarget): void
  /** Move backward when the provider reports an available entry. */
  goBack(): void
  /** Move forward when the provider reports an available entry. */
  goForward(): void
  /** Reload the current address without creating a new history entry. */
  reload(): void
  /** @returns after the page, listeners and pending initialization have been released; repeated calls join disposal. */
  dispose(): Promise<void>
}

/**
 * Create idle navigation state without a page target.
 * @returns state before any page has been requested.
 */
export function emptyBrowserFrame(): BrowserFrameState {
  return { target: undefined, address: 'empty', loading: false, canGoBack: false, canGoForward: false,
    error: undefined, sandboxEnabled: undefined, agentEnabled: undefined, agentBusy: false,
    agentFailure: undefined, handoffActive: false, handoffMessage: undefined }
}
