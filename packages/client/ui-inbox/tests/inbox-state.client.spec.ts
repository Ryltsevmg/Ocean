import { describe, expect, it, vi } from 'vitest'
import {
  EMPTY_INBOX_STATE, INBOX_STORAGE_KEY, isSettledSession, isSnoozedSession, loadInboxState, parseInboxState,
  reopenSession, saveInboxState, settleSession, snoozeSession,
} from '../src/client/inbox-state.ts'

describe('inbox local state', () => {
  it('parses only well-formed stored state and ignores malformed entries', () => {
    expect(parseInboxState(null)).toBe(EMPTY_INBOX_STATE)
    expect(parseInboxState('   ')).toBe(EMPTY_INBOX_STATE)
    expect(parseInboxState('{')).toBe(EMPTY_INBOX_STATE)
    expect(parseInboxState('[]')).toBe(EMPTY_INBOX_STATE)
    expect(parseInboxState('null')).toBe(EMPTY_INBOX_STATE)
    expect(parseInboxState(JSON.stringify({ settled: ['a', 3], snoozedUntil: { a: 10, b: 'x', c: Infinity } })))
      .toEqual({ settled: ['a'], snoozedUntil: { a: 10 } })
    expect(parseInboxState(JSON.stringify({ settled: 'no', snoozedUntil: [] })))
      .toEqual({ settled: [], snoozedUntil: {} })
    expect(parseInboxState(JSON.stringify({ settled: ['a'], snoozedUntil: null })))
      .toEqual({ settled: ['a'], snoozedUntil: {} })
  })

  it('loads and saves through storage, treating denied storage as empty', () => {
    const getItem = vi.fn(() => JSON.stringify({ settled: ['a'], snoozedUntil: { a: 5 } }))
    expect(loadInboxState({ getItem, setItem: vi.fn() })).toEqual({ settled: ['a'], snoozedUntil: { a: 5 } })
    expect(loadInboxState(undefined)).toBe(EMPTY_INBOX_STATE)
    const deniedRead = vi.fn(() => { throw new Error('denied') })
    expect(loadInboxState({ getItem: deniedRead, setItem: vi.fn() })).toBe(EMPTY_INBOX_STATE)

    const setItem = vi.fn()
    saveInboxState({ getItem: vi.fn(), setItem }, { settled: ['a'], snoozedUntil: { a: 5 } })
    expect(setItem).toHaveBeenCalledWith(INBOX_STORAGE_KEY, JSON.stringify({ settled: ['a'], snoozedUntil: { a: 5 } }))
    saveInboxState(undefined, EMPTY_INBOX_STATE)
    const deniedWrite = vi.fn(() => { throw new Error('denied') })
    expect(() => { saveInboxState({ getItem: vi.fn(), setItem: deniedWrite }, EMPTY_INBOX_STATE) }).not.toThrow()
  })

  it('moves Sessions between settled, snoozed and ordinary state', () => {
    const settled = settleSession({ settled: [], snoozedUntil: { a: 10 } }, 'a')
    expect(settled).toEqual({ settled: ['a'], snoozedUntil: {} })
    expect(settleSession(settled, 'a')).toEqual(settled)
    expect(reopenSession(settled, 'a')).toEqual({ settled: [], snoozedUntil: {} })
    expect(snoozeSession(settled, 'b', 20)).toEqual({ settled: ['a'], snoozedUntil: { b: 20 } })
    expect(snoozeSession(settled, 'a', 30)).toEqual({ settled: [], snoozedUntil: { a: 30 } })

    expect(isSettledSession(settled, 'a')).toBe(true)
    expect(isSettledSession(settled, 'b')).toBe(false)
    expect(isSnoozedSession({ settled: [], snoozedUntil: { a: 10 } }, 'a', 9)).toBe(true)
    expect(isSnoozedSession({ settled: [], snoozedUntil: { a: 10 } }, 'a', 10)).toBe(false)
    expect(isSnoozedSession(EMPTY_INBOX_STATE, 'a', 0)).toBe(false)
  })
})
