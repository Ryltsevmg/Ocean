/** Host pending interaction stream and Desktop notification lifecycle. */
import type { createSessionNotifications } from './session-notifications.ts'

type Consumer = ReturnType<typeof createSessionNotifications>
interface Mux {
  start(): void
  open(endpoint: string, payload: { args: Record<string, never> }, signal: AbortSignal): AsyncIterable<unknown>
  close(): Promise<void>
}

type Entry = { id: string; kind: 'approval' | 'question' }
type Frame = Parameters<Consumer['accept']>[0]

function entry(value: unknown): Entry | undefined {
  if (typeof value !== 'object' || value === null || !('id' in value) || !('sessionId' in value) || !('kind' in value)
    || typeof value.id !== 'string' || value.id.length === 0 || typeof value.sessionId !== 'string' || value.sessionId.length === 0
    || (value.kind !== 'approval' && value.kind !== 'question')) return undefined
  return { id: value.id, kind: value.kind }
}

function frame(value: unknown): Frame | undefined {
  if (typeof value !== 'object' || value === null || !('type' in value)) return undefined
  if (value.type === 'baseline' && 'entries' in value && Array.isArray(value.entries)) {
    const items = value.entries.map(entry)
    return items.every(item => item !== undefined) ? { type: 'baseline', items } : undefined
  }
  if (value.type === 'added' && 'entry' in value) {
    const item = entry(value.entry)
    return item === undefined ? undefined : { type: 'added', item }
  }
  if (value.type === 'removed' && 'id' in value && typeof value.id === 'string' && value.id.length > 0) {
    return { type: 'removed', id: value.id }
  }
  return undefined
}

/**
 * Observe one Host generation without retrying or participating in interactions.
 * Host authorization is checked before yield, not again for frames queued in a socket.
 * @param options - Owned transport and notification consumer.
 * @returns A stop operation that waits for the stream, not the physical socket close.
 */
export function startSessionNotificationStream(options: { mux: Mux; consumer: Consumer }): { stop(): Promise<void> } {
  const controller = new AbortController()
  let stopped: Promise<void> | undefined
  let closing = false
  const close = (): void => {
    if (closing) return
    closing = true
    void Promise.resolve().then(() => options.mux.close()).catch((_error: unknown) => {
      console.warn('desktop: notification stream cleanup failed')
    })
  }
  const task = (async () => {
    try {
      options.mux.start()
      let initialized = false
      for await (const value of options.mux.open('pendingInteractions/observe', { args: {} }, controller.signal)) {
        if (controller.signal.aborted) return
        const update = frame(value)
        if (update === undefined || (!initialized && update.type !== 'baseline') || (initialized && update.type === 'baseline')) {
          throw new Error('invalid notification stream')
        }
        initialized = true
        options.consumer.accept(update)
      }
    } catch (_error) {
      if (!controller.signal.aborted) console.warn('desktop: notification stream unavailable')
    } finally {
      options.consumer.reset()
      close()
    }
  })()
  return {
    stop: () => stopped ??= (async () => {
      controller.abort()
      try { await task } finally { options.consumer.dispose() }
    })(),
  }
}
