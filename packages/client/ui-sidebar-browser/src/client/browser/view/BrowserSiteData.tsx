/** Explicit workspace-wide deletion of local browser cookies, cache and site storage. */
import { useState, type ReactNode } from 'react'
import { Button } from '@ocean/ocean-client-ui-primitives'
import type { BrowserProfileProps } from './BrowserPasswords.tsx'
import css from './BrowserProfile.module.css'

/** @param props - confirmed local profile operation and locale. @returns site-data confirmation. */
export function BrowserSiteData({ run, t }: BrowserProfileProps): ReactNode {
  const [status, setStatus] = useState<'ready' | 'busy' | 'ok' | 'changed' | 'failed'>('ready')
  const clear = async (): Promise<void> => {
    setStatus('busy')
    const result = await run({ action: 'clear-site-data' })
    setStatus(result.status === 'ok' || result.status === 'changed' ? result.status : 'failed')
  }
  return <section className={css.panel} aria-busy={status === 'busy'}>
    <p className={css.note}>{t('siteData.hint')}</p>
    {status !== 'ok' && <Button variant="outline" size="sm" disabled={status === 'busy'}
      onClick={() => { void clear() }}>{t('siteData.clear')}</Button>}
    {status === 'ok' && <p className={css.note} role="status">{t('siteData.cleared')}</p>}
    {status === 'changed' && <p className={css.note} role="alert">{t('siteData.changed')}</p>}
    {status === 'failed' && <p className={css.note} role="alert">{t('passwords.failed')}</p>}
  </section>
}
