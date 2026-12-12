/** Desktop profiles are pinned for the window lifetime, including guest leases and visit history. */
import { useEffect, useState, type ReactNode } from 'react'
import type { PropsLocale, PropsRuntime } from '@ocean/ocean-client-ui-slots'
import { Button, Input } from '@ocean/ocean-client-ui-primitives'
import type { DesktopBrowserBridge, DesktopBrowserProfileRequest, DesktopBrowserProfileResult } from '../../../types.ts'
import css from './BrowserProfile.module.css'

const storage = 'ocean.browser.profiles.v1'
interface Profiles { selected: string; names: string[] }

function profileNames(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(name => typeof name === 'string' && name.length > 0 && name.length <= 64)
}

/** @returns Validated preference, falling back to isolated projects if storage is inaccessible. */
export function browserProfiles(): Profiles {
  try {
    const raw = localStorage.getItem(storage)
    if (raw === null) return { selected: 'profile:default', names: [] }
    const value: unknown = JSON.parse(raw)
    if (value && typeof value === 'object' && 'names' in value && 'selected' in value
      && profileNames(value.names)
      && typeof value.selected === 'string' && ['project', 'profile:default', ...value.names.map(name => 'profile:user:' + name)].includes(value.selected)) {
      return { names: value.names, selected: value.selected }
    }
  } catch (_error) {
    // Do not share an existing project's credentials if its preference cannot be recovered.
  }
  return { selected: 'project', names: [] }
}

type Props = PropsRuntime<'settings.section'> & PropsLocale<'sidebarBrowser'>
type Success = Extract<DesktopBrowserProfileResult, { status: 'ok' }>

/** @param props - Desktop bridge and profile selection at window startup. @returns Profile and site controls. */
export function BrowserSettings({ t, desktop, active, projects }: Props & {
  desktop: DesktopBrowserBridge
  active: string
  projects: readonly string[]
}): ReactNode {
  const [profiles, setProfiles] = useState(browserProfiles)
  const [name, setName] = useState('')
  const [project, setProject] = useState(projects[0])
  const [failed, setFailed] = useState(false)
  const select = (selected: string, names = profiles.names): void => {
    try {
      localStorage.setItem(storage, JSON.stringify({ selected, names }))
      setProfiles({ selected, names })
      setName('')
      setFailed(false)
    } catch { setFailed(true) }
  }
  const choices: [string, string][] = [['profile:default', t('profile.shared')], ['project', t('profile.project')],
    ...profiles.names.map((item): [string, string] => ['profile:user:' + item, item])]
  const scope = active === 'project' ? project && 'cwd:' + project : active
  return <section className={css.panel}>
    <h2>{t('type.label')}</h2>
    <div className={css.row}>{choices.map(([key, label]) => <Button key={key} size="sm"
      variant={profiles.selected === key ? 'primary' : 'outline'} onClick={() => { select(key) }}>{label}</Button>)}</div>
    <div className={css.row}>
      <Input maxLength={64} value={name} aria-label={t('profile.new')} placeholder={t('profile.new')}
        onChange={(event) => { setName(event.currentTarget.value) }} />
      <Button size="sm" variant="outline" disabled={!name.trim() || choices.some(([, label]) => label === name.trim())}
        onClick={() => { select('profile:user:' + name.trim(), [...profiles.names, name.trim()]) }}>{t('profile.add')}</Button>
    </div>
    {failed && <p role="alert">{t('passwords.failed')}</p>}
    {active !== profiles.selected ? <Button variant="primary" size="sm" onClick={() => { location.reload() }}>{t('profile.reload')}</Button> : <>
      {active === 'project' && <div className={css.row}>{projects.map(path => <Button key={path} size="sm"
        variant={path === project ? 'primary' : 'outline'} onClick={() => { setProject(path) }}>{path}</Button>)}</div>}
      {scope && <ProfileData key={scope} scope={scope} desktop={desktop} t={t} />}
    </>}
  </section>
}

