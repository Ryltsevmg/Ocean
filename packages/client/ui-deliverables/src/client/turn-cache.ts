/** Browser-local cache of turn summaries and comparisons so a restarted Host can still show them. */
import type { SessionId } from '@ocean/ocean-session/types'
import type { ChangesDiff, ChangesSummary } from '../changes.ts'

interface TurnCacheEntry {
  readonly summary?: ChangesSummary
  readonly diff?: ChangesDiff
  /** Last write, used for the age limit. */
  readonly at: number
}

type TurnCache = Record<string, TurnCacheEntry>

const KEY = 'ocean.turn-diffs.v1'
const MAX_ENTRIES = 40
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1_000
const MAX_DIFF_BYTES = 256 * 1_024
const MAX_SUMMARY_BYTES = 32 * 1_024

/**
 * Read the cache, dropping malformed and expired entries.
 * @param storage - browser storage, or undefined outside a document.
 * @param now - age check instant.
 * @returns valid entries keyed by record URL.
 */
export function readTurnCache(storage: Pick<Storage, 'getItem'> | undefined, now = Date.now()): TurnCache {
  const raw = storage?.getItem(KEY)
  if (raw === undefined || raw === null || raw === '') return {}
  try {
    const parsed: unknown = JSON.parse(raw)
    if (parsed === null || typeof parsed !== 'object') return {}
    const entries: TurnCache = {}
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (value === null || typeof value !== 'object') continue
      const entry = value as Partial<TurnCacheEntry>
      if (typeof entry.at !== 'number' || now - entry.at > MAX_AGE_MS) continue
      if (entry.summary === undefined && entry.diff === undefined) continue
      entries[key] = {
        ...entry.summary === undefined ? {} : { summary: entry.summary },
        ...entry.diff === undefined ? {} : { diff: entry.diff },
        at: entry.at,
      }
    }
    return entries
  } catch {
    return {}
  }
}

/**
 * Remove all cached turn summaries and comparisons from this browser.
 * @param storage - browser storage, or undefined when unavailable.
 */
export function clearTurnCache(storage: Pick<Storage, 'removeItem'> | undefined): void {
  storage?.removeItem(KEY)
}

function write(storage: Pick<Storage, 'setItem'> | undefined, entries: TurnCache): void {
  const ordered = Object.entries(entries).sort((left, right) => right[1].at - left[1].at).slice(0, MAX_ENTRIES)
  storage?.setItem(KEY, JSON.stringify(Object.fromEntries(ordered)))
}

/**
 * Cache one summary.
 * @param storage - browser storage.
 * @param url - summary URL.
 * @param summary - accepted summary.
 * @param now - write instant.
 */
export function cacheSummary(storage: Pick<Storage, 'getItem' | 'setItem'> | undefined, url: string, summary: ChangesSummary, now = Date.now()): void {
  if (JSON.stringify(summary).length > MAX_SUMMARY_BYTES) return
  const entries = readTurnCache(storage, now)
  entries[url] = { ...entries[url], summary, at: now }
  write(storage, entries)
}

/**
 * Cache one comparison when it is small enough for browser storage.
 * @param storage - browser storage.
 * @param url - comparison URL.
 * @param diff - accepted comparison.
 * @param now - write instant.
 */
export function cacheDiff(storage: Pick<Storage, 'getItem' | 'setItem'> | undefined, url: string, diff: ChangesDiff, now = Date.now()): void {
  if (JSON.stringify(diff).length > MAX_DIFF_BYTES) return
  const entries = readTurnCache(storage, now)
  entries[url] = { ...entries[url], diff, at: now }
  write(storage, entries)
}

/**
 * Read a cached summary.
 * @param storage - browser storage.
 * @param url - summary URL.
 * @param now - age check instant.
 * @returns the cached summary, or undefined.
 */
export function cachedSummary(
  storage: Pick<Storage, 'getItem'> | undefined,
  url: string,
  now = Date.now(),
): ChangesSummary | undefined {
  return readTurnCache(storage, now)[url]?.summary
}

/**
 * Read a cached comparison.
 * @param storage - browser storage.
 * @param url - comparison URL.
 * @param now - age check instant.
 * @returns the cached comparison, or undefined.
 */
export function cachedDiff(
  storage: Pick<Storage, 'getItem'> | undefined,
  url: string,
  now = Date.now(),
): ChangesDiff | undefined {
  return readTurnCache(storage, now)[url]?.diff
}

/**
 * Cache key for one summary URL.
 * @param sessionId - viewed Session.
 * @param seq - announced event sequence.
 * @returns the stable key.
 */
export function summaryCacheKey(sessionId: SessionId, seq: number): string {
  return `${String(sessionId)}/${seq}/summary`
}

/**
 * Cache key for one comparison URL.
 * @param sessionId - viewed Session.
 * @param seq - announced event sequence.
 * @param index - file index.
 * @returns the stable key.
 */
export function diffCacheKey(sessionId: SessionId, seq: number, index: number): string {
  return `${String(sessionId)}/${seq}/${index}/diff`
}
