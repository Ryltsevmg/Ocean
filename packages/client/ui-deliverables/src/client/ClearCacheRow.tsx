/** General Settings control that removes the browser turn-diff cache. */
import { useState } from 'react'
import { Button } from '@ocean/ocean-client-ui-primitives'
import type { InjectFace, PropsLocale, PropsRuntime } from '@ocean/ocean-client-ui-slots'
import type { NS } from './locales.ts'
import css from './ClearCacheRow.module.css'

/** Cache-clearing action supplied by the deliverables owner. */
export interface ClearCacheRowInjected {
  clear: () => void
}

/**
 * Render the cached-review cleanup row.
 * @param props - clear action and localized copy.
 * @returns the General Settings row.
 */
export function ClearCacheRow({ clear, t }: PropsRuntime<'settings.general.item'> & PropsLocale<typeof NS> & InjectFace<ClearCacheRowInjected>) {
  const [cleared, setCleared] = useState(false)
  return <div className={css.row}>
    <div>
      <div className={css.title}>{t('review.clearCache')}</div>
      <div className={css.description}>{t('review.clearCacheDescription')}</div>
      {cleared && <div role="status" className={css.status}>{t('review.cacheCleared')}</div>}
    </div>
    <Button size="sm" variant="outline" onClick={() => { clear(); setCleared(true) }}>{t('review.clearCache')}</Button>
  </div>
}
