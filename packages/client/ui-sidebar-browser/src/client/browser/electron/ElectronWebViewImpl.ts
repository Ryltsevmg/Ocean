/** Electron navigation and guest lifetime, independent from DOM placement. */
import { createSnapshotStore, type SnapshotStore } from '@ocean/ocean-client-store'
import type { DesktopBrowserBridge, DesktopBrowserLeaseId, DesktopBrowserProfileRequest, DesktopBrowserProfileResult } from '../../../types.ts'
import type { ElectronWebviewPresentation, WebviewElement } from './ElectronWebviewPresentation.ts'
import { emptyBrowserFrame, type BrowserAgentControl, type BrowserFrame, type BrowserFrameState, type BrowserLoadError } from '../BrowserFrame.ts'
import type { BrowserPageOptions } from '../BrowserPage.ts'
import { browserAddressCheckpoint, currentBrowserTarget } from '../BrowserPersistence.ts'
import { parseBrowserAddress, type BrowserTarget } from '../url.ts'

interface NavigationEvent extends Event { readonly isMainFrame: boolean }
type Observation = 'status' | 'document' | 'visit'
interface LoadFailureEvent extends NavigationEvent {
  readonly errorCode: number
  readonly errorDescription: string
}

/** Owns native history and translates Electron observations into common frame state. */
export class ElectronWebViewImpl implements BrowserFrame {
  readonly agent: BrowserAgentControl | undefined
  private readonly store: SnapshotStore<BrowserFrameState>
  private agentDesired = false
  private agentEnabled = false
  private handoffOff: (() => void) | undefined
  private readonly lifetime = new AbortController()
  private guestLifetime: AbortController | undefined
  private element: WebviewElement | undefined
  private lease: DesktopBrowserLeaseId | undefined
  private workspaceKey: string | undefined
  private initializing: Promise<void> | undefined
  private ready = false
  private pending: BrowserTarget | undefined
  private revision = 0
  private firstDocument = true
  private checkpoint: BrowserTarget | undefined
  private disposal: Promise<void> | undefined
  private attachment: AbortController | undefined
  private readonly releases = new Set<Promise<void>>()

  /**
   * @param options - saved address, persistence and source-tab opening callback.
   * @param bridge - main-process guest operations.
   * @param workspace - resolves the Session's current storage account.
   * @param presentation - tag and Sidebar placement adapter.
   */
  constructor(private readonly options: BrowserPageOptions, private readonly bridge: DesktopBrowserBridge,
    private readonly workspace: (signal: AbortSignal) => Promise<string>,
    private readonly presentation: ElectronWebviewPresentation) {
    this.checkpoint = currentBrowserTarget(options.initial)
    this.agent = options.sessionId === undefined ? undefined : {
      setEnabled: (enabled) => { void this.setAgentEnabled(enabled) },
      resume: () => { void this.resumeHandoff() },
    }
    this.store = createSnapshotStore({ ...emptyBrowserFrame(),
      agentEnabled: this.agent === undefined ? undefined : false,
      agentBusy: false, agentFailure: this.agent === undefined ? 'unavailable' : undefined })
  }

  /** @returns immutable carrier-neutral navigation state. */
  getSnapshot = (): BrowserFrameState => this.store.getSnapshot()
  /** @param listener - state invalidation. @returns unsubscribe callback. */
  subscribe = (listener: () => void): (() => void) => this.store.subscribe(listener)

  /** A physical mount may recreate a lost guest; ordinary Sidebar hiding never calls this. */
  attach(): void {
    if (this.lifetime.signal.aborted) return
    this.attachment = new AbortController()
    this.pending ??= this.store.getSnapshot().target
    if (this.pending !== undefined) {
      this.store.set({ ...this.store.getSnapshot(), address: 'requested', loading: true,
        canGoBack: false, canGoForward: false, error: undefined })
      this.initialize()
    }
  }

  /** Invalidate pending attachment before the containing DOM is removed. */
  detach(): void {
    this.attachment?.abort()
    this.attachment = undefined
    this.pending = this.store.getSnapshot().target
    void this.dropGuest()
  }

  /** @param target - validated address, loaded without replacing the guest. */
  loadUrl(target: BrowserTarget): void {
    if (this.lifetime.signal.aborted) return
    const current = this.store.getSnapshot()
    if (this.ready && current.address === 'observed' && current.target?.url === target.url) {
      this.reload()
      return
    }
    this.revision++
    this.pending = target
    this.store.set({ ...current, target, address: 'requested', loading: true, error: undefined })
    this.persist(target)
    if (this.ready) this.loadPending()
    else this.initialize()
  }

