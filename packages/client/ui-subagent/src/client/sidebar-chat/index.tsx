/** Right-Sidebar presentation of an existing subagent Conversation. */
import { useEffect, useState } from 'react'
import { IconNewChatOutlineRegular } from '@ocean/ocean-client-ui-primitives'
import type { Context } from '@deepseek-ai/cordis'
import type {
  ISessions, SessionReference,
} from '@ocean/ocean-api-session-controller/client'
import type { ResourceProvider } from '@ocean/ocean-client-resources/client'
import type {} from '@ocean/ocean-client-ui-commands/client'
import type { ConversationViewsProps } from '@ocean/ocean-client-ui-conversation/client'
import type { SidebarRightTabDefinition } from '@ocean/ocean-client-ui-sidebar-right/client'
import type {
  InjectFace, PropsLocale, PropsRenderFactories, PropsRenderSlots, PropsRuntime, TranslateNS,
} from '@ocean/ocean-client-ui-slots'
import type { SessionId } from '@ocean/ocean-session/types'
import { SUBAGENT_CHAT_ADDRESS, subagentChatAddress } from '@ocean/ocean-subagent/client'
import type { SubagentAddress } from '@ocean/ocean-subagent/client'
import { NS } from '../locales.ts'
import { SideChatHeaderAction, type SideChatHeaderInjected } from './SideChatHeaderAction.tsx'
import { SideChatSelectionAction } from './SideChatSelectionAction.tsx'
import { setPendingQuote, takePendingQuote } from './pending-quote.ts'
import css from './SidebarChat.module.css'

/** Stable implementation identity for the Sidebar tab body. */
export const SUBAGENT_CHAT_ID = '@ocean/ocean-client-ui-subagent'

/** Keyed text-interaction identity: the gesture handler and its selection surface share it. */
export const SIDE_CHAT_INTERACTION = '@ocean/ocean-client-ui-subagent/side-chat'

/** Value retained by one live chat resource occurrence. */
export interface SubagentChatResource {
  readonly address: SubagentAddress
  readonly reference: SessionReference
}

declare module '@ocean/ocean-api-session-controller/client' {
  interface SessionReferenceSourceMap {
    sidebarChat: unknown
  }
}

declare module '@ocean/ocean-client-ui-slots' {
  interface ResourceProtocolMap {
    subagentchat: SubagentChatResource
    forkchat: { readonly reference: SessionReference }
  }

  interface SlotMap {
    /** Session-scoped Conversation occurrence hosted by one Sidebar chat tab. */
    'sidebar.chat.conversation': { kind: 'single'; scope: 'session' }
  }
}

// The address builder is owned by the subagent data layer; re-exported so the
// chat resource protocol keeps one public vocabulary here.
export { SUBAGENT_CHAT_ADDRESS, subagentChatAddress }

/**
 * Parse one canonical Sidebar chat resource address.
 * @param value - possible chat resource address.
 * @returns the encoded direct-parent address, or undefined for another or malformed resource.
 */
export function parseSubagentChatAddress(value: string): SubagentAddress | undefined {
  let url: URL
  try {
    url = new URL(value)
  } catch (_invalidUrl) {
    return undefined
  }
  if (url.protocol !== 'dsh-resource:' || url.hostname.toLowerCase() !== 'subagentchat') return undefined
  const parts = url.pathname.split('/').filter(Boolean)
  if (parts.length !== 2 || parts[0] !== 'session') return undefined
  const parentSessionId = url.searchParams.get('parent')
  const mode = url.searchParams.get('mode')
  if (parentSessionId === null || parentSessionId === '' || (mode !== 'one-shot' && mode !== 'continuable' && mode !== 'unknown')) {
    return undefined
  }
  try {
    const childSessionId = decodeURIComponent(parts[1] as string)
    return {
      parentSessionId: parentSessionId as SessionId,
      childSessionId: childSessionId as SessionId,
      mode,
    }
  } catch (_invalidEncoding) {
    return undefined
  }
}

