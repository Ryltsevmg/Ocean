/** Team state strip above the composer card: pause, task roles, and specialist chats. */

import { useState } from 'react'
import type { SessionId } from '@ocean/ocean-session/types'
import type { TeamTaskView } from '@ocean/ocean-agent-team/client'
import type {} from '@ocean/ocean-api-session-controller/client'
import type { SessionSummary } from '@ocean/ocean-api-session-controller/client'
import { Button, StateDot, Tooltip, type StateDotState } from '@ocean/ocean-client-ui-primitives'
import type { PropsLocale, PropsRuntime } from '@ocean/ocean-client-ui-slots'
import type { SubagentAddress } from '@ocean/ocean-subagent/client'
import type {} from '@ocean/ocean-client-ui-subagent/client'
import type {} from '@ocean/ocean-client-ui-conversation/client'
import { NS, type TeamKey } from './locales.ts'
import css from './TeamDelegationStrip.module.css'

/** Callbacks the Client plugin supplies for the strip's pause action and chat links. */
export interface TeamStripActions {
  /** Set or clear the Team-level pause; null means success, otherwise the failure message. */
  pauseTeam: (paused: boolean) => Promise<string | null>
  /** Open the owner's existing chat in the right Sidebar. */
  openOwnerChat: (address: SubagentAddress) => void
}

/** Full props of the delegation strip in the composer dock. */
export type TeamDelegationStripProps = PropsRuntime<'conversation.input.dock'>
  & TeamStripActions & PropsLocale<typeof NS>

type VisibleTask = TeamTaskView & { status: Exclude<TeamTaskView['status'], 'deleted'> }

const statusKeys = {
  pending: 'status.pending', in_progress: 'status.in_progress', completed: 'status.completed',
} satisfies Record<VisibleTask['status'], TeamKey>

const dotStates = {
  pending: 'idle', in_progress: 'ongoing', completed: 'done',
} satisfies Record<VisibleTask['status'], StateDotState>

/** Catalog fields the strip reads for one owner: its role label and chat mode. */
type OwnerCatalog = readonly { readonly id: SessionId; readonly label?: string; readonly name?: string; readonly mode?: string }[]

/** Owner display name: catalog name, then catalog label, then the saved task name. */
function ownerRole(task: VisibleTask, catalog: OwnerCatalog | undefined): string | undefined {
  if (task.ownerId === undefined) return undefined
  const entry = catalog?.find(candidate => candidate.id === task.ownerId)
  const role = entry?.name ?? entry?.label
  return role !== undefined && role !== '' ? role : task.ownerName ?? task.ownerId
}

/** One task row: status glyph, subject, owner role, live activity, and the chat link. */
function StripTaskRow({ task, sessionId, catalog, statuses, summaries, openOwnerChat, t }: {
  task: VisibleTask
  sessionId: SessionId
  catalog: OwnerCatalog | undefined
  statuses: ReadonlyMap<SessionId, { readonly running: boolean | undefined }>
  summaries: Record<SessionId, SessionSummary>
  openOwnerChat: TeamStripActions['openOwnerChat']
  t: TeamDelegationStripProps['t']
}) {
  const blocked = task.status === 'pending' && !task.ready
  const owner = task.ownerId
  const role = ownerRole(task, catalog)
  const running = owner !== undefined
    && (statuses.get(owner)?.running ?? summaries[owner]?.running) === true
  const chatAvailable = owner !== undefined
    && catalog?.some(entry => entry.id === owner && entry.mode === 'continuable') === true
  /* v8 ignore next -- an owner always carries a role by ownerRole; the fallback only narrows the type union. */
  const chatName = role ?? owner
  return (
    <li className={css.task} data-team-strip-task={task.id} data-status={task.status}>
      <span className={css.glyph} role="img" aria-label={blocked ? t('blocked') : t(statusKeys[task.status])}>
        <StateDot state={blocked ? 'warning' : dotStates[task.status]} />
      </span>
      <Tooltip label={task.subject} onlyWhenClipped delayMs={500} portal side="top">
        <span className={css.subject}>{task.subject}</span>
      </Tooltip>
      {role !== undefined && (
        <Tooltip label={role} onlyWhenClipped delayMs={500} portal side="top">
          <span className={css.role}>{role}</span>
        </Tooltip>
      )}
      {owner !== undefined && <span className={css.activity}>{t(running ? 'owner.running' : 'owner.inactive')}</span>}
      {chatAvailable && (
        <Button
          variant="ghost" size="sm" className={css.chatButton}
          aria-label={t('open.chat.owner', { name: chatName })}
          onClick={() => { openOwnerChat({ parentSessionId: sessionId, childSessionId: owner, mode: 'continuable' }) }}
        >{t('open.chat.owner', { name: chatName })}</Button>
      )}
    </li>
  )
}

