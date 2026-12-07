// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import type { TabId } from '@ocean/ocean-client-ui-dockkit'
import { BrowserNavigation } from '../src/client/browser/BrowserNavigation.ts'
import { createBrowserStore } from '../src/client/browser/store.ts'

const TAB = 'browser-tab' as TabId

describe('Browser persistence store', () => {
  it('restores tab checkpoints written before the visit journal existed', () => {
    const key = 'history-upgrade'
    const saved = new BrowserNavigation()
    saved.navigate({ kind: 'https', url: 'https://saved.test/', title: 'saved' })
    localStorage.setItem(`dsh.sidebar-browser.v1.${key}`, JSON.stringify({ byTab: { [TAB]: saved.snapshot } }))
    const store = createBrowserStore().create(key)
    expect(BrowserNavigation.current(store.getSnapshot().byTab[TAB])?.url).toBe('https://saved.test/')
    store.clearPersisted()
  })

  it('replaces snapshots and forgets only the closed tab', () => {
    const store = createBrowserStore().create()
    const first = new BrowserNavigation()
    first.navigate({ kind: 'https', url: 'https://example.test/', title: 'example.test' })
    store.actions.replace(TAB, first.snapshot)
    const other = 'other-tab' as TabId
    store.actions.replace(other, BrowserNavigation.empty())
    expect(BrowserNavigation.current(store.getSnapshot().byTab[TAB])?.url).toBe('https://example.test/')
    store.actions.forget(TAB)
    expect(store.getSnapshot().byTab[TAB]).toBeUndefined()
    expect(store.getSnapshot().byTab[other]).toBeDefined()
  })
})