function waitForAbort(signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve()
  return new Promise((resolve) => {
    signal.addEventListener('abort', () => { resolve() }, { once: true })
  })
}

function isAbortRequested(signal: AbortSignal): boolean {
  return signal.aborted
}

function subagentChatResourceProvider(sessions: ISessions): ResourceProvider<'subagentchat'> {
  return {
    protocol: 'subagentchat',
    async *open(resourceAddress, { signal }) {
      const address = parseSubagentChatAddress(resourceAddress)
      if (address === undefined) throw new Error(`ui-subagent: invalid chat resource address "${resourceAddress}"`)
      if (isAbortRequested(signal)) return
      const reference = sessions.retain(address, { source: 'sidebarChat', signal })
      try {
        yield { ok: true, value: { address, reference } }
        await waitForAbort(signal)
      } finally {
        reference.release()
      }
    },
  }
}

/** Fixed Chat selection used by an embedded Conversation occurrence. */
export function FixedChatConversationView(props: ConversationViewsProps) {
  return <>{props.renderSlot('conversation.session', { view: 'chat' })}</>
}

/** Props supplied to the child-Session Conversation host. */
export type ConversationSlotPanelProps = PropsRuntime<'sidebar.chat.conversation'> & PropsRenderFactories

/** Render the shared Conversation content for one explicitly provided child Session. */
export function ConversationSlotPanel({
  sessionId, useSession, useConversation, useSessions, inputActions, renderFactorySlot,
}: ConversationSlotPanelProps) {
  const session = useSession(value => value)
  const conversation = useConversation(value => value)
  const active = conversation.activeTargets.size > 0
    || (!session.blank && !session.awaitingFirstTurn)
    || session.running
  const shellPhase = active ? 'active' : session.promptAttempted ? 'engaging' : 'blank'
  const summaryBlank = useSessions(state => state.byId[sessionId]?.blank)
  useEffect(() => {
    const quote = takePendingQuote(sessionId)
    if (quote !== undefined) inputActions.insertQuote(`## Side chat\n\n${quote}`)
  }, [sessionId, inputActions])
  const settling = (shellPhase === 'blank' && session.openState === 'loading' && summaryBlank !== true)
  const hero = shellPhase === 'blank' && (session.openState === 'open' || summaryBlank === true)
  const phase = settling ? 'settling' : hero ? 'hero' : 'active'
  return renderFactorySlot('conversation.content', { variant: 'embedded', phase, hero }, {
    slots: { views: FixedChatConversationView },
  })
}

/** Props supplied to the parent-Session Sidebar tab body. */
export type SidebarChatTabProps =
  PropsRuntime<'sidebar.right.pane.tab'> & PropsRenderSlots<'sidebar.chat.conversation'> & PropsLocale<typeof NS>
  & { childQuote?: (sessionId: SessionId) => string | undefined }

/** Bind a chat resource's child reference around its Conversation slot. */
function latestAssistantText(ctx: Context, sessionId: SessionId): string | undefined {
  const entries = ctx.sessions.binding(sessionId)?.eventSource.getSnapshot().entries ?? []
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index]
    if (entry?.type !== 'event' || entry.event.type !== 'assistant/message') continue
    const content = (entry.event.data as { message?: { content?: readonly { type?: string; text?: string }[] } }).message?.content ?? []
    const text = content.filter(part => part.type === 'text').map(part => part.text ?? '').join('\n').trim()
    if (text !== '') return text
  }
  return undefined
}

export function SidebarChatTab({
  useResource, useTabInfo, SessionProvider, renderSlot, childQuote, inputActions, t,
}: SidebarChatTabProps) {

  const { tab } = useTabInfo()
  const resource = useResource<'subagentchat' | 'forkchat'>(tab.contentId)
  const quote = resource.value === undefined ? undefined : childQuote?.(resource.value.reference.sessionId)
  return (
    <div className={css.root} data-sidebar-chat="">
      {quote === undefined ? null : <div className={css.addBar}>
        <button type="button" className={css.addButton}
          onClick={() => { inputActions.insertQuote(`## Side chat\n\n${quote}`) }}>{t('sidebar.addToParent')}</button>
      </div>}
      {resource.value === undefined
        ? null
        : (
          <SessionProvider session={resource.value.reference}>
            {renderSlot('sidebar.chat.conversation', {})}
          </SessionProvider>
        )}
    </div>
  )
}

