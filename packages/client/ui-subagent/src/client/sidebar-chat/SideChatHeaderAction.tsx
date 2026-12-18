/** Header action that lists a Session's side chats and opens a new one. */
import { useMemo, useState } from 'react'
import { Menu, StateDot } from '@ocean/ocean-client-ui-primitives'
import type { PropsLocale, PropsRuntime } from '@ocean/ocean-client-ui-slots'
import type { SessionId } from '@ocean/ocean-session/types'
import type { NS } from '../locales.ts'
import css from './SidebarChat.module.css'

/** Actions supplied by the side-chat owner. */
export interface SideChatHeaderInjected {
  /** Fork the current Session into a new side chat, carrying the selected text. */
  open: (parent: SessionId, quote: string | undefined) => Promise<void>
  /** Reveal an existing side chat of the current Session in its Sidebar tab. */
  openChat: (parent: SessionId, child: SessionId) => void
}

/** The list row that starts a side chat; no Session carries this id. */
const NEW_SIDE_CHAT = 'new-side-chat'

/**
 * Once the Session has side chats, render the action that lists them with a
 * new side chat first; a Session without side chats renders nothing here and
 * starts one from selected text or `/side`.
 * @param props - session identity, owner actions, and localized copy.
 * @returns the header action, or nothing.
 */
export function SideChatHeaderAction({ sessionId, open, openChat, useSessions, t }: PropsRuntime<'conversation.session.header.actions'>
  & PropsLocale<typeof NS> & SideChatHeaderInjected) {
  const list = useSessions(state => state)
  const [openList, setOpenList] = useState(false)
  const sideChats = useMemo(
    () => Object.values(list.byId).filter(row => row.origin === 'side-chat' && row.parentId === sessionId),
    [list, sessionId],
  )
  if (sideChats.length === 0) return null
  return <Menu
    open={openList}
    onClose={() => { setOpenList(false) }}
    portal
    align="end"
    items={[
      { id: NEW_SIDE_CHAT, label: t('header.sideChat') },
      ...sideChats.map(row => ({
        id: row.id,
        label: row.displayTitle,
        icon: <StateDot state={row.running ? 'ongoing' : 'idle'} size={10} />,
      })),
    ]}
    onSelect={(id) => {
      setOpenList(false)
      if (id === NEW_SIDE_CHAT) void open(sessionId, undefined)
      else openChat(sessionId, id as SessionId)
    }}
    anchor={<button type="button" className={css.headerAction} aria-label={t('header.sideChats', { count: String(sideChats.length) })}
      aria-expanded={openList}
      onClick={() => { setOpenList(value => !value) }}>
      <span>{t('header.sideChats', { count: String(sideChats.length) })}</span>
    </button>}
  />
}
