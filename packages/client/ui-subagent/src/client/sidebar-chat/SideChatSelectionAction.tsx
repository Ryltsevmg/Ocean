/** Selection-surface action that opens a side chat carrying the selected text. */
import { IconNewChatOutlineRegular } from '@ocean/ocean-client-ui-primitives'
import type { PropsLocale, PropsRuntime } from '@ocean/ocean-client-ui-slots'
import type { SessionId } from '@ocean/ocean-session/types'
import type { NS } from '../locales.ts'
import css from './SidebarChat.module.css'

/** The opener shared with the header action: fork the Session and carry the quote. */
export interface SideChatSelectionInjected {
  open: (parent: SessionId, quote: string | undefined) => Promise<void>
}

/**
 * Offer the selected text as the first message draft of a new side chat.
 * @param props - the selection surface, the Session, the opener, and localized copy.
 * @returns one action button.
 */
export function SideChatSelectionAction({ sessionId, readText, dismiss, clearSelection, open, t }: PropsRuntime<'conversation.chat.text-interaction'>
  & PropsLocale<typeof NS> & SideChatSelectionInjected) {
  return <button type="button" className={css.headerAction} data-side-chat-selection=""
    onClick={() => {
      const quote = readText()?.trim()
      clearSelection()
      dismiss()
      void open(sessionId, quote === undefined || quote === '' ? undefined : quote)
    }}>
    <IconNewChatOutlineRegular size={15} />
    <span>{t('header.askInSideChat')}</span>
  </button>
}
