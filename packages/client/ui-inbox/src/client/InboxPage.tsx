/** Cross-session attention inbox with local settled and snoozed state. */
import { useMemo, useState, type ReactNode } from 'react'
import { Button } from '@ocean/ocean-client-ui-primitives'
import type { InjectFace, PropsLocale, PropsRuntime, PropsStore } from '@ocean/ocean-client-ui-slots'
import type { SessionId } from '@ocean/ocean-session/types'
import type {} from '@ocean/ocean-client-ui-layout/client'
import type {} from './locales.ts'
import type { InboxCategory, InboxRow } from './inbox-derive.ts'
import { deriveInboxRows } from './inbox-derive.ts'
import { isSettledSession } from './inbox-state.ts'
import type { createInboxStore } from './inbox-store.ts'
import css from './InboxPage.module.css'

/** One hour in milliseconds; the inbox's only built-in snooze preset. */
const SNOOZE_MS = 60 * 60 * 1_000

/** Actions and navigation supplied by the plugin body. */
export interface InboxInjected {
  /** Focus one Session in the main conversation view. */
  readonly open: (sessionId: SessionId) => void
}

/** Composed props of the root-scoped inbox page. */
export type InboxPageProps = PropsRuntime<'main'>
  & PropsStore<ReturnType<typeof createInboxStore>>
  & InjectFace<InboxInjected>
  & PropsLocale<'inbox'>

type InboxFilter = 'all' | InboxRow['category']

function pendingText(kind: string, t: InboxPageProps['t']): string {
  switch (kind) {
    case 'approval': return t('pending.approval')
    case 'plan-review': return t('pending.planReview')
    case 'question': return t('pending.question')
    default: return t('pending.other')
  }
}

function metaText(row: InboxRow, t: InboxPageProps['t']): string {
  if (row.pending !== undefined) return pendingText(row.pending, t)
  if (row.unread) return t('unread')
  if (row.running) return t('running')
  return t('idle')
}

/**
 * Render attention rows across retained Sessions, grouped by what they need next.
 * @param props - framework Session state, local preferences, actions and copy.
 * @returns the filter tabs and their rows.
 */
export function InboxPage({
  useSessions, useSessionStatus, useStore, actions, open, t,
}: InboxPageProps): ReactNode {
  const sessions = useSessions(snapshot => snapshot)
  const status = useSessionStatus(snapshot => snapshot)
  const local = useStore(state => state.local)
  const [filter, setFilter] = useState<InboxFilter>('needs')
  const rows = useMemo(() => deriveInboxRows(sessions, status, local, Date.now()), [sessions, status, local])
  const visible = rows.filter(row => filter === 'all' || row.category === filter)
  const counts: Readonly<Record<InboxCategory, number>> = {
    needs: rows.filter(row => row.category === 'needs').length,
    working: rows.filter(row => row.category === 'working').length,
    settled: rows.filter(row => row.category === 'settled').length,
  }
  const filters: readonly { id: InboxFilter; label: string; count: number }[] = [
    { id: 'all', label: t('all'), count: rows.length },
    { id: 'needs', label: t('needs'), count: counts.needs },
    { id: 'working', label: t('working'), count: counts.working },
    { id: 'settled', label: t('settled'), count: counts.settled },
  ]
  return <section className={css.root} data-inbox>
    <header className={css.header}>
      <h1 className={css.title}>{t('title')}</h1>
      <p className={css.summary}>{t('summary', { count: rows.length })}</p>
    </header>
    <nav className={css.tabs} aria-label={t('title')}>
      {filters.map(item => <button
        key={item.id}
        type="button"
        className={css.tab}
        aria-pressed={filter === item.id}
        data-inbox-filter={item.id}
        onClick={() => { setFilter(item.id) }}
      >{item.label} <span className={css.count}>{item.count}</span></button>)}
    </nav>
    {visible.length === 0
      ? <p className={css.empty}>{t('empty')}</p>
      : <ul className={css.list}>
        {visible.map(row => <li key={row.id} className={css.row} data-inbox-row={row.id}>
          <button type="button" className={css.rowMain} onClick={() => { open(row.id) }}>
            <span className={css.rowTitle}>{row.title}</span>
            <span className={css.meta}>{metaText(row, t)}</span>
          </button>
          <span className={css.actions}>
            <Button size="sm" variant="ghost" onClick={() => { actions.snooze(row.id, Date.now() + SNOOZE_MS) }}>
              {t('snooze')}
            </Button>
            {row.pending === undefined && (isSettledSession(local, row.id)
              ? <Button size="sm" variant="ghost" onClick={() => { actions.reopen(row.id) }}>{t('reopen')}</Button>
              : <Button size="sm" variant="ghost" onClick={() => { actions.settle(row.id) }}>{t('settle')}</Button>)}
          </span>
        </li>)}
      </ul>}
  </section>
}
