import { describe, expect, it, vi } from 'vitest'
import type { SessionId } from '@ocean/ocean-session/types'
import { createInboxStore } from '../src/client/inbox-store.ts'

describe('inbox store', () => {
  it('persists settled, reopened and snoozed actions through its storage seam', () => {
    const setItem = vi.fn()
    const store = createInboxStore({ getItem: vi.fn(() => null), setItem })
    const instance = store.create()
    instance.actions.settle('a' as SessionId)
    expect(instance.store.getSnapshot().local.settled).toEqual(['a'])
    expect(setItem).toHaveBeenLastCalledWith('ocean.inbox.v1', JSON.stringify({ settled: ['a'], snoozedUntil: {} }))
    instance.actions.reopen('a' as SessionId)
    expect(instance.store.getSnapshot().local.settled).toEqual([])
    instance.actions.snooze('b' as SessionId, 123)
    expect(instance.store.getSnapshot().local.snoozedUntil).toEqual({ b: 123 })
  })

  it('keeps working without local storage', () => {
    const store = createInboxStore(undefined)
    const instance = store.create()
    instance.actions.settle('a' as SessionId)
    expect(instance.store.getSnapshot().local.settled).toEqual(['a'])
  })
})
