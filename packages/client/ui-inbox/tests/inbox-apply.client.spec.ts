// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { SessionId } from '@ocean/ocean-session/types'
import { apply, inject, NS, PANEL_ID } from '../src/client/index.ts'
import { apply as hostApply } from '../src/index.ts'
import { InboxIcon } from '../src/client/InboxIcon.tsx'
import { InboxPage } from '../src/client/InboxPage.tsx'

interface Entry {
  name: string
  id?: string
  key?: string
  order?: number
  locale: string
  label?: () => string
  inject?: () => { open: (sessionId: SessionId) => void }
  component: unknown
}

async function mount() {
  const ctx = new Context()
  const entries: Entry[] = []
  const openSession = vi.fn()
  ctx.provide('slots', {
    inject: (_name: string, register: () => () => void) => register(),
    register: (options: Omit<Entry, 'component'>, component: unknown) => {
      entries.push({ ...options, component })
      return () => { entries.splice(entries.findIndex(entry => entry.component === component), 1) }
    },
  } as never)
  ctx.provide('locale', {
    register: () => () => {},
    bind: () => (key: string) => key,
  } as never)
  ctx.provide('sessions', { list: { getSnapshot: () => ({ ids: [], byId: {}, phase: 'ready', projectionsBySession: {} }) } } as never)
  ctx.provide('uiSession', { sessionStatus: { getSnapshot: () => new Map() } } as never)
  ctx.provide('uiWorkspace', { openSession } as never)
  apply(ctx)
  return { ctx, entries, openSession }
}

describe('inbox plugin registration', () => {
  it('registers the main page and its sidebar entry with the inbox dictionary', async () => {
    expect(hostApply).not.toThrow()
    const h = await mount()
    try {
      expect(inject).toEqual(['slots', 'sessions', 'uiSession', 'uiWorkspace', 'locale'])
      const main = h.entries.find(entry => entry.name === 'main')!
      expect(main).toMatchObject({ key: PANEL_ID, locale: NS })
      expect(main.component).toBe(InboxPage)
      const mainFace = main.inject!()
      mainFace.open('session' as SessionId)
      expect(h.openSession).toHaveBeenCalledWith('session')

      const panel = h.entries.find(entry => entry.name === 'sidebar.panellist')!
      expect(panel).toMatchObject({ id: PANEL_ID, order: 5, locale: NS })
      expect(panel.component).toBe(InboxIcon)
      expect(panel.label!()).toBe('panel')
    } finally {
      await h.ctx.fiber.dispose()
    }
  })
})
