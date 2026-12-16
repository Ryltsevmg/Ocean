/** Device-local thread notifications over the Session attention status. */
import type { SessionId } from '@ocean/ocean-session/types'
import type { SessionStatus } from '@ocean/ocean-client-ui-session/client'

/** What a finished or waiting Session emits on this device. */
export type ThreadNotificationMode = 'off' | 'notifications' | 'sound' | 'both'

/** Accepted modes in settings order. */
export const THREAD_NOTIFICATION_MODES: readonly ThreadNotificationMode[] = ['off', 'notifications', 'sound', 'both']

const MODE_KEY = 'ocean.thread-notifications.mode'
const MUTED_KEY = 'ocean.thread-notifications.muted'

/**
 * Read the saved device mode.
 * @param storage - browser storage, or undefined outside a document.
 * @returns the saved mode, defaulting to `both`.
 */
export function readThreadNotificationMode(storage: Pick<Storage, 'getItem'> | undefined): ThreadNotificationMode {
  const stored = storage?.getItem(MODE_KEY)
  return stored === 'off' || stored === 'notifications' || stored === 'sound' || stored === 'both' ? stored : 'both'
}

/**
 * Persist the device mode.
 * @param storage - browser storage, or undefined outside a document.
 * @param mode - accepted mode.
 */
export function writeThreadNotificationMode(storage: Pick<Storage, 'setItem'> | undefined, mode: ThreadNotificationMode): void {
  storage?.setItem(MODE_KEY, mode)
}

/**
 * Read muted Session ids.
 * @param storage - browser storage, or undefined outside a document.
 * @returns the muted ids.
 */
export function readMutedSessions(storage: Pick<Storage, 'getItem'> | undefined): ReadonlySet<SessionId> {
  const stored = storage?.getItem(MUTED_KEY)
  if (stored === undefined || stored === null || stored === '') return new Set()
  return new Set(stored.split(',').map(value => value as SessionId))
}

/**
 * Persist muted Session ids.
 * @param storage - browser storage, or undefined outside a document.
 * @param muted - current muted ids.
 */
export function writeMutedSessions(storage: Pick<Storage, 'setItem'> | undefined, muted: ReadonlySet<SessionId>): void {
  storage?.setItem(MUTED_KEY, [...muted].join(','))
}

/**
 * Whether one Session needs attention.
 * @param status - current status facts.
 * @returns true for a pending interaction or an unacknowledged completion.
 */
export function needsAttention(status: SessionStatus | undefined): boolean {
  return status !== undefined && (status.pendingInteraction !== undefined || status.completionUnread)
}

/**
 * Count Sessions that need attention.
 * @param statuses - current per-Session status map.
 * @returns the attention count.
 */
export function attentionCount(statuses: ReadonlyMap<SessionId, SessionStatus>): number {
  let count = 0
  for (const status of statuses.values()) if (needsAttention(status)) count += 1
  return count
}

/**
 * Sessions whose attention started between two status snapshots.
 * @param previous - snapshot before the change; undefined for the first baseline.
 * @param next - current snapshot.
 * @returns ids that newly need attention.
 */
export function newlyAttention(
  previous: ReadonlyMap<SessionId, SessionStatus> | undefined,
  next: ReadonlyMap<SessionId, SessionStatus>,
): SessionId[] {
  if (previous === undefined) return []
  const ids: SessionId[] = []
  for (const [id, status] of next) {
    if (needsAttention(status) && !needsAttention(previous.get(id))) ids.push(id)
  }
  return ids
}

/**
 * Render a favicon with an attention count.
 * @param count - current attention count.
 * @returns a data URI, or null when the count is zero.
 */
export function faviconHref(count: number): string | null {
  if (count <= 0) return null
  const label = count > 9 ? '9+' : String(count)
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><circle cx="16" cy="16" r="15" fill="#1766bc"/><text x="16" y="21" text-anchor="middle" font-family="sans-serif" font-size="16" fill="#fff">${label}</text></svg>`
  return `data:image/svg+xml,${encodeURIComponent(svg)}`
}