/**
 * Render the Team pause state and the task rows beside the composer.
 * Hidden on child conversations and whenever Team is off or nothing is reportable.
 * @param props - Session projection and catalog, pause callback, chat opener, and localized copy.
 * @returns the strip, or nothing when it has nothing to report.
 */
export function TeamDelegationStrip({
  sessionId, useSession, useProjection, useSessions, useSessionStatus, openOwnerChat, pauseTeam, t,
}: TeamDelegationStripProps) {
  const addressedChild = useSession(snapshot => snapshot.subagent !== null)
  const listedChild = useSessions(state => state.byId[sessionId]?.origin === 'subagent')
  const team = useProjection('agentTeam')
  const catalog = useSessions(state => state.projectionsBySession[sessionId]?.values.subagentCatalog) as OwnerCatalog | undefined
  const statuses = useSessionStatus(value => value)
  const summaries = useSessions(state => state.byId)
  const [saving, setSaving] = useState(false)
  const [pauseFailure, setPauseFailure] = useState<string | null>(null)
  if (addressedChild || listedChild) return null
  if (team === undefined || !team.enabled) return null
  const tasks = team.tasks.filter((task): task is VisibleTask => task.status !== 'deleted')
  const failure = team.failure === undefined ? null : (
    <div className={css.failure} role="alert"><StateDot state="error" />{t('failure', { message: team.failure })}</div>
  )
  if (tasks.length === 0 && failure === null) return null
  const paused = team.paused === true
  const setPause = (next: boolean): void => {
    /* v8 ignore next -- the disabled pause button cannot emit the racing click; the guard is the commit-race backstop. */
    if (saving) return
    setSaving(true)
    void pauseTeam(next).then((result) => {
      setPauseFailure(result)
    }, (error: unknown) => {
      setPauseFailure(error instanceof Error ? error.message : String(error))
    }).finally(() => { setSaving(false) })
  }
  return (
    <section className={css.strip} aria-label={t('strip.label')} data-team-strip data-paused={paused || undefined}>
      {paused && (
        <div className={css.paused} role="status" data-team-paused>
          <span className={css.glyph} role="img" aria-label={t('pause.active')}><StateDot state="warning" /></span>
          <span className={css.pausedText}>
            {t('pause.active')}
            {team.note !== undefined && (
              <Tooltip label={team.note} onlyWhenClipped delayMs={500} portal side="top">
                <span className={css.pauseNote}>{team.note}</span>
              </Tooltip>
            )}
          </span>
          <Tooltip label={t('pause.hint')} delayMs={300} maxWidth={300} portal side="top">
            <Button variant="outline" size="sm" disabled={saving} data-team-pause-toggle onClick={() => { setPause(false) }}>
              {t('pause.resume')}
            </Button>
          </Tooltip>
        </div>
      )}
      {!paused && (
        <div className={css.pauseRow}>
          <Tooltip label={t('pause.hint')} delayMs={300} maxWidth={300} portal side="top">
            <Button variant="ghost" size="sm" disabled={saving} data-team-pause-toggle onClick={() => { setPause(true) }}>
              {t('pause.pause')}
            </Button>
          </Tooltip>
        </div>
      )}
      {pauseFailure !== null && <p className={css.failure} role="alert">{t('pause.failed', { message: pauseFailure })}</p>}
      {failure}
      <ul className={css.tasks}>
        {tasks.map(task => (
          <StripTaskRow
            key={task.id} task={task} sessionId={sessionId} catalog={catalog}
            statuses={statuses} summaries={summaries} openOwnerChat={openOwnerChat} t={t}
          />
        ))}
      </ul>
    </section>
  )
}
