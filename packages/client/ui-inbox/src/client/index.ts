/** Attention inbox plugin: root main panel plus its sidebar entry. */
import type { Context } from '@deepseek-ai/cordis'
import type { SessionId } from '@ocean/ocean-session/types'
import type {} from '@ocean/ocean-client-locale/client'
import type {} from '@ocean/ocean-client-ui-slots'
import type {} from '@ocean/ocean-client-ui-renderer/client'
import type {} from '@ocean/ocean-client-ui-layout/client'
import type {} from '@ocean/ocean-client-ui-sidebar/client'
import type {} from '@ocean/ocean-client-ui-session/client'
import type {} from '@ocean/ocean-client-ui-workspace/client'
import { InboxPage } from './InboxPage.tsx'
import { InboxIcon } from './InboxIcon.tsx'
import { createInboxStore } from './inbox-store.ts'
import { de, en, es, fr, ja, pt, ru, zh } from './locales.ts'

/** Locale namespace owned by this plugin. */
export const NS = 'inbox'
/** Stable main-panel identity; the sidebar row selects the same key. */
export const PANEL_ID = 'inbox'

/** Services required by the panel and its navigation. */
export const inject = ['slots', 'sessions', 'uiSession', 'uiWorkspace', 'locale']

/**
 * Register the attention inbox panel and its sidebar entry.
 * @param ctx - Client context with slots, Session state, Workspace navigation, and locale.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en, ja, es, fr, de, ru, pt }), 'ui-inbox: dictionaries')
  const t = ctx.locale.bind(NS)
  const store = createInboxStore()
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main',
    key: PANEL_ID,
    locale: NS,
    store,
    inject: () => ({
      open: (sessionId: SessionId) => { ctx.uiWorkspace.openSession(sessionId) },
    }),
  }, InboxPage))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist',
    id: PANEL_ID,
    order: 5,
    locale: NS,
    label: () => t('panel'),
  }, InboxIcon))
}
