/** Desktop profiles are pinned for the window lifetime, including guest leases and visit history. */
import { useEffect, useState, type ReactNode } from 'react'
import type { PropsLocale, PropsRenderSlots } from '@ocean/ocean-client-ui-slots'
import { Button, IconChevronRightOutlineMedium, IconGlobeOutlineRegular, IconPlusOutlineMedium, IconSearchOutlineRegular, Input, Switch } from '@ocean/ocean-client-ui-primitives'
import type { DesktopBrowserBridge, DesktopBrowserProfileRequest, DesktopBrowserProfileResult } from '../../../types.ts'
import css from './BrowserSettings.module.css'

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

declare module '@ocean/ocean-client-ui-slots' {
  interface SlotMap {
    /** External browser connections independent of the embedded WebView profile. */
    'settings.browser.control': { kind: 'list'; scope: 'root'; owner: { children?: never } }
  }
}

type Props = PropsLocale<'sidebarBrowser'>
type Success = Extract<DesktopBrowserProfileResult, { status: 'ok' }>

type ControlProps = PropsRenderSlots<'settings.browser.control'>

/** @param props - Window profiles and external connections. @returns Browser settings. */
export function BrowserSettings({ t, desktop, active, projects, renderSlot }: Props & Partial<ControlProps> & {
  desktop: DesktopBrowserBridge
  active: string
  projects: readonly string[]
}): ReactNode {
  const [profiles, setProfiles] = useState(browserProfiles)
  const [creating, setCreating] = useState(false)
  const [name, setName] = useState('')
  const [project, setProject] = useState(projects[0])
  const [failed, setFailed] = useState(false)
  const select = (selected: string, names = profiles.names): void => {
    try {
      localStorage.setItem(storage, JSON.stringify({ selected, names }))
      setProfiles({ selected, names })
      setCreating(false)
      setName('')
      setFailed(false)
    } catch { setFailed(true) }
  }
  const choices: [string, string][] = [['profile:default', t('profile.shared')], ['project', t('profile.project')],
    ...profiles.names.map((item): [string, string] => ['profile:user:' + item, item])]
  const scope = active === 'project' ? project && 'cwd:' + project : active
  const trimmed = name.trim()
  const invalid = !trimmed || choices.some(([, label]) => label === trimmed)
  const choice = ([key, label]: [string, string]) => <button key={key} type="button" className={css.choice}
    aria-pressed={profiles.selected === key} onClick={() => { select(key) }}>{label}</button>
  return <section className={css.panel}>
    <h2>{t('type.label')}</h2>
    {renderSlot?.('settings.browser.control', {})}
    <section>
      <h3>{t('profile.profiles')}</h3>
      <div className={css.card}>
        <div className={css.row}>
          <div className={css.segments}>{choices.slice(0, 2).map(choice)}</div>
          <Button size="sm" icon={!creating && <IconPlusOutlineMedium size={14} />} aria-expanded={creating} onClick={() => {
            setCreating(!creating)
            setName('')
          }}>{creating ? t('profile.cancel') : t('profile.create')}</Button>
        </div>
        {creating && <form className={css.row} onSubmit={(event) => {
          event.preventDefault()
          if (!invalid) select('profile:user:' + trimmed, [...profiles.names, trimmed])
        }}>
          <Input className={css.field ?? ''} maxLength={64} value={name} aria-label={t('profile.new')} placeholder={t('profile.new')}
            onChange={(event) => { setName(event.currentTarget.value) }} />
          <Button type="submit" size="sm" variant="primary" disabled={invalid}>{t('profile.add')}</Button>
        </form>}
        {choices.length > 2 && <div className={css.row}>{choices.slice(2).map(choice)}</div>}
        {active === 'project' && profiles.selected === active && <div className={css.row}>{projects.map(path =>
          <button type="button" className={css.choice} key={path} aria-pressed={path === project}
            onClick={() => { setProject(path) }}>{path}</button>)}</div>}
        {active !== profiles.selected && <div className={css.row}>
          <span className={css.name}>{t('profile.active')}: {choices.find(([key]) => key === active)?.[1]}</span>
          <Button variant="primary" size="sm" onClick={() => { location.reload() }}>{t('profile.reload')}</Button>
        </div>}
        {failed && <p role="alert">{t('passwords.failed')}</p>}
      </div>
    </section>
    {active === profiles.selected && scope && <ProfileData key={scope} scope={scope} desktop={desktop} t={t} />}
  </section>
}

