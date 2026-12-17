import { describe, expect, it, vi } from 'vitest'
import { SessionId } from '@ocean/ocean-session/types'
import { changesSummaryUrl } from '../src/changes.ts'
import { ChangesSummaryStore } from '../src/client/changes-summary.ts'
import {
  cacheDiff, cacheSummary, cachedDiff, cachedSummary, clearTurnCache, diffCacheKey, readTurnCache, summaryCacheKey,
} from '../src/client/turn-cache.ts'

function storage() {
  const backing = new Map<string, string>()
  return {
    getItem: (key: string) => backing.get(key) ?? null,
    setItem: (key: string, value: string) => { backing.set(key, value) },
    removeItem: (key: string) => { backing.delete(key) },
  }
}

const summary = { turn: 1, total: 1, added: 1, deleted: 0, files: [] }
const diff = { kind: 'binary' as const, path: 'a.png', display: 'a.png' }

describe('turn cache', () => {
  it('round-trips summaries and comparisons and expires old entries', () => {
    const store = storage()
    cacheSummary(store, 's', summary, 1_000)
    cacheDiff(store, 'd', diff, 1_000)
    expect(cachedSummary(store, 's', 1_000)).toEqual(summary)
    expect(cachedDiff(store, 'd', 1_000)).toEqual(diff)
    expect(cachedSummary(store, 's', 1_000 + 8 * 24 * 60 * 60 * 1_000)).toBeUndefined()
  })

  it('drops malformed storage and caps oversized comparisons', () => {
    const store = storage()
    store.setItem('ocean.turn-diffs.v1', '{')
    expect(readTurnCache(store)).toEqual({})
    const huge = { kind: 'text' as const, path: 'a', display: 'a', before: true, after: true, coarse: false, hunks: [] }
    cacheDiff(store, 'd', huge)
    expect(cachedDiff(store, 'd')).toEqual(huge)
    cacheDiff(store, 'big', { ...huge, hunks: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['x'.repeat(300_000)] }] })
    expect(cachedDiff(store, 'big')).toBeUndefined()
  })

  it('serves a cached summary when the Host no longer has it', async () => {
    const store = storage()
    vi.stubGlobal('localStorage', store)
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 404 })))
    const session = SessionId('session')
    const url = changesSummaryUrl(session, 5)
    cacheSummary(store, url, summary)
    const summaries = new ChangesSummaryStore()
    await summaries.load(session, 5)
    expect(summaries.state.getSnapshot()[url]).toEqual(summary)
    vi.unstubAllGlobals()
  })

  it('clears every cached record', () => {
    const store = storage()
    cacheSummary(store, 's', summary, 1_000)
    clearTurnCache(store)
    expect(readTurnCache(store)).toEqual({})
  })

  it('keys summaries and comparisons by Session, sequence, and file', () => {
    expect(summaryCacheKey('session' as never, 3)).toBe('session/3/summary')
    expect(diffCacheKey('session' as never, 3, 2)).toBe('session/3/2/diff')
  })
})
