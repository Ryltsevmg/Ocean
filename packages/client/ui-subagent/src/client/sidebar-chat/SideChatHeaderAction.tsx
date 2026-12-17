/** Header action that forks the current Session into a side chat and carries any selected text. */
import { IconNewChatOutlineRegular } from '@ocean/ocean-client-ui-primitives'
import type { PropsLocale, PropsRuntime } from '@ocean/ocean-client-ui-slots'
import type { SessionId } from '@ocean/ocean-session/types'
import type { NS } from '../locales.ts'
import css from './SidebarChat.module.css'

/** Header action supplied by the side-chat owner. */
export interface SideChatHeaderInjected {
  open: (parent: SessionId, quote: string | undefined) => Promise<void>
}

/**
 * Open a side chat for the current Session.
 * @param props - session identity, opener, and localized copy.
 * @returns the header action.
 */
export function SideChatHeaderAction({ sessionId, open, t }: PropsRuntime<'conversation.session.header.actions'> & PropsLocale<typeof NS> & { open: SideChatHeaderInjected['open'] }) {
  return <button type="button" className={css.headerAction} aria-label={t('header.sideChat')}
    onClick={() => {
      const selection = globalThis.getSelection()?.toString().trim() ?? ''
      void open(sessionId, selection === '' ? undefined : selection)
    }}>
    <IconNewChatOutlineRegular size={15} />
    <span>{t('header.sideChat')}</span>
  </button>
}