const FORK_PREFIX = 'dsh-resource://forkchat/session/'

interface ForkTarget {
  readonly child: SessionId
  readonly parent: SessionId | undefined
}

function forkTarget(address: string): ForkTarget | undefined {
  if (!address.startsWith(FORK_PREFIX)) return
  const url = new URL(address, 'http://localhost')
  const parts = url.pathname.split('/').filter(Boolean)
  const encoded = parts.length === 2 && parts[0] === 'session' ? parts[1] : undefined
  if (encoded === undefined) return undefined
  try {
    const id = decodeURIComponent(encoded)
    if (!id || encodeURIComponent(id) !== encoded) return undefined
    const parent = url.searchParams.get('parent')
    return { child: id as SessionId, parent: parent === null || parent === '' ? undefined : parent as SessionId }
  } catch (_invalidEncoding) {
    return undefined
  }
}

interface ForkActions {
  readonly parentSessionId: SessionId
  readonly fork: () => Promise<SessionId>
}

function ForkCard({ title, kind, useTabInfo, parentSessionId, fork, t }: PropsRuntime<'sidebar.right.tab.guide.entry'> & PropsLocale<typeof NS> & InjectFace<ForkActions>) {
  const { tab } = useTabInfo()
  const [state, setState] = useState<'idle' | 'pending' | 'failed'>('idle')
  const create = async (): Promise<void> => {
    setState('pending')
    let child: SessionId
    try {
      child = await fork()
    } catch (_forkFailure) {
      if (!tab.signal.aborted) setState('failed')
      return
    }
    if (tab.signal.aborted) return
    tab.actions.openResource(`${FORK_PREFIX}${encodeURIComponent(child)}?parent=${encodeURIComponent(parentSessionId)}`, { replaceTab: true })
    tab.actions.close()
  }
  return <>
    <button type="button" className={css.card} data-sidebar-right-guide-entry={kind}
      disabled={state === 'pending'} aria-busy={state === 'pending'} onClick={() => { void create() }}>
      <IconNewChatOutlineRegular size={16} />
      {title}
    </button>
    {state === 'failed' && <span role="alert">{t('sidebar.failed')}</span>}
  </>
}

/**
 * Register the chat resource owner and its right-Sidebar presentation.
 * @param ctx - Client root carrying Sessions, resources, Slots, and Sidebar registries.
 * @param t - Chat namespace translator used for fallback tab titles.
 */
