/** Local controls for the active HTTPS site's saved logins. */
import { useEffect, useState, type ReactNode } from 'react'
import { Button } from '@ocean/ocean-client-ui-primitives'
import type { PropsLocale } from '@ocean/ocean-client-ui-slots'
import type { DesktopBrowserProfileRequest, DesktopBrowserProfileResult } from '../../../types.ts'
import css from './BrowserProfile.module.css'

/** Browser menu actions pinned to the origin currently displayed to the person. */
export interface BrowserProfileProps extends PropsLocale<'sidebarBrowser'> {
  readonly origin: string | undefined
  readonly run: (request: DesktopBrowserProfileRequest) => Promise<DesktopBrowserProfileResult>
}

/** @param props - current private origin and its local profile actions. @returns password manager controls. */
export function BrowserPasswords({ origin, run, t }: BrowserProfileProps): ReactNode {
  const [accounts, setAccounts] = useState<readonly string[]>([])
  const [busy, setBusy] = useState(true)
  const [status, setStatus] = useState<DesktopBrowserProfileResult['status'] | 'saved' | 'filled' | 'removed'>('ok')
  const [confirm, setConfirm] = useState<string>()
  useEffect(() => {
    let active = true
    if (origin) {
      void run({ action: 'list-logins', origin }).then((result) => {
        if (!active) return
        setAccounts(result.status === 'ok' ? result.accounts ?? [] : [])
        setStatus(result.status)
        setBusy(false)
      })
    }
    return () => { active = false }
  }, [origin, run])
  if (!origin) return <p className={css.note}>{t('passwords.open')}</p>
  const act = async (request: DesktopBrowserProfileRequest, success: 'saved' | 'filled' | 'removed'): Promise<void> => {
    setBusy(true)
    setConfirm(undefined)
    const result = await run(request)
    if (result.status === 'ok' && result.accounts) setAccounts(result.accounts)
    setStatus(result.status === 'ok' ? success : result.status)
    setBusy(false)
  }
  return <section className={css.panel} aria-busy={busy}>
    <strong className={css.origin}>{origin}</strong>
    <p className={css.note}>{t('passwords.hint')}</p>
    <Button size="sm" variant="outline" disabled={busy || status === 'unavailable'}
      onClick={() => { void act({ action: 'save-login', origin }, 'saved') }}>{t('passwords.save')}</Button>
    {accounts.map(username => <div key={username} className={css.row}>
      <span className={css.name}>{username || t('passwords.unnamed')}</span>
      <Button size="sm" variant="outline" disabled={busy}
        onClick={() => { void act({ action: 'fill-login', origin, username }, 'filled') }}>{t('passwords.fill')}</Button>
      <Button size="sm" variant="outline" disabled={busy}
        onClick={() => {
          if (confirm === username) void act({ action: 'remove-login', origin, username }, 'removed')
          else setConfirm(username)
        }}>{t(confirm === username ? 'passwords.confirm' : 'passwords.remove')}</Button>
    </div>)}
    {!busy && status === 'ok' && accounts.length === 0 && <p className={css.note}>{t('passwords.empty')}</p>}
    {status !== 'ok' && <p role="status" className={css.note}>{t(`passwords.${status}`)}</p>}
  </section>
}
