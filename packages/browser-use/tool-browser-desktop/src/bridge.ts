/**
 * Host-side bridge to the Electron main process: the private IPC transport and
 * the bounded request/response queue. Internal to this package; same-package
 * tests import this module directly.
 * @module
 */
import { randomUUID } from 'node:crypto'
import { HarnessError } from '@ocean/ocean-error'
import type {
  BrowserAgentCommand,
  BrowserAgentImage,
  BrowserAgentMethod,
  BrowserAgentResult,
} from '@ocean/ocean-client-ui-sidebar-browser/agent-protocol'

/** Host-side transport to the Electron main process; injectable for tests. */
export interface DesktopBrowserTransport {
  send(command: BrowserAgentCommand): Promise<void>
  watchSharing?(enabled: boolean): Promise<void>
  subscribe(listener: (message: unknown) => void): () => void
}

/** Validate one main-process result without trusting its fields. */
function isResult(value: unknown): value is BrowserAgentResult {
  if (typeof value !== 'object' || value === null || !('type' in value) || value.type !== 'browser-agent-result') return false
  const result = value as Record<string, unknown>
  if (!Number.isSafeInteger(result.requestId) || (result.requestId as number) < 0) return false
  if (result.ok === true) {
    if (typeof result.text !== 'string') return false
    if (result.image === undefined) return true
    const image = result.image as Record<string, unknown>
    return typeof image.data === 'string' && image.mediaType === 'image/png'
      && Number.isSafeInteger(image.width) && Number.isSafeInteger(image.height)
  }
  if (result.ok !== false) return false
  const error = result.error
  return typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string'
    && 'message' in error && typeof error.message === 'string'
}

/** One request/response bridge with a bounded wait per command. */
export class BrowserAgentRequester {
  private readonly pending = new Map<number, {
    readonly resolve: (observation: { text: string; image?: BrowserAgentImage }) => void
    readonly reject: (error: Error) => void
    readonly timer: ReturnType<typeof setTimeout>
    readonly abort: () => void
    readonly signal: AbortSignal
  }>()
  private shared = new Set<string>()
  private next = 1
  private readonly stop: () => void

  /** @param transport - private Host-to-main channel. */
  constructor(private readonly transport: DesktopBrowserTransport) {
    this.stop = transport.subscribe((message) => {
      if (typeof message === 'object' && message !== null && 'type' in message && message.type === 'browser-agent-sharing') {
        if ('sessions' in message && Array.isArray(message.sessions) && message.sessions.every((id: unknown) => typeof id === 'string')) {
          this.shared = new Set<string>(message.sessions)
        }
        return
      }
      if (!isResult(message)) return
      const entry = this.pending.get(message.requestId)
      if (entry === undefined) return
      this.settle(message.requestId, entry)
      if (message.ok) entry.resolve({ text: message.text, ...message.image === undefined ? {} : { image: message.image } })
      else entry.reject(new HarnessError(message.error.message, message.error.code))
    })
  }

  /** Read the last sharing state the Desktop shell published for one Session.
   * @param session - Session preparing a step.
   * @returns whether Electron has published a shared tab for this Session.
   */
  hasSharedTab(session: string): boolean { return this.shared.has(session) }

  /**
   * Send one command and await its answer.
   * @param session - exact Session identity.
   * @param method - operation name.
   * @param args - validated JSON arguments.
   * @param signal - caller cancellation.
   * @param timeoutMs - how long the main process may take; handoff outlives the actions.
   * @returns model-facing text.
   */
  async request(session: string, method: BrowserAgentMethod,
    args: Readonly<Record<string, string | number>>, signal: AbortSignal,
    timeoutMs = 30_000): Promise<{ text: string; image?: BrowserAgentImage }> {
    if (signal.aborted) throw new HarnessError('The browser action was canceled.', 'ABORTED')
    const requestId = this.next++
    const timer = setTimeout(() => {
      const entry = this.pending.get(requestId)
      /* v8 ignore next 2 -- every settlement path clears this timer; the guard only covers a raced fire. */
      if (entry === undefined) return
      this.pending.delete(requestId)
      entry.signal.removeEventListener('abort', entry.abort)
      entry.reject(new HarnessError('The shared tab did not answer in time.', 'BROWSER_TIMEOUT'))
    }, timeoutMs)
    timer.unref()
    return new Promise<{ text: string; image?: BrowserAgentImage }>((resolve, reject) => {
      const abort = (): void => {
        this.pending.delete(requestId)
        clearTimeout(timer)
        reject(new HarnessError('The browser action was canceled.', 'ABORTED'))
      }
      this.pending.set(requestId, { resolve, reject, timer, abort, signal })
      signal.addEventListener('abort', abort, { once: true })
      void this.transport.send({
        type: 'browser-agent-command', requestId, sessionId: session, method, args,
      }).catch((error: unknown) => {
        const entry = this.pending.get(requestId)
        if (entry !== undefined) this.settle(requestId, entry)
        reject(error instanceof Error ? error : new Error(String(error)))
      })
    })
  }

  /** Release the subscription and fail every outstanding request. */
  dispose(): void {
    this.stop()
    for (const [requestId, entry] of this.pending) {
      this.settle(requestId, entry)
      entry.reject(new HarnessError('The desktop browser bridge closed.', 'BROWSER_BRIDGE_CLOSED'))
    }
  }

  private settle(requestId: number, entry: {
    readonly timer: ReturnType<typeof setTimeout>
    readonly abort: () => void
    readonly signal: AbortSignal
  }): void {
    this.pending.delete(requestId)
    clearTimeout(entry.timer)
    entry.signal.removeEventListener('abort', entry.abort)
  }
}

/** The part of Node's child-process IPC channel the desktop bridge uses.
 * The default is the `process` object of the Desktop Host; tests pass a fake channel instead of
 * mutating that process, which also carries the test runner's own IPC in a forked worker.
 */
export interface DesktopIpcChannel {
  readonly connected: boolean
  send?(message: unknown, callback: (error: Error | null) => void): void
  on(event: 'message', listener: (message: unknown) => void): unknown
  off(event: 'message', listener: (message: unknown) => void): unknown
}

/** Private IPC transport used by the real Desktop Host process.
 * @param channel - IPC channel; defaults to the current process.
 * @returns transport over Node's child-process IPC channel.
 */
export function processTransport(channel: DesktopIpcChannel = process): DesktopBrowserTransport {
  const watcher = randomUUID()
  const send = (message: BrowserAgentCommand | { type: 'browser-agent-watch-sharing'; watcher: string; enabled: boolean }): Promise<void> =>
    new Promise<void>((resolve, reject) => {
      if (!channel.connected || channel.send === undefined) {
        reject(new Error('The desktop browser bridge is unavailable outside the desktop application.'))
        return
      }
      channel.send(message, (error) => { if (error === null) resolve(); else reject(error) })
    })
  return { send, watchSharing: enabled => send({ type: 'browser-agent-watch-sharing', watcher, enabled }),
    subscribe: (listener) => {
      channel.on('message', listener)
      return () => { channel.off('message', listener) }
    },
  }
}
