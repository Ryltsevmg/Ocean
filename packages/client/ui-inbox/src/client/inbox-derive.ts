/** Derive inbox rows from the shared Session list and per-Session UI status. */
import type { SessionListState, SessionSummary } from '@ocean/ocean-api-session-controller/client'
import type { SessionId } from '@ocean/ocean-session/types'
import type { SessionStatusSnapshot } from '@ocean/ocean-client-ui-session/client'
import { isSettledSession, isSnoozedSession, type InboxLocalState } from './inbox-state.ts'

/** One inbox section a row belongs to. */
export type InboxCategory = 'needs' | 'working' | 'settled'

/** One Session shown by the inbox. */
export interface InboxRow {
  readonly id: SessionId
  readonly title: string
  readonly category: InboxCategory
  /** Pending interaction kind, when the Session waits for an answer. */
  readonly pending: string | undefined
  /** Whether a stop outside the main view still needs acknowledgement. */
  readonly unread: boolean
  /** Whether the Session is running. */
  readonly running: boolean
  readonly updatedAt: number
}

const RANK: Readonly<Record<InboxCategory, number>> = { needs: 0, working: 1, settled: 2 }

/** Pending requests outrank unread completions inside the needs section. */
function attentionRank(row: InboxRow): number {
  return row.pending !== undefined ? 0 : row.unread ? 1 : 2
}

function summary(sessions: SessionListState, id: SessionId): SessionSummary | undefined {
  return sessions.byId[id]
}

/**
 * Project the inbox from authoritative Session state and local preferences.
 * @param sessions - current Session list snapshot.
 * @param status - per-Session running, pending and unread facts.
 * @param local - per-device settled and snoozed preferences.
 * @param now - current epoch milliseconds for snooze expiry.
 * @returns rows ordered by attention first, then newest update.
 */
export function deriveInboxRows(
  sessions: SessionListState,
  status: SessionStatusSnapshot,
  local: InboxLocalState,
  now: number,
): InboxRow[] {
  const rows: InboxRow[] = []
  for (const id of sessions.ids) {
    const session = summary(sessions, id)
    if (session === undefined || session.origin === 'subagent' || session.blank) continue
    if (isSnoozedSession(local, id, now)) continue
    const current = status.get(id)
    const pending = current?.pendingInteraction?.kind
    const unread = current?.completionUnread === true
    const running = current?.running ?? session.running
    const manuallySettled = isSettledSession(local, id)
    const category: InboxCategory = manuallySettled
      ? 'settled'
      : pending !== undefined || unread
        ? 'needs'
        : running
          ? 'working'
          : 'settled'
    rows.push({
      id, title: session.displayTitle, category, pending, unread, running, updatedAt: session.updatedAt,
    })
  }
  return rows.sort((left, right) => RANK[left.category] - RANK[right.category]
    || attentionRank(left) - attentionRank(right) || right.updatedAt - left.updatedAt)
}
