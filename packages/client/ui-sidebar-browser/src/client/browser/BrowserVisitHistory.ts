/** Session browsing history shared by same-origin application windows. */
import { createStore, get, update } from 'idb-keyval'
import { createSnapshotStore, type ObservableSnapshot } from '@ocean/ocean-client-store'
import { MAX_BROWSER_HISTORY } from './BrowserPersistence.ts'
import type { BrowserTarget } from './url.ts'

const database = createStore('ocean-sidebar-browser-history', 'sessions')

/** Latest visit to a page, with its query string and fragment omitted. */
export interface BrowserVisit {
  readonly url: string
  readonly time: number
}

/**
 * Read the bounded recent-address list from browser storage.
 * @param value - stored visits for one Session.
 * @returns displayable visits with canonical HTTP(S) addresses and valid timestamps.
 */
function browserVisits(value: unknown): readonly BrowserVisit[] {
  if (!Array.isArray(value)) return []
  return value.slice(0, MAX_BROWSER_HISTORY).filter((entry: unknown): entry is BrowserVisit => {
    if (entry === null || typeof entry !== 'object' || !('time' in entry) || typeof entry.time !== 'number'
      || !Number.isFinite(new Date(entry.time).getTime()) || !('url' in entry) || typeof entry.url !== 'string') return false
    const url = URL.parse(entry.url)
    return url !== null && (url.protocol === 'http:' || url.protocol === 'https:') && entry.url === url.origin + url.pathname
  })
}

/** History list or a storage failure that prevents showing or changing it. */
export type BrowserVisits = readonly BrowserVisit[] | 'unavailable'

/** Session visit storage owned by the browser controller binding. */
export interface BrowserVisitHistory {
  /** Most recently committed list observed in this window. */
  readonly source: ObservableSnapshot<BrowserVisits>
  /** @param target - observed or application-controlled address. @returns after the write succeeds or publishes a storage failure. */
  visit(target: BrowserTarget): Promise<void>
  /** @returns after deletion succeeds or publishes a storage failure. */
  clear(): Promise<void>
  /** @returns after pending writes finish and the notification channel closes. */
  dispose(): Promise<void>
}

/**
 * Observe committed visits and serialize each edit against the latest durable list.
 * @param sessionId - Session whose visits are visible in this browser profile.
 * @returns history commands and a live snapshot invalidated by other windows after commit.
 */
export function createBrowserVisitHistory(sessionId: string): BrowserVisitHistory {
  const source = createSnapshotStore<BrowserVisits>([])
  const channel = new BroadcastChannel(`ocean-sidebar-browser-history.${sessionId}`)
  let pending = Promise.resolve()
  const run = (operation: () => Promise<void>): Promise<void> => {
    pending = pending.then(operation).catch(() => { source.set('unavailable') })
    return pending
  }
  const refresh = (): Promise<void> => run(async () => { source.set(browserVisits(await get<unknown>(sessionId, database))) })
  const change = (edit: (previous: readonly BrowserVisit[]) => readonly BrowserVisit[]): Promise<void> => run(async () => {
    let next: readonly BrowserVisit[] = []
    await update<unknown>(sessionId, (previous) => {
      next = edit(browserVisits(previous))
      return next
    }, database)
    source.set(next)
    channel.postMessage(null)
  })
  channel.onmessage = refresh
  void refresh()
  return {
    source,
    visit(target: BrowserTarget): Promise<void> {
      const address = new URL(target.url)
      const url = address.origin + address.pathname
      const visit = { url, time: Date.now() }
      return change(previous => [visit, ...previous.filter(entry => entry.url !== url).slice(0, MAX_BROWSER_HISTORY - 1)])
    },
    clear: () => change(() => []),
    async dispose(): Promise<void> {
      channel.onmessage = null
      await pending
      channel.close()
    },
  }
}