  /** @param request - action from the browser menu. @returns the result, or `changed` if site data belongs to an earlier Workspace. */
  async runProfile(request: DesktopBrowserProfileRequest): Promise<DesktopBrowserProfileResult> {
    if (!this.alive()) return { status: 'changed' }
    const lease = this.lease
    try {
      if (request.action !== 'clear-site-data') {
        return lease === undefined ? { status: 'changed' } : await this.bridge.runProfile(lease, request)
      }
      const workspace = await this.workspace(this.lifetime.signal)
      if (!this.alive() || this.lease !== lease) return { status: 'changed' }
      if (lease !== undefined) {
        return workspace !== this.workspaceKey ? { status: 'changed' } : await this.bridge.runProfile(lease, request)
      }
      const reserved = await this.bridge.acquire(workspace)
      try {
        const currentWorkspace = await this.workspace(this.lifetime.signal)
        return this.alive() && currentWorkspace === workspace
          ? await this.bridge.runProfile(reserved.lease, request) : { status: 'changed' }
      } finally { await this.bridge.release(reserved.lease) }
    } catch { return { status: this.alive() ? 'failed' : 'changed' } }
  }

  /** Move backward through Chromium history. */
  goBack(): void {
    if (this.store.getSnapshot().canGoBack) this.navigate('goBack')
  }

  /** Move forward through Chromium history. */
  goForward(): void {
    if (this.store.getSnapshot().canGoForward) this.navigate('goForward')
  }

  /** Reload the actual current page, or retry failed guest creation. */
  reload(): void {
    const current = this.store.getSnapshot()
    if (this.lifetime.signal.aborted || current.target === undefined) return
    if (!this.ready || current.error !== undefined) {
      this.revision++
      this.pending = current.target
      this.store.set({ ...current, loading: true, error: undefined })
      if (this.ready) this.loadPending()
      else this.initialize()
    } else this.navigate('reload')
  }

  /** @returns after pending initialization and the owned guest have been released. */
  dispose(): Promise<void> {
    if (this.disposal !== undefined) return this.disposal
    this.lifetime.abort()
    this.pending = undefined
    this.disposal = Promise.all([this.dropGuest(), this.initializing])
      .then(() => Promise.all(this.releases)).then(() => {})
    this.presentation.dispose()
    return this.disposal
  }

  private navigate(command: 'goBack' | 'goForward' | 'reload'): void {
    if (this.lifetime.signal.aborted || !this.ready || this.element === undefined) return
    this.revision++
    this.pending = undefined
    this.store.set({ ...this.store.getSnapshot(), loading: true, error: undefined })
    try { this.element[command]() }
    catch (error) { this.commandFailed(error) }
  }

  /**
   * Apply one Agent-access request; a request before the guest exists waits for
   * the reservation and then binds.
   * @param enabled - whether the Agent may read and act on this tab.
   */
  private async setAgentEnabled(enabled: boolean): Promise<void> {
    if (this.lifetime.signal.aborted) return
    if (this.agent === undefined) {
      this.publishAgent({ agentEnabled: false, agentBusy: false, agentFailure: 'unavailable' })
      return
    }
    this.agentDesired = enabled
    if (!enabled) {
      const lease = this.lease
      this.publishAgent({ agentBusy: lease !== undefined, agentFailure: undefined, handoffActive: false, handoffMessage: undefined })
      if (lease !== undefined) {
        try { await this.bridge.unbindAgent(lease) }
        catch {
          if (this.lease === lease && this.alive()) {
            this.agentDesired = this.agentEnabled
            this.publishAgent({ agentBusy: false, agentFailure: 'bind' })
          }
          return
        }
      }
      if (this.lease === lease && this.alive()) {
        this.agentEnabled = false
        this.publishAgent({ agentEnabled: false, agentBusy: false, agentFailure: undefined })
      }
      return
    }
    if (this.agentEnabled) return
    if (this.lease === undefined) {
      // No guest to bind yet: remember the wish and let createGuest bind when it mounts.
      // Latching `agentBusy` here would disable the toggle for good if the guest never mounts.
      this.publishAgent({ agentEnabled: false, agentBusy: false, agentFailure: undefined })
      return
    }
    await this.bindAgent()
  }

