import { describe, expect, it } from 'vitest'
import type { SessionStatus } from '@ocean/ocean-client-ui-session/client'
import { SessionId } from '@ocean/ocean-session/types'
import {
  attentionCount, faviconHref, needsAttention, newlyAttention, readMutedSessions,
  readThreadNotificationMode, writeMutedSessions, writeThreadNotificationMode,
} from '../src/client/thread-notifications.ts'

const status = (overrides: Partial<SessionStatus> = {}): SessionStatus => ({
  running: false, pendingInteraction: undefined, completionUnread: false, ...overrides,
})

function storage() {
  const backing = new Map<string, string>()
  return {
    getItem: (key: string) => backing.get(key) ?? null,
    setItem: (key: string, value: string) => { backing.set(key, value) },
  }
}

describe('thread notifications', () => {
  it('persists device mode and muted Sessions', () => {
    const store = storage()
    expect(readThreadNotificationMode(store)).toBe('both')
    writeThreadNotificationMode(store, 'sound')
    expect(readThreadNotificationMode(store)).toBe('sound')
    store.setItem('ocean.thread-notifications.mode', 'bogus')
    expect(readThreadNotificationMode(store)).toBe('both')
    expect([...readMutedSessions(store)]).toEqual([])
    writeMutedSessions(store, new Set([SessionId('a')]))
    expect([...readMutedSessions(store)]).toEqual([SessionId('a')])
  })

  it('counts attention and reports only newly attention Sessions', () => {
    const a = SessionId('a')
    const b = SessionId('b')
    const before = new Map([[a, status()], [b, status()]])
    expect(needsAttention(undefined)).toBe(false)
    expect(needsAttention(status())).toBe(false)
    expect(needsAttention(status({ completionUnread: true }))).toBe(true)
    expect(needsAttention(status({ pendingInteraction: { key: 'k', kind: 'question', sessionId: a } as never }))).toBe(true)
    const after = new Map([
      [a, status({ completionUnread: true })],
      [b, status({ pendingInteraction: { key: 'k', kind: 'question', sessionId: b } as never })],
    ])
    expect(attentionCount(after)).toBe(2)
    expect(newlyAttention(undefined, after)).toEqual([])
    expect(newlyAttention(before, after)).toEqual([a, b])
    expect(newlyAttention(after, after)).toEqual([])
  })

  it('builds a favicon only for a positive count', () => {
    expect(faviconHref(0)).toBeNull()
    expect(decodeURIComponent(faviconHref(3)!)).toContain('>3<')
    expect(decodeURIComponent(faviconHref(12)!)).toContain('>9+<')
  })
})
