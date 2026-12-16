/** General Settings control for device-local thread notifications. */
import type { ObservableSnapshot } from '@ocean/ocean-client-store'
import type { InjectFace, PropsLocale, PropsRuntime } from '@ocean/ocean-client-ui-slots'
import { THREAD_NOTIFICATION_MODES, type ThreadNotificationMode } from './thread-notifications.ts'
import css from './ThreadNotificationsRow.module.css'

/** Device mode and its writer supplied by the Workspace owner. */
export interface ThreadNotificationsRowInjected {
  hooks: { mode: ObservableSnapshot<ThreadNotificationMode> }
  setMode(mode: ThreadNotificationMode): void
}

/**
 * Render the notification-mode selector.
 * @param props - current mode, writer and localized copy.
 * @returns the General Settings row.
 */
export function ThreadNotificationsRow({ useMode, setMode, t }:
  PropsRuntime<'settings.general.item'> & PropsLocale<'workspace'> & InjectFace<ThreadNotificationsRowInjected>) {
  const mode = useMode(value => value)
  return <div className={css.row}>
    <div>
      <div className={css.title}>{t('notifications.title')}</div>
      <div className={css.description}>{t('notifications.description')}</div>
    </div>
    <select className={css.select} aria-label={t('notifications.title')} value={mode}
      onChange={(event) => { setMode(event.target.value as ThreadNotificationMode) }}>
      {THREAD_NOTIFICATION_MODES.map(option => <option key={option} value={option}>{t(`notifications.mode.${option}` as const)}</option>)}
    </select>
  </div>
}