function ProfileData({ desktop, scope, t }: PropsLocale<'sidebarBrowser'> & { desktop: DesktopBrowserBridge; scope: string }) {
  const [data, setData] = useState<Success>({ status: 'ok' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<Exclude<DesktopBrowserProfileResult['status'], 'ok'>>()
  const [confirm, setConfirm] = useState<string>()
  const [filter, setFilter] = useState('')
  const matches = (value: string): boolean => value.toLowerCase().includes(filter.trim().toLowerCase())
  const run = async (request: DesktopBrowserProfileRequest): Promise<void> => {
    setBusy(true)
    setError(undefined)
    setConfirm(undefined)
    try {
      const { lease } = await desktop.acquire(scope)
      try {
        const result = await desktop.runProfile(lease, request)
        if (result.status !== 'ok') {
          if (request.action !== 'manage' || request.operation !== 'import' || result.status !== 'changed') setError(result.status)
          return
        }
        setData(previous => ({ ...previous, ...result }))
        if (request.action === 'forget-site') {
          const refreshed = await desktop.runProfile(lease, { action: 'manage', operation: 'sites' })
          if (refreshed.status === 'ok') setData(previous => ({ ...previous, ...refreshed }))
          else setError(refreshed.status)
        }
      } finally { await desktop.release(lease) }
    } catch { setError('failed') } finally { setBusy(false) }
  }
  useEffect(() => { void run({ action: 'manage', operation: 'sites' }) }, [scope])
  const remove = (id: string, request: DesktopBrowserProfileRequest) => <Button size="sm" variant="outline" disabled={busy}
    onClick={() => { if (confirm === id) void run(request); else setConfirm(id) }}>{t(confirm === id ? 'passwords.confirm' : 'delete')}</Button>
  return <>
    {data.blocked !== undefined && <Button variant="outline" size="sm" disabled={busy}
      onClick={() => { void run({ action: 'manage', operation: data.blocked ? 'allow' : 'block' }) }}>
      {t(data.blocked ? 'profile.allow' : 'profile.block')}</Button>}
    <strong>{t('menu.passwords')}</strong>
    <div className={css.row}>
      <Button size="sm" variant="outline" disabled={busy} onClick={() => { void run({ action: 'manage', operation: 'vault' }) }}>{t('profile.show')}</Button>
      <Button size="sm" variant="outline" disabled={busy} onClick={() => { void run({ action: 'manage', operation: 'import' }) }}>{t('profile.import')}</Button>
      {data.imported !== undefined && <span role="status">{t('profile.added')} {data.imported}</span>}
    </div>
    {error && <p role="alert">{t(`passwords.${error}`)}</p>}
    <Input type="search" aria-label={t('profile.search')} placeholder={t('profile.search')} value={filter}
      onChange={(event) => { setFilter(event.currentTarget.value) }} />
    {data.logins?.length === 0 && <span>{t('passwords.empty')}</span>}
    {data.logins?.filter(item => matches(item.origin + ' ' + item.username)).map((item) => {
      const id = JSON.stringify([item.origin, item.username])
      return <div className={css.row} key={id}><span className={css.name}>{item.origin} · {item.username || t('passwords.unnamed')}</span>
        {remove(id, { action: 'forget-account', ...item })}</div>
    })}
    {!!data.activity?.length && <div className={css.row}><strong>{t('profile.activity')}</strong>
      {remove('activity', { action: 'manage', operation: 'clear-log' })}</div>}
    {data.activity?.filter(item => matches(item.origin)).map(({ origin, action, time }, index) =>
      <span key={index}>{new Date(time).toLocaleString(t('history.locale'))} · {origin} · {t(action === 'fill-login' ? 'passwords.filled' :
        action === 'save-login' ? 'passwords.saved' : 'passwords.removed')}</span>)}
    <strong>{t('menu.siteData')} · {data.sites?.length ?? 0}</strong>
    <p className={css.note}>{t('profile.warning')}</p>
    {data.sites?.filter(matches).map(domain => <div key={domain} className={css.row}><span className={css.name}>{domain}</span>
      {remove('site:' + domain, { action: 'forget-site', domain })}</div>)}
  </>
}
