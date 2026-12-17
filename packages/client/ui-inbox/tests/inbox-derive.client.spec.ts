import { describe, expect, it } from 'vitest'
import type { SessionListState, SessionSummary } from '@ocean/ocean-api-session-controller/client'
import type { SessionId } from '@ocean/ocean-session/types'
import type { SessionStatusSnapshot } from '@ocean/ocean-client-ui-session/client'
import { EMPTY_INBOX_STATE } from '../src/client/inbox-state.ts'
import { deriveInboxRows } from '../src/client/inbox-derive.ts'

const row = (id: string, overrides: Partial<SessionSummary> = {}): SessionSummary => ({
  id: id as SessionId, displayTitle: id, running: false, blank: false, updatedAt: 1, retainedBy: {},
  ...overrides,
})

function snapshot(rows: readonly SessionSummary[]): SessionListState {
  return {
    ids: rows.map(entry => entry.id), byId: Object.fromEntries(rows.map(entry => [entry.id, entry])),
    phase: 'ready', projectionsBySession: {},
  }
}

describe('inbox row derivation', () => {
  it('orders needs, working and settled rows and skips blank, subagent and snoozed Sessions', () => {
    const sessions = snapshot([
      row('settled', { updatedAt: 2 }),
      row('walking', { running: true, updatedAt: 3 }),
      row('pending', { updatedAt: 1 }),
      row('unread', { updatedAt: 4 }),
      row('manual', { updatedAt: 5 }),
      row('snoozed', { running: true, updatedAt: 6 }),
      row('blank', { blank: true }),
      row('child', { origin: 'subagent' }),
    ])
    const status: SessionStatusSnapshot = new Map([
      ['pending' as SessionId, { running: false, pendingInteraction: { key: 'k', kind: 'approval', sessionId: 'pending' as SessionId } as never, completionUnread: false }],
      ['unread' as SessionId, { running: false, pendingInteraction: undefined, completionUnread: true }],
      ['walking' as SessionId, { running: true, pendingInteraction: undefined, completionUnread: false }],
    ])
    const rows = deriveInboxRows(sessions, status, {
      settled: ['manual'], snoozedUntil: { snoozed: 1_000 },
    }, 500)
    expect(rows.map(entry => [entry.id, entry.category, entry.pending, entry.unread, entry.running])).toEqual([
      ['pending', 'needs', 'approval', false, false],
      ['unread', 'needs', undefined, true, false],
      ['walking', 'working', undefined, false, true],
      ['manual', 'settled', undefined, false, false],
      ['settled', 'settled', undefined, false, false],
    ])
    expect(deriveInboxRows(sessions, status, { settled: [], snoozedUntil: { snoozed: 1_000 } }, 1_000)
      .map(entry => entry.id)).toContain('snoozed')
  })

  it('falls back to the Session row running state and treats absent status as idle', () => {
    const sessions = snapshot([row('running', { running: true, updatedAt: 1 }), row('idle')])
    const rows = deriveInboxRows(sessions, new Map(), EMPTY_INBOX_STATE, 0)
    expect(rows.map(entry => [entry.id, entry.category, entry.running])).toEqual([
      ['running', 'working', true],
      ['idle', 'settled', false],
    ])
  })
})