function ProfileData({ desktop, scope, t }: Props & { desktop: DesktopBrowserBridge; scope: string }) {
  const [data, setData] = useState<Success>({ status: 'ok' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<Exclude<DesktopBrowserProfileResult['status'], 'ok'>>()
  const [confirm, setConfirm] = useState<string>()
  const [expanded, setExpanded] = useState<'accounts' | 'activity'>()
  const [filter, setFilter] = useState('')
  const [domainFilter, setDomainFilter] = useState('')
  const matches = (value: string): boolean => value.toLowerCase().includes(filter.trim().toLowerCase())
  const run = async (request: DesktopBrowserProfileRequest, show?: 'accounts' | 'activity'): Promise<void> => {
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
        if (show) setExpanded(show)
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
  const remove = (id: string, request: DesktopBrowserProfileRequest) => <Button size="sm" variant="ghost" disabled={busy}
    onClick={() => { if (confirm === id) void run(request); else setConfirm(id) }}>{t(confirm === id ? 'passwords.confirm' : 'passwords.remove')}</Button>
  const toggle = (section: 'accounts' | 'activity') => <button type="button" className={css.disclosure} disabled={busy}
    aria-expanded={expanded === section} onClick={() => {
      setFilter('')
      setConfirm(undefined)
      if (expanded === section) setExpanded(undefined)
      else void run({ action: 'manage', operation: 'vault' }, section)
    }}>
    {t(section === 'accounts' ? 'profile.accounts' : 'profile.activity')}
    <IconChevronRightOutlineMedium size={16} />
  </button>
  const sites = data.sites?.filter(domain => domain.toLowerCase().includes(domainFilter.trim().toLowerCase()))
  const accounts = data.logins?.filter(item => matches(item.origin + ' ' + item.username))
  const activity = data.activity?.filter(item => matches(item.origin))
  const search = <Input className={css.field ?? ''} icon={<IconSearchOutlineRegular size={16} />} type="search" aria-label={t('profile.search')} placeholder={t('profile.search')}
    value={filter} onChange={(event) => { setFilter(event.currentTarget.value); setConfirm(undefined) }} />
  return <>
    {error && <p role="alert">{t(`passwords.${error}`)}</p>}
    {data.blocked !== undefined && <section>
      <h3>{t('profile.privacy')}</h3>
      <div className={css.card}><div className={css.row}>
        <div className={css.name}>{t('profile.access')}<p>{t('profile.hint')}</p></div>
        <Switch label={t('profile.access')} checked={!data.blocked} disabled={busy}
          onChange={(enabled) => { void run({ action: 'manage', operation: enabled ? 'allow' : 'block' }) }} />
      </div></div>
    </section>}
    <section>
      <h3>{t('menu.passwords')}</h3>
      <div className={css.card}>
        {toggle('accounts')}
        {expanded === 'accounts' && <>
          {search}
          {!accounts?.length && <p>{t(data.logins?.length ? 'profile.noResults' : 'passwords.empty')}</p>}
          {accounts?.map((item) => {
            const id = JSON.stringify([item.origin, item.username])
            return <div className={css.row} key={id}><span className={css.name}>{item.origin} · {item.username || t('passwords.unnamed')}</span>
              {remove(id, { action: 'forget-account', ...item })}</div>
          })}
        </>}
        {toggle('activity')}
        {expanded === 'activity' && <>
          {search}
          {!activity?.length && <p className={css.empty}>{t('profile.noResults')}</p>}
          {activity?.map(({ origin, action, time }, index) => <div className={css.row} key={index}>
            <div className={css.name}>{origin}<p>{new Date(time).toLocaleString(t('history.locale'))}</p></div>
            {t(action === 'fill-login' ? 'passwords.filled' : action === 'save-login' ? 'passwords.saved' : 'passwords.removed')}
          </div>)}
          {!!data.activity?.length && !filter.trim() && <div className={css.row}>{t('profile.activity')}
            {remove('activity', { action: 'manage', operation: 'clear-log' })}</div>}
        </>}
        <div className={css.row}><div className={css.name}>{t('profile.csv')}
          {data.imported !== undefined && <p role="status">{t('profile.added')} {data.imported}</p>}</div>
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => { void run({ action: 'manage', operation: 'import' }) }}>{t('profile.chooseFile')}</Button>
        </div>
      </div>
    </section>
    {sites && <section>
      <h3>{t('profile.sites')} <span>{data.sites?.length}</span></h3>
      <div className={css.card}>
        {!data.sites?.length ? <p className={css.empty}><IconGlobeOutlineRegular size={20} />{t('profile.empty')}</p> : <>
          <Input className={css.field ?? ''} icon={<IconSearchOutlineRegular size={16} />} type="search" aria-label={t('profile.searchSites')} placeholder={t('profile.searchSites')}
            value={domainFilter} onChange={(event) => { setDomainFilter(event.currentTarget.value); setConfirm(undefined) }} />
          <p>{t('profile.warning')}</p>
          {!sites.length && <p className={css.empty}>{t('profile.noResults')}</p>}
          {sites.map(domain => <div key={domain} className={css.row}><span className={css.name}>{domain}</span>
            {remove('site:' + domain, { action: 'forget-site', domain })}</div>)}
        </>}
      </div>
    </section>}
  </>
}
