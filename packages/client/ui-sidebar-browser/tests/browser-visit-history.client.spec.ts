// @vitest-environment jsdom
import 'fake-indexeddb/auto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createStore, set } from 'idb-keyval'
import { createBrowserVisitHistory, type BrowserVisit } from '../src/client/browser/BrowserVisitHistory.ts'
import { MAX_BROWSER_HISTORY } from '../src/client/browser/BrowserPersistence.ts'

const opened: ReturnType<typeof createBrowserVisitHistory>[] = []
function open(session: string) {
  const history = createBrowserVisitHistory(session)
  opened.push(history)
  return history
}
const target = (path: string) => ({ kind: 'https' as const, url: `https://example.test/${path}`, title: 'private page title' })
const database = createStore('ocean-sidebar-browser-history', 'sessions')
afterEach(async () => { await Promise.all(opened.splice(0).map(history => history.dispose())); vi.restoreAllMocks() })

describe('Browser visit history', () => {
  it('combines concurrent window visits and retains only distinct recent addresses across restart', async () => {
    const first = open('recent')
    const second = open('recent')
    for (let i = 0; i < MAX_BROWSER_HISTORY; i++) await first.visit(target(String(i)))
    await Promise.all([first.visit(target('one')), second.visit(target('two'))])
    await second.visit(target('1?code=private#fragment'))
    const restarted = open('recent')
    await vi.waitFor(() => {
      const visits = restarted.source.getSnapshot()
      expect(visits).toHaveLength(MAX_BROWSER_HISTORY)
      expect(visits[0]).toMatchObject({ url: target('1').url, time: expect.any(Number) as number })
      expect(visits).toEqual(expect.arrayContaining(['one', 'two'].map(path => expect.objectContaining({ url: target(path).url }) as BrowserVisit)))
      expect(JSON.stringify(visits)).not.toMatch(/fragment|private/)
    })
  })

  it('clears before initial load finishes, refreshes other windows and preserves independently scoped visits', async () => {
    const first = open('shared')
    const other = open('other')
    await Promise.all([first.visit(target('before')), other.visit(target('independent'))])
    const second = open('shared')
    await second.clear()
    await vi.waitFor(() => { expect(first.source.getSnapshot()).toEqual([]) })
    await first.visit(target('after'))
    await vi.waitFor(() => { expect(second.source.getSnapshot()).toEqual([expect.objectContaining({ url: target('after').url })]) })
    expect(other.source.getSnapshot()).toEqual([expect.objectContaining({ url: target('independent').url })])
  })

  it('flushes a pending visit through plugin unload and reopens its notification channel on activation', async () => {
    const peer = open('plugin-reload')
    const unloading = createBrowserVisitHistory('plugin-reload')
    const closed = vi.spyOn(BroadcastChannel.prototype, 'close')
    void unloading.visit(target('before-unload'))
    await unloading.dispose()
    expect(closed).toHaveBeenCalledOnce()
    const saved = [expect.objectContaining({ url: target('before-unload').url })]
    const reloaded = open('plugin-reload')
    await vi.waitFor(() => { expect(reloaded.source.getSnapshot()).toEqual(saved); expect(peer.source.getSnapshot()).toEqual(saved) })
    await peer.clear()
    await vi.waitFor(() => { expect(reloaded.source.getSnapshot()).toEqual([]) })
  })

  it('omits malformed entries read from the database', async () => {
    const good = { url: target('good').url, time: 123 }
    await set('malformed', [null, {}, { ...good, time: 'today' }, { ...good, time: 1e99 }, { time: 1 }, { ...good, url: 3 },
      { ...good, url: '?query' }, { ...good, url: 'file:///path' }, { ...good, url: 'https://name:password@example.test/' },
      { ...good, url: 'https://example.test/?query' }, { ...good, url: 'http://example.test/' }, good], database)
    const history = open('malformed')
    await vi.waitFor(() => { expect(history.source.getSnapshot()).toEqual([{ ...good, url: 'http://example.test/' }, good]) })
  })

  it('reports a storage failure and retries the next edit from committed visits', async () => {
    const history = open('storage-denied')
    await history.visit(target('retained'))
    const failure = vi.spyOn(IDBDatabase.prototype, 'transaction').mockImplementation(() => { throw new Error('unavailable') })
    await history.clear()
    expect(history.source.getSnapshot()).toBe('unavailable')
    failure.mockRestore()
    await history.visit(target('next'))
    expect(history.source.getSnapshot()).toEqual(['next', 'retained'].map(path => expect.objectContaining({ url: target(path).url }) as BrowserVisit))
  })
})
