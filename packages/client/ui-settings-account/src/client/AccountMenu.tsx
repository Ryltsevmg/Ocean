/** Sidebar account launcher and locally authoritative sign-out action. */
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  IconAlarmClockOutlineRegular, Toast, Menu, Tooltip, IconPaperPlaneOutlineMedium, IconSettingsOutlineMedium,
} from '@ocean/ocean-client-ui-primitives'
import type { InjectFace, PropsLocale, PropsRuntime, PropsRenderSlots } from '@ocean/ocean-client-ui-slots'
import type { AccountSectionInjected } from './AccountSection.tsx'
import { SignOutDialog } from './SignOutDialog.tsx'
import { SignInDialog } from './SignInDialog.tsx'
import { LogoutIcon } from './LogoutIcon.tsx'
import { AccountAvatar } from './AccountAvatar.tsx'
import type {} from './account-ui.ts'
import css from './AccountMenu.module.css'

/** Account launcher composed by the settings shell. */
export type AccountMenuProps = PropsRuntime<'settings.launcher'> & PropsRenderSlots<'settings.launcher.notifications'> & PropsLocale<'settings.account'> & InjectFace<AccountSectionInjected>

/** The signed-in label stays empty while the profile loads.
 * @param props - sidebar geometry, settings navigation and account operations.
 * @returns account menu launcher.
 */
export function AccountMenu({
  subscribeSessionExpired, subscribeModelSignInRequired, wide, settingsShortcut, openSettings, openOnboarding, settingsOpen,
  useAccount, useTheme, signOut, hasRunningAccountTasks, refreshAccount, renderSlot,
  showLogin, start, cancel, avatarFailed, t,
}: AccountMenuProps) {
  // The launcher outlives the panel, so a false-to-true edge is one Settings entry:
  // re-renders, section switches and tab switches inside one open must not read again.
  const settingsWasOpen = useRef(false)
  useEffect(() => {
    if (settingsOpen && !settingsWasOpen.current) void refreshAccount()
    settingsWasOpen.current = settingsOpen
  }, [refreshAccount, settingsOpen])
  const account = useAccount(state => state)
  const colorScheme = useTheme(snapshot => snapshot.active.colorScheme)
  const signedIn = account.view?.status === 'credential-stored'
  const [signInNotice, setSignInNotice] = useState(0)
  useEffect(() => subscribeModelSignInRequired?.(() => { setSignInNotice(value => value + 1) }), [subscribeModelSignInRequired])
  const [expiryNotice, setExpiryNotice] = useState(false)
  useEffect(() => subscribeSessionExpired?.(() => { setExpiryNotice(true) }), [subscribeSessionExpired])
  const profile = account.details?.profile
  const label = profile === undefined ? null : profile.status === 'ready'
    ? profile.value.name ?? profile.value.contact ?? t('signedIn') : t('signedIn')
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const [busy, setBusy] = useState(false)
  const [signOutImpact, setSignOutImpact] = useState<boolean | 'unknown'>()
  const requestSignOut = async () => {
    setBusy(true)
    try { setSignOutImpact(await hasRunningAccountTasks()); setOpen(false) }
    catch (_error) { setSignOutImpact('unknown'); setOpen(false) }
    finally { setBusy(false) }
  }
  const openAccount = useCallback(() => { openSettings('account') }, [openSettings])
  return <div className={css.root} data-inset={signedIn && wide}>
    {signInNotice > 0 && <Toast key={signInNotice} text={t('modelSignInRequired')} onDone={() => { setSignInNotice(0) }} />}
    {expiryNotice && <Toast text={t('sessionExpired')} onDone={() => { setExpiryNotice(false) }} />}
    <div className={css.notifications} hidden={!wide}>{renderSlot('settings.launcher.notifications', {
      active: signedIn && !account.desktopOnboardingVisible && !account.onboarding, openAccount,
    })}</div>
    {signedIn
      ? <Menu open={open} side="top" portal autoFocus className={css.anchor}
        anchor={<button ref={trigger} type="button" className={css.trigger} data-collapsed={!wide} data-signed-out={false}
          aria-label={t('menu')} aria-haspopup="menu" aria-expanded={open} onClick={() => { setOpen(value => !value) }}>
          <span className={css.avatar} data-avatar-status={account.avatar?.status}>
            <AccountAvatar avatar={account.avatar} avatarFailed={avatarFailed} />
          </span>
          {wide && <span className={css.label}>{label}</span>}
        </button>}
        items={[
          { id: 'settings', label: t('settings'), icon: <IconSettingsOutlineMedium size={16} />,
            ...(settingsShortcut === undefined ? {} : { shortcut: settingsShortcut }) },
          { id: 'signout', label: t('signOut'), icon: <LogoutIcon />, disabled: busy },
        ]}
        onClose={() => { setOpen(false) }}
        onSelect={(id) => {
          if (id === 'settings') { setOpen(false); trigger.current?.focus(); openSettings() }
          else void requestSignOut()
        }} />
      : <Tooltip disabled={settingsOpen} label={t('settings')} shortcutKeys={settingsShortcut?.keys}>
        <button type="button" className={css.trigger} data-collapsed={!wide} data-signed-out
          aria-label={t('settings')} aria-keyshortcuts={settingsShortcut?.aria} aria-haspopup="dialog"
          aria-expanded={settingsOpen} onClick={() => { openSettings() }}>
          <IconSettingsOutlineMedium size={16} />
          {wide && <span className={css.label}>{t('settings')}</span>}
        </button>
      </Tooltip>}
    {account.loginVisible && !account.onboarding && <SignInDialog account={account} colorScheme={colorScheme}
      start={start} cancel={cancel} t={t}
      close={() => { showLogin(false) }} useApiKey={() => { showLogin(false); openOnboarding('deepseek-official') }} />}
    {signedIn && signOutImpact !== undefined && <SignOutDialog running={signOutImpact} signOut={signOut}
      close={() => { setSignOutImpact(undefined) }} t={t} />}
  </div>
}

