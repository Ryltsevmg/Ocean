/** Per-device settled and snoozed Sessions for the attention inbox. */

/** One stored Session identity with a snooze deadline in epoch milliseconds. */
export type InboxSnoozedUntil = Readonly<Record<string, number>>

/** Durable local facts of the inbox; they never enter a Session log. */
export interface InboxLocalState {
  /** Sessions the user chose to set aside. */
  readonly settled: readonly string[]
  /** Active or expired snooze deadlines by Session identity. */
  readonly snoozedUntil: InboxSnoozedUntil
}

/** Local-storage key for the inbox's per-device state. */
export const INBOX_STORAGE_KEY = 'ocean.inbox.v1'

/** State used before any local preference was stored. */
export const EMPTY_INBOX_STATE: InboxLocalState = Object.freeze({ settled: Object.freeze([]), snoozedUntil: Object.freeze({}) })

/**
 * Parse one stored JSON value, ignoring shapes that are not an inbox state.
 * @param raw - stored JSON text, or null when the key is absent.
 * @returns the recovered state, or the empty state when nothing usable is stored.
 */
export function parseInboxState(raw: string | null): InboxLocalState {
  if (raw === null || raw.trim() === '') return EMPTY_INBOX_STATE
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch (_invalidJson) {
    return EMPTY_INBOX_STATE
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return EMPTY_INBOX_STATE
  const record = value as Record<string, unknown>
  const settled = Array.isArray(record.settled)
    ? record.settled.filter((entry): entry is string => typeof entry === 'string')
    : []
  const rawSnoozed = record.snoozedUntil
  const snoozedUntil: Record<string, number> = {}
  if (typeof rawSnoozed === 'object' && rawSnoozed !== null && !Array.isArray(rawSnoozed)) {
    for (const [id, until] of Object.entries(rawSnoozed as Record<string, unknown>)) {
      if (typeof until === 'number' && Number.isFinite(until)) snoozedUntil[id] = until
    }
  }
  return { settled, snoozedUntil }
}

/** Storage seam used by the local inbox state. */
export type InboxStorage = Pick<Storage, 'getItem' | 'setItem'>

/**
 * Read the stored inbox preferences, treating storage failures as empty state.
 * @param storage - local storage, or undefined when the browser denies it.
 * @returns the stored state or the empty state.
 */
export function loadInboxState(storage: InboxStorage | undefined): InboxLocalState {
  if (storage === undefined) return EMPTY_INBOX_STATE
  try {
    return parseInboxState(storage.getItem(INBOX_STORAGE_KEY))
  } catch (_storageDenied) {
    return EMPTY_INBOX_STATE
  }
}

/**
 * Persist one inbox preference snapshot, ignoring a denied local storage.
 * @param storage - local storage, or undefined when unavailable.
 * @param state - state to store.
 */
export function saveInboxState(storage: InboxStorage | undefined, state: InboxLocalState): void {
  if (storage === undefined) return
  try {
    storage.setItem(INBOX_STORAGE_KEY, JSON.stringify(state))
  } catch (_storageDenied) {
    // A denied or full local storage keeps the in-memory state for this window.
  }
}

/**
 * Mark one Session settled and drop any snooze deadline it carried.
 * @param state - current preferences.
 * @param id - Session identity.
 * @returns the next state.
 */
export function settleSession(state: InboxLocalState, id: string): InboxLocalState {
  const snoozedUntil = Object.fromEntries(Object.entries(state.snoozedUntil).filter(([key]) => key !== id))
  return { settled: state.settled.includes(id) ? state.settled : [...state.settled, id], snoozedUntil }
}

/**
 * Clear a Session's settled mark.
 * @param state - current preferences.
 * @param id - Session identity.
 * @returns the next state.
 */
export function reopenSession(state: InboxLocalState, id: string): InboxLocalState {
  return { settled: state.settled.filter(entry => entry !== id), snoozedUntil: state.snoozedUntil }
}

/**
 * Hide one Session until a deadline and clear its settled mark.
 * @param state - current preferences.
 * @param id - Session identity.
 * @param until - epoch milliseconds when it returns.
 * @returns the next state.
 */
export function snoozeSession(state: InboxLocalState, id: string, until: number): InboxLocalState {
  return {
    settled: state.settled.filter(entry => entry !== id),
    snoozedUntil: { ...state.snoozedUntil, [id]: until },
  }
}

/**
 * Whether the user explicitly set one Session aside.
 * @param state - current preferences.
 * @param id - Session identity.
 * @returns whether the user explicitly set the Session aside.
 */
export function isSettledSession(state: InboxLocalState, id: string): boolean {
  return state.settled.includes(id)
}

/**
 * Whether one Session's snooze deadline is still in the future.
 * @param state - current preferences.
 * @param id - Session identity.
 * @param now - current epoch milliseconds.
 * @returns whether a snooze deadline is still in the future.
 */
export function isSnoozedSession(state: InboxLocalState, id: string, now: number): boolean {
  const until = state.snoozedUntil[id]
  return until !== undefined && until > now
}
