/** Header action that opens a side chat for the current Session and lists the ones it already has. */
import { useMemo, useState } from 'react'
import { IconNewChatOutlineRegular, Menu, StateDot } from '@ocean/ocean-client-ui-primitives'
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

/**
 * Render the new-side-chat action and, once the Session has side chats, the
 * list that reopens one.
 * @param props - session identity, owner actions, and localized copy.
 * @returns the header actions.
 */
export function SideChatHeaderAction({ sessionId, open, openChat, useSessions, t }: PropsRuntime<'conversation.session.header.actions'>
  & PropsLocale<typeof NS> & SideChatHeaderInjected) {
  const list = useSessions(state => state)
  const [openList, setOpenList] = useState(false)
  const sideChats = useMemo(
    () => Object.values(list.byId).filter(row => row.origin === 'side-chat' && row.parentId === sessionId),
    [list, sessionId],
  )
  return <>
    <button type="button" className={css.headerAction} aria-label={t('header.sideChat')}
      onClick={() => {
        const selection = globalThis.getSelection()?.toString().trim() ?? ''
        void open(sessionId, selection === '' ? undefined : selection)
      }}>
      <IconNewChatOutlineRegular size={15} />
      <span>{t('header.sideChat')}</span>
    </button>
    {sideChats.length === 0 ? null : <Menu
      open={openList}
      onClose={() => { setOpenList(false) }}
      portal
      align="end"
      items={sideChats.map(row => ({
        id: row.id,
        label: row.displayTitle,
        icon: <StateDot state={row.running ? 'ongoing' : 'idle'} size={10} />,
      }))}
      onSelect={(id) => {
        setOpenList(false)
        openChat(sessionId, id as SessionId)
      }}
      anchor={<button type="button" className={css.headerAction} aria-label={t('header.sideChats', { count: String(sideChats.length) })}
        aria-expanded={openList}
        onClick={() => { setOpenList(value => !value) }}>
        <span>{t('header.sideChats', { count: String(sideChats.length) })}</span>
      </button>}
    />}
  </>
}