export function registerSidebarChat(ctx: Context, t: TranslateNS<typeof NS>): void {
  ctx.effect(() => ctx.resources.register({
    protocol: 'forkchat',
    async *open(address, { signal }) {
      const target = forkTarget(address)
      if (target === undefined) throw new Error('Invalid side chat address')
      if (signal.aborted) return
      const reference = ctx.sessions.retain(target.child, { source: 'sidebarChat', signal })
      try {
        yield { ok: true, value: { reference } }
        await waitForAbort(signal)
      } finally {
        reference.release()
      }
    },
  } satisfies ResourceProvider<'forkchat'>), 'ui-subagent: forked chats')
  ctx.effect(() => ctx.slots.inject('sidebar.right.tab.guide.entry', () => ctx.slots.register({
    name: 'sidebar.right.tab.guide.entry', key: SUBAGENT_CHAT_ID, locale: NS,
    inject: (sessionId): ForkActions => ({
      parentSessionId: sessionId,
      fork: () => ctx.sessions.fork({ sessionId, allowMigration: false }),
    }),
  }, ForkCard)), 'ui-subagent: side chat card')
  ctx.effect(
    () => ctx.resources.register(subagentChatResourceProvider(ctx.sessions)),
    'ui-subagent: Sidebar chat resources',
  )
  ctx.effect(() => ctx.sidebarRightTabs.register({
    id: SUBAGENT_CHAT_ID,
    kind: 'subagentchat',
    patterns: [`${SUBAGENT_CHAT_ADDRESS}**`, `${FORK_PREFIX}**`],
    guide: [{ id: 'fork', order: 12, title: () => t('sidebar.fork'), icon: IconNewChatOutlineRegular }],
    priority: 'builtin',
    canOpen: address => forkTarget(address) !== undefined || parseSubagentChatAddress(address) !== undefined,
    title: (address) => {
      const fork = forkTarget(address)
      if (fork !== undefined) {
        const parent = fork.parent === undefined ? undefined : ctx.sessions.list.getSnapshot().byId[fork.parent]?.displayTitle
        return parent === undefined ? t('sidebar.fork') : t('sidebar.forkParent', { parent })
      }
      const child = parseSubagentChatAddress(address)?.childSessionId
      return child === undefined
        ? t('sidebar.chat')
        : ctx.sessions.list.getSnapshot().byId[child]?.projectionValues?.subagent?.label ?? child
    },
  } satisfies SidebarRightTabDefinition), 'ui-subagent: Sidebar chat type')
  const reveal = (parent: SessionId, child: SessionId): void => {
    ctx.sidebarRight.openResource(`${FORK_PREFIX}${encodeURIComponent(child)}?parent=${encodeURIComponent(parent)}`)
  }
  ctx.on('command/executed', (parent, name, result) => {
    if (name === 'side' && result.kind === 'success' && result.createdSessionId !== undefined) {
      reveal(parent, result.createdSessionId)
    }
  })
  const openSideChat = async (parent: SessionId, quote: string | undefined): Promise<void> => {
    const child = await ctx.sessions.fork({ sessionId: parent, allowMigration: false, origin: 'side-chat' })
    if (quote !== undefined) setPendingQuote(child, quote)
    reveal(parent, child)
  }
  ctx.effect(() => ctx.slots.inject('conversation.session.header.actions', () => ctx.slots.register({
    name: 'conversation.session.header.actions',
    id: 'side-chat',
    order: 11,
    locale: NS,
    inject: (): SideChatHeaderInjected => ({ open: openSideChat, openChat: reveal }),
  }, SideChatHeaderAction)), 'ui-subagent: side chat header action')
  // Selecting text in a conversation offers it as a side chat's first draft; the context-menu gesture leaves the surface closed.
  ctx.effect(() => ctx.uiConversation.interactions.register({
    id: SIDE_CHAT_INTERACTION,
    onInteraction: ({ trigger, hasSelection, open }) => {
      if (trigger === 'selection' && hasSelection) open()
    },
  }), 'ui-subagent: side chat selection gesture')
  ctx.effect(() => ctx.slots.inject('conversation.chat.text-interaction', () => ctx.slots.register({
    name: 'conversation.chat.text-interaction',
    key: SIDE_CHAT_INTERACTION,
    locale: NS,
    inject: () => ({ open: openSideChat }),
  }, SideChatSelectionAction)), 'ui-subagent: side chat selection action')
  ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
    name: 'sidebar.right.pane.tab',
    key: SUBAGENT_CHAT_ID,
    locale: NS,
    inject: () => ({ childQuote: (sessionId: SessionId) => latestAssistantText(ctx, sessionId) }),
    children: { 'sidebar.chat.conversation': { kind: 'single', scope: 'session' } },
  }, SidebarChatTab)), 'ui-subagent: Sidebar chat body')
  ctx.effect(() => ctx.slots.inject('sidebar.chat.conversation', () => ctx.slots.register({
    name: 'sidebar.chat.conversation',
  }, ConversationSlotPanel)), 'ui-subagent: Sidebar Conversation')
}