  /** Bind the mounted guest to the owning Session; failure disables the toggle. */
  private async bindAgent(): Promise<void> {
    const lease = this.lease
    const sessionId = this.options.sessionId
    if (lease === undefined || sessionId === undefined) {
      if (!this.lifetime.signal.aborted) this.publishAgent({ agentEnabled: false, agentBusy: false, agentFailure: 'unavailable' })
      return
    }
    this.publishAgent({ agentBusy: true, agentFailure: undefined })
    try {
      await this.bridge.bindAgent(lease, sessionId)
      if (this.lifetime.signal.aborted) return
      this.agentEnabled = true
      this.publishAgent({ agentEnabled: true, agentBusy: false, agentFailure: undefined })
    } catch {
      if (this.lifetime.signal.aborted) return
      this.agentEnabled = false
      this.agentDesired = false
      this.publishAgent({ agentEnabled: false, agentBusy: false, agentFailure: 'bind' })
    }
  }

  /** @returns whether this frame lifetime is still active; a call TS cannot narrow away. */
  private alive(): boolean {
    return !this.lifetime.signal.aborted
  }

  /** Clear the pending handoff and let the Agent act on this tab again. */
  private async resumeHandoff(): Promise<void> {
    const lease = this.lease
    if (lease === undefined || !this.store.getSnapshot().handoffActive) return
    this.publishAgent({ handoffActive: false, handoffMessage: undefined })
    try { await this.bridge.resumeAgent(lease) }
    catch { if (this.alive() && this.lease === lease && this.agentDesired) this.publishAgent({ handoffActive: true }) }
  }

  /** Publish one partial Agent state without disturbing navigation state. */
  private publishAgent(patch: Partial<Pick<BrowserFrameState, 'agentEnabled' | 'agentBusy' | 'agentFailure' | 'handoffActive' | 'handoffMessage'>>): void {
    if (this.lifetime.signal.aborted) return
    this.store.set({ ...this.store.getSnapshot(), ...patch })
  }

  private initialize(): void {
    const attachment = this.attachment
    if (attachment === undefined || this.initializing !== undefined || this.element !== undefined || this.lifetime.signal.aborted) return
    const signal = AbortSignal.any([this.lifetime.signal, attachment.signal])
    this.initializing = this.createGuest(signal).catch(async (error: unknown) => {
      await this.dropGuest()
      if (!signal.aborted) this.commandFailed(error)
    }).finally(() => {
      this.initializing = undefined
      if (this.attachment !== attachment && this.pending !== undefined) this.initialize()
    })
  }

  private async createGuest(attachmentSignal: AbortSignal): Promise<void> {
    const workspace = await this.workspace(attachmentSignal)
    if (attachmentSignal.aborted) return
    const reservation = await this.bridge.acquire(workspace)
    // oxlint-disable-next-line typescript/no-unnecessary-condition -- The signal can abort while acquire is pending.
    if (attachmentSignal.aborted) { await this.release(reservation.lease); return }
    this.lease = reservation.lease
    this.workspaceKey = workspace
    if (this.handoffOff === undefined) {
      this.handoffOff = this.bridge.onHandoff((lease, message) => {
        if (this.lifetime.signal.aborted || lease !== this.lease || !this.agentDesired) return
        this.publishAgent({ handoffActive: true, handoffMessage: message })
      })
    }
    if (this.agentDesired) void this.bindAgent()
    this.guestLifetime = new AbortController()
    const signal = AbortSignal.any([attachmentSignal, this.guestLifetime.signal])
    const element = this.presentation.createElement(reservation)
    this.element = element
    const unsubscribeOpen = this.bridge.onOpenRequested(reservation.lease, (url) => {
      if (this.element === element && !signal.aborted) this.options.openRequested(url)
    })
    signal.addEventListener('abort', unsubscribeOpen, { once: true })
    element.addEventListener('dom-ready', () => {
      this.ready = true
      this.observe(this.store.getSnapshot().address === 'requested' ? 'status' : 'document')
      this.loadPending()
    }, { signal })
    element.addEventListener('did-navigate', () => { this.observe('visit') }, { signal })
    element.addEventListener('did-navigate-in-page', (event) => {
      if ((event as NavigationEvent).isMainFrame) this.observe('visit')
    }, { signal })
    element.addEventListener('did-start-navigation', (event) => {
      if ((event as NavigationEvent).isMainFrame) {
        this.store.set({ ...this.store.getSnapshot(), loading: true, error: undefined })
      }
    }, { signal })
    for (const name of ['did-start-loading', 'did-stop-loading', 'page-title-updated']) {
      element.addEventListener(name, () => {
        this.observe(name === 'page-title-updated' && this.store.getSnapshot().address === 'observed' ? 'document' : 'status')
      }, { signal })
    }
    element.addEventListener('did-fail-load', (event) => {
      const failure = event as LoadFailureEvent
      if (failure.isMainFrame && failure.errorCode !== -3) {
        this.failed({ code: failure.errorCode, description: failure.errorDescription })
      }
    }, { signal })
    for (const name of ['render-process-gone', 'destroyed']) {
      element.addEventListener(name, () => { void this.dropGuest(); this.failed() }, { signal })
    }
    this.presentation.present(element)
  }

