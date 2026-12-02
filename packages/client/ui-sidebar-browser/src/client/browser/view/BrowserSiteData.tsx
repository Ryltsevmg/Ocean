/** Explicit workspace-wide deletion of local browser cookies, cache and site storage. */
import { useState, type ReactNode } from 'react'
import { Button } from '@ocean/ocean-client-ui-primitives'
import type { BrowserProfileProps } from './BrowserPasswords.tsx'
import css from './BrowserProfile.module.css'

/** @param props - confirmed local profile operation and locale. @returns site-data confirmation. */
export function BrowserSiteData({ run, t }: BrowserProfileProps): ReactNode {
  const [status, setStatus] = useState<'ready' | 'busy' | 'cleared' | 'failed'>('ready')
  const clear = async (): Promise<void> => {
    setStatus('busy')
    const result = await run({ action: 'clear-site-data' })
    setStatus(result.status === 'ok' ? 'cleared' : 'failed')
  }
  return <section className={css.panel} aria-busy={status === 'busy'}>
    <p className={css.note}>{t('siteData.hint')}</p>
    {status !== 'cleared' && <Button variant="outline" size="sm" disabled={status === 'busy'}
      onClick={() => { void clear() }}>{t('siteData.clear')}</Button>}
    {status === 'cleared' && <p className={css.note} role="status">{t('siteData.cleared')}</p>}
    {status === 'failed' && <p className={css.note} role="alert">{t('passwords.failed')}</p>}
  </section>
}
