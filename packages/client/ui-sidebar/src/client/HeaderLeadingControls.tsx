/** Window-chrome controls for the fully hidden sidebar (frame shell.leading seat). */
import {
  IconClockOutlineRegular, IconFlatListOutlineRegular, IconNewChatOutlineRegular, IconPanelLeftOutlineRegular, Tooltip,
} from '@ocean/ocean-client-ui-primitives'
import type { InjectFace, PropsLocale, PropsRuntime } from '@ocean/ocean-client-ui-slots'
// Type-only: pulls the frame's shell.leading slot declaration.
import type {} from '@ocean/ocean-client-ui-layout/client'
import type { SidebarRootInjected } from './contract/slots.ts'
import css from './HeaderLeadingControls.module.css'

/** Full props of the shell.leading occupant. */
export type HeaderLeadingControlsProps =
  PropsRuntime<'shell.leading'>
  & InjectFace<SidebarRootInjected>
  & PropsLocale<'sidebar'>

/**
 * Sidebar-open and New Session controls in the frame's window-chrome seat.
 * The frame mounts this seat for hidden sidebars and owns its placement.
 * Web shows only the sidebar opener; Desktop also retains New Session.
 * @param props - Injected sidebar actions, the global access Hook, and the sidebar locale seat.
 * @returns the sidebar toggle, plus New Session on Desktop while access allows `session/create`.
 */
export function HeaderLeadingControls({
  toggleSidebar, startSession, trackEntryClick, useRemoteAccess, useShortcuts, t,
}: HeaderLeadingControlsProps) {
  // A page whose access snapshot excludes starting a Session keeps only the sidebar toggle here.
  const canStartSession = useRemoteAccess('session/create')
  const desktop = document.documentElement.hasAttribute('data-platform')
  const shortcut = useShortcuts(rows => rows.find(row => row.id === 'sidebar.left.toggle'))
  const newShortcut = useShortcuts(rows => rows.find(row => row.id === 'session.new'))
  return (
    <div className={css.controls}>
      <Tooltip label={t('toggle.open')} shortcutKeys={shortcut?.keys} delayMs={500}>
        <button
          data-sidebar-opener
          type="button"
          className={css.iconButton}
          aria-label={t('toggle.open')}
          aria-keyshortcuts={shortcut?.aria}
          onClick={() => { toggleSidebar() }}
        >
          <IconPanelLeftOutlineRegular size={16} />
        </button>
      </Tooltip>
      {desktop && canStartSession && (
        <Tooltip label={t('session.new.label')} shortcutKeys={newShortcut?.keys} delayMs={500}>
          <button
            type="button"
            className={css.iconButton}
            aria-label={t('session.new.label')}
            aria-keyshortcuts={newShortcut?.aria}
            onClick={() => {
              trackEntryClick({ menu_name: 'new_session', position: 'titlebar' })
              startSession()
            }}
          >
            <IconNewChatOutlineRegular size={16} />
          </button>
        </Tooltip>
      )}
    </div>
  )
}

type PhoneProps = PropsRuntime<'shell.bottom'> & InjectFace<SidebarRootInjected> & PropsLocale<'sidebar'>
  & { showChat: () => void }

/**
 * @param props - Shared sidebar actions and the current panel selection.
 * @returns Phone navigation when the browser uses touch input.
 */
export function PhoneNavigation({
  usePanels, usePanelInfo, useRemoteAccess, toggleSidebar, startSession, selectPanel, showChat, t,
}: PhoneProps) {
  const schedule = usePanels(rows => rows.find(row => row.id === 'schedules'))
  const active = usePanelInfo(info => info.activePanelId)
  const canStart = useRemoteAccess('session/create')
  if (!window.matchMedia('(pointer: coarse)').matches || document.documentElement.hasAttribute('data-platform')) return null
  return (
    <nav className={css.phone} aria-label={t('navigation.label')}>
      <button type="button" aria-current={active === null ? 'page' : undefined} onClick={active === null ? toggleSidebar : showChat}>
        <IconFlatListOutlineRegular size={20} />
        {t('phone.chats')}
      </button>
      {canStart && <button type="button" onClick={() => { startSession() }}>
        <IconNewChatOutlineRegular size={20} />
        {t('session.new.label')}
      </button>}
      {schedule && <button type="button" aria-current={active === schedule.id ? 'page' : undefined}
        onClick={() => { selectPanel(schedule.id) }}>
        <IconClockOutlineRegular size={20} />
        {t('phone.tasks')}
      </button>}
    </nav>
  )
}
