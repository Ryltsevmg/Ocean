/** Desktop-local pending request notifications; no source is connected by this module. */
import type { DesktopLocale } from './locale.ts'

type NoticeKind = 'approval' | 'question' | 'plan-review'
type Item = { readonly id: string; readonly kind: NoticeKind }
type Frame =
  | { readonly type: 'baseline'; readonly items: readonly Item[] }
  | { readonly type: 'added'; readonly item: Item }
  | { readonly type: 'removed'; readonly id: string }

interface Notice {
  /** Remove listeners and release the native notification. */
  close(): void
}

interface Pending {
  id: string | undefined
  readonly click: { active: boolean }
  timer: ReturnType<typeof setTimeout> | undefined
  notice: Notice | undefined
}

const NOTICE_TTL_MS = 10 * 60 * 1_000

/**
 * Create a disconnected consumer for one Host's pending request stream.
 * @param options - Localized copy and native-window operations supplied by the owner.
 * @returns Frame consumer and lifecycle controls; reset requires a new silent baseline.
 */
export function createSessionNotifications(options: {
  locale: DesktopLocale
  isFocused: () => boolean
  show: (options: { title: string; body: string }, clicked: () => void, closed: () => void) => Notice
  focus: () => void
  clock: {
    setTimeout(callback: () => void, delay: number): ReturnType<typeof setTimeout>
    clearTimeout(timer: ReturnType<typeof setTimeout>): void
  }
}): { accept(frame: Frame): void; reset(): void; dispose(): void } {
  const pending = new Map<string, Pending>()
  const live = new Set<Pending>()
  let ready = false
  let disposed = false
  const release = (entry: Pending): void => {
    entry.click.active = false
    live.delete(entry)
    if (entry.timer !== undefined) options.clock.clearTimeout(entry.timer)
    const notice = entry.notice
    entry.notice = undefined
    try { notice?.close() } catch (_error) {
      console.warn('desktop: notification cleanup failed')
    }
  }
  const clear = (): void => {
    ready = false
    const entries = new Set([...pending.values(), ...live])
    pending.clear()
    for (const entry of entries) release(entry)
  }
  return {
    accept(frame) {
      if (disposed) return
      if (frame.type === 'baseline') {
        clear()
        for (const item of frame.items) pending.set(item.id, { id: item.id, click: { active: false }, timer: undefined, notice: undefined })
        ready = true
        return
      }
      if (!ready) return
      if (frame.type === 'removed') {
        const entry = pending.get(frame.id)
        pending.delete(frame.id)
        if (entry !== undefined) release(entry)
        return
      }
      const { id, kind } = frame.item
      if (pending.has(id)) return
      const entry: Pending = { id, click: { active: true }, timer: undefined, notice: undefined }
      pending.set(id, entry)
      // Deduplication lasts one TTL; the producer must not reuse an id within a generation.
      // Every replacement baseline remains silent, including after reconnect.
      entry.timer = options.clock.setTimeout(() => {
        if (entry.id !== undefined && pending.get(entry.id) === entry) pending.delete(entry.id)
        entry.id = undefined
        entry.timer = undefined
      }, NOTICE_TTL_MS)
      if (options.isFocused()) return
      const click = entry.click
      try {
        entry.notice = options.show({ title: options.locale.messages.sessionNotificationTitle,
          body: kind === 'approval' ? options.locale.messages.sessionNotificationApproval : options.locale.messages.sessionNotificationQuestion,
        }, () => { if (click.active && !disposed) options.focus() }, () => {
          click.active = false
          live.delete(entry)
          entry.notice = undefined
        })
        if (click.active) live.add(entry)
        else entry.notice = undefined
      } catch (_error) {
        console.warn('desktop: notification unavailable')
      }
    },
    reset: clear,
    dispose() { if (!disposed) { disposed = true; clear() } },
  }
}
