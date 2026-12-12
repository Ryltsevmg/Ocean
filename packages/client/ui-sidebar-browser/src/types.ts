/** Type-only Electron bridge declarations shared by the desktop shell and browser provider. */
import type { Branded } from '@ocean/ocean-brand'

/** Main-issued identity of one guest reservation. */
export type DesktopBrowserLeaseId = Branded<'DesktopBrowserLeaseId'>

/** A live tab lease and its persistent Chromium storage partition. */
export interface DesktopBrowserReservation {
  readonly lease: DesktopBrowserLeaseId
  readonly partition: string
}

/** Main-approved request to open an HTTP(S) page from an existing guest. */
export interface DesktopBrowserOpenRequest {
  readonly lease: DesktopBrowserLeaseId
  readonly url: string
}

/** User-initiated actions on the current browser profile. Passwords never cross this bridge. */
export type DesktopBrowserProfileRequest =
  | { readonly action: 'manage'; readonly operation: 'sites' | 'vault' | 'import' | 'clear-log' | 'allow' | 'block' }
  | { readonly action: 'forget-site'; readonly domain: string }
  | { readonly action: 'forget-account'; readonly origin: string; readonly username: string }
  | { readonly action: 'detect-login'; readonly origin: string }
  | { readonly action: 'clear-site-data' }
  | { readonly action: 'list-logins' | 'save-login'; readonly origin: string }
  | { readonly action: 'fill-login' | 'remove-login'; readonly origin: string; readonly username: string }

/** Profile metadata excludes passwords and cookie values. */
export type DesktopBrowserProfileResult =
  | {
    readonly status: 'ok'
    readonly accounts?: readonly string[]
    readonly formVisible?: boolean
    readonly sites?: readonly string[]
    readonly blocked?: boolean
    readonly imported?: number
    readonly logins?: readonly { origin: string; username: string }[]
    readonly activity?: readonly { origin: string; time: number; action: 'save-login' | 'fill-login' | 'remove-login' }[]
  }
  | { readonly status: 'unavailable' | 'changed' | 'form' | 'failed' }

/** Origin-scoped operations; no Electron objects or arbitrary IPC cross this interface. */
export interface DesktopBrowserBridge {
  /** @param lease - owned reservation. @param request - action selected by the person. @returns outcome for browser chrome. */
  runProfile(lease: DesktopBrowserLeaseId, request: DesktopBrowserProfileRequest): Promise<DesktopBrowserProfileResult>
  /** @param workspace - resolved storage account. @returns one approved guest reservation. */
  acquire(workspace: string): Promise<DesktopBrowserReservation>
  /** @param lease - the caller's reservation. @returns after its guest has been destroyed. */
  release(lease: DesktopBrowserLeaseId): Promise<void>
  /** @param lease - originating guest. @param listener - approved URL consumer. @returns unsubscribe callback. */
  onOpenRequested(lease: DesktopBrowserLeaseId, listener: (url: string) => void): () => void
  /** @param listener - one Agent handoff for a lease. @returns unsubscribe callback. */
  onHandoff(listener: (lease: string, message: string) => void): () => void
  /**
   * Let the Session's Agent read and act on one mounted guest.
   * @param lease - the caller's reservation.
   * @param sessionId - exact Session that owns the requesting Agent.
   * @returns after the main process records the binding.
   */
  bindAgent(lease: DesktopBrowserLeaseId, sessionId: string): Promise<void>
  /**
   * Release a handoff so the Agent may act on the tab again.
   * @param lease - the caller's reservation.
   */
  resumeAgent(lease: DesktopBrowserLeaseId): Promise<void>
  /**
   * Revoke Agent access to one guest. Idempotent.
   * @param lease - the caller's reservation.
   * @returns after pending Agent actions settle and the handoff is cancelled.
   */
  unbindAgent(lease: DesktopBrowserLeaseId): Promise<void>
}