/** Open the configured feedback destination from Settings without submitting a report.
 * @param props - Settings dismissal, localized copy and configured feedback action.
 * @returns The settings navigation action.
 */
export function FeedbackSettingsAction({ close, contactUs, t }: PropsRuntime<'settings.navigation'>
  & PropsLocale<'settings.account'> & Pick<AccountSectionInjected, 'contactUs'>) {
  return <button type="button" className={css.feedbackNavigation} onClick={() => { close(); contactUs() }}>
    <IconPaperPlaneOutlineMedium size={16} />
    <span>{t('contactUs')}</span>
  </button>
}

async function phonePush(value: 'status' | PushSubscription | null): Promise<Response> {
  return fetch('/connect/phone-push', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(value), redirect: 'error',
  })
}

function PhoneNotifications({ t }: PropsLocale<'settings.account'>) {
  const [state, setState] = useState<{ key: string; enabled: boolean }>()
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return
    let disposed = false
    void phonePush('status').then(async (response) => {
      if (!response.ok) return
      const data: unknown = await response.json()
      if (!disposed && data && typeof data === 'object' && 'key' in data && typeof data.key === 'string'
        && 'enabled' in data && typeof data.enabled === 'boolean') setState({ key: data.key, enabled: data.enabled })
    }).catch(() => { /* Hosts without Relay offer no push control. */ })
    return () => { disposed = true }
  }, [])
  if (!state) return null
  const toggle = async (): Promise<void> => {
    setBusy(true)
    setFailed(false)
    try {
      if (!state.enabled && await Notification.requestPermission() !== 'granted') { setFailed(true); return }
      const registration = await navigator.serviceWorker.register('/connect/phone-worker.js')
      const previous = await registration.pushManager.getSubscription()
      if (state.enabled) {
        if (!(await phonePush(null)).ok) { setFailed(true); return }
        setState({ ...state, enabled: false })
        await previous?.unsubscribe()
      } else {
        const worker = registration.installing
        if (worker) await new Promise<void>((resolve, reject) => {
          const check = (): void => {
            if (worker.state !== 'activated' && worker.state !== 'redundant') return
            worker.removeEventListener('statechange', check)
            if (worker.state === 'activated') resolve()
            else reject(new Error('Phone worker unavailable'))
          }
          worker.addEventListener('statechange', check)
          check()
        })
        await previous?.unsubscribe()
        const target = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: state.key })
        if (!(await phonePush(target)).ok) { await target.unsubscribe(); setFailed(true); return }
        setState({ ...state, enabled: true })
      }
    } catch (_error) {
      setFailed(true)
    } finally { setBusy(false) }
  }
  return <>
    <button type="button" className={css.trigger} data-signed-out disabled={busy} onClick={() => { void toggle() }}>
      <IconAlarmClockOutlineRegular size={16} />
      <span className={css.label}>{state.enabled ? t('pushDisable') : t('pushEnable')}</span>
    </button>
    {failed && <Toast text={t('pushFailed')} onDone={() => { setFailed(false) }} />}
  </>
}

/**
 * @param props - Sidebar width, locale, and the current device sign-out operation.
 * @returns A sidebar action that confirms ending the shared browser login.
 */
export function DeviceDisconnectButton({ wide, t, endDeviceSession }: PropsRuntime<'sidebar.footer.action'>
  & PropsLocale<'settings.account'> & { endDeviceSession: () => Promise<void> }) {
  const [confirm, setConfirm] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  return <div className={css.root}>
    {wide && <PhoneNotifications t={t} />}
    <button ref={trigger} type="button" className={css.trigger} data-collapsed={!wide} data-signed-out
      aria-label={t('deviceSignOut')} aria-haspopup="dialog" onClick={() => { setConfirm(true) }}>
      <LogoutIcon />
      {wide && <span className={css.label}>{t('deviceSignOut')}</span>}
    </button>
    {confirm && <SignOutDialog running={false} device signOut={endDeviceSession}
      close={() => { setConfirm(false); trigger.current?.focus() }} t={t} />}
  </div>
}
