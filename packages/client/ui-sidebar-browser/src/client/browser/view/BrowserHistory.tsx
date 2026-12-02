/** Session-local visits available to reopen in the current tab. */
import { useMemo, useState } from 'react'
import { Button, Input } from '@ocean/ocean-client-ui-primitives'
import type { PropsLocale } from '@ocean/ocean-client-ui-slots'
import type { BrowserVisits } from '../BrowserVisitHistory.ts'
import css from './Browser.module.css'

/**
 * Show recent addresses and clear the list after an explicit confirmation.
 * @param props - stored visits, navigation actions and localized labels.
 * @returns the searchable list or its empty state.
 */
export function BrowserHistory({ visits, t, onOpen, onClear }: PropsLocale<'sidebarBrowser'> & {
  readonly visits: BrowserVisits
  readonly onOpen: (url: string) => void
  readonly onClear: () => void
}) {
  const [query, setQuery] = useState('')
  const [confirming, setConfirming] = useState(false)
  const locale = t('history.locale')
  const formatTime = useMemo(() => new Intl.DateTimeFormat(locale, { dateStyle: 'short', timeStyle: 'short' }), [locale])
  if (visits === 'unavailable') return <p className={css.historyMessage} role="alert">{t('history.unavailable')}</p>
  if (visits.length === 0) return <p className={css.historyMessage} role="status">{t('history.empty')}</p>
  const needle = query.trim().toLowerCase()
  const matches = visits.filter(visit => visit.url.toLowerCase().includes(needle))
  return <>
    <div className={css.historyControls}>
      <Input type="search" className={css.historySearch as string} aria-label={t('history.search')} placeholder={t('history.search')}
        value={query} onChange={(event) => { setQuery(event.currentTarget.value) }} />
      <Button size="sm" variant="outline" onClick={() => { setConfirming(true) }}>{t('history.clear')}</Button>
    </div>
    {confirming && <div className={css.historyControls}>
      <span className={css.historyMessage}>{t('history.confirm')}</span>
      <Button size="sm" variant="outline" onClick={() => { setConfirming(false) }}>{t('cancel')}</Button>
      <Button size="sm" variant="primary" onClick={() => { setConfirming(false); setQuery(''); onClear() }}>{t('delete')}</Button>
    </div>}
    {matches.length === 0 ? <p className={css.historyMessage} role="status">{t('history.noMatches')}</p> :
      <ul className={css.historyList}>{matches.map(({ url, time }) => <li key={url}>
        <button type="button" className={css.visit} onClick={() => { onOpen(url) }}>
          <span>{url}</span>
          <time dateTime={new Date(time).toISOString()}>{formatTime.format(time)}</time>
        </button>
      </li>)}</ul>}
  </>
}