  private loadPending(): void {
    const target = this.pending
    const element = this.element
    if (!this.ready || target === undefined || element === undefined) return
    const revision = this.revision
    this.pending = undefined
    void element.loadURL(target.url).catch((error: unknown) => {
      if (this.element !== element || this.lifetime.signal.aborted || this.revision !== revision) return
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ERR_ABORTED') return
      if (this.store.getSnapshot().error === undefined) this.commandFailed(error)
    })
  }

  private observe(observation: Observation): void {
    if (!this.ready || this.element === undefined || this.lifetime.signal.aborted) return
    try { this.observeReady(this.element, observation) }
    catch (error) { this.commandFailed(error) }
  }

  private observeReady(element: WebviewElement, observation: Observation): void {
    const current = this.store.getSnapshot()
    const parsed = observation === 'status' ? undefined : parseBrowserAddress(element.getURL())
    if (parsed?.ok && this.firstDocument) {
      // The lease-bearing bootstrap document is not a user history entry.
      element.clearHistory()
      this.firstDocument = false
    }
    let target = current.target
    let address = current.address
    if (parsed?.ok) {
      target = { ...parsed.target, title: element.getTitle() || parsed.target.title }
      address = 'observed'
      this.presentation.show(target.title)
      if (observation === 'visit') this.options.visited(target.url)
    }
    const loading = current.error === undefined && element.isLoading()
    const canGoBack = element.canGoBack()
    const canGoForward = element.canGoForward()
    if (target?.url !== current.target?.url || target?.title !== current.target?.title || address !== current.address
      || loading !== current.loading || canGoBack !== current.canGoBack || canGoForward !== current.canGoForward) {
      this.store.set({ ...current, target, address, loading, canGoBack, canGoForward })
    }
    if (parsed?.ok && target !== undefined) this.persist(target)
  }

  private persist(target: BrowserTarget): void {
    if (target.url === this.checkpoint?.url && target.title === this.checkpoint.title) return
    this.checkpoint = target
    this.options.persist(browserAddressCheckpoint(target, this.revision))
  }

  private failed(error: BrowserLoadError = { code: undefined, description: undefined }): void {
    if (this.lifetime.signal.aborted) return
    const current = this.store.getSnapshot()
    this.store.set({ ...current, loading: false, error,
      canGoBack: this.ready && current.canGoBack, canGoForward: this.ready && current.canGoForward })
  }

  private commandFailed(error: unknown): void {
    console.error('Desktop browser operation failed', error)
    this.failed()
  }

  private dropGuest(): Promise<void> {
    this.agentEnabled = false
    this.agentDesired = false
    this.handoffOff?.()
    this.handoffOff = undefined
    this.publishAgent({ agentEnabled: this.agent === undefined ? undefined : false, agentBusy: false, agentFailure: undefined,
      handoffActive: false, handoffMessage: undefined })
    this.guestLifetime?.abort()
    this.guestLifetime = undefined
    this.presentation.clear()
    this.element = undefined
    this.ready = false
    this.firstDocument = true
    const lease = this.lease
    this.lease = undefined
    this.workspaceKey = undefined
    return lease === undefined ? Promise.resolve() : this.release(lease)
  }

  private release(lease: DesktopBrowserLeaseId): Promise<void> {
    const released = this.bridge.release(lease)
      .catch((error: unknown) => { console.error('Desktop browser guest release failed', error) })
      .finally(() => { this.releases.delete(released) })
    this.releases.add(released)
    return released
  }
}
