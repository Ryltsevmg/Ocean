/** Team state strip above the composer card: pause, task roles, and specialist chats. */

import { Fragment, useState } from 'react'
import type { SessionId } from '@ocean/ocean-session/types'
import { randomUUID } from '@ocean/ocean-util-crypto'
import { Button, IconPlusOutlineRegular, Modal } from '@ocean/ocean-client-ui-primitives'
import type { EnqueueTeamTaskRequest, TeamOperationId, TeamPlanId, TeamPlanView, TeamPriority, TeamTaskView } from '@ocean/ocean-agent-team/client'
import type {} from '@ocean/ocean-api-session-controller/client'
import type { SessionSummary } from '@ocean/ocean-api-session-controller/client'
import { IconChevronDownOutlineRegular, IconChevronUpOutlineRegular, IconChevronRightOutlineRegular, IconPauseOutlineRegular, IconPlayOutlineRegular, IconUsersOutlineRegular, StateDot, Tooltip, type StateDotState } from '@ocean/ocean-client-ui-primitives'
import type { PropsLocale, PropsRuntime } from '@ocean/ocean-client-ui-slots'
import type { SubagentAddress } from '@ocean/ocean-subagent/client'
import type {} from '@ocean/ocean-client-ui-subagent/client'
import type {} from '@ocean/ocean-client-ui-conversation/client'
import { NS, type TeamKey } from './locales.ts'
import { progressLabel } from './TeamBoard.tsx'
import css from './TeamDelegationStrip.module.css'

/** Callbacks the Client plugin supplies for the strip's pause action and chat links. */
export interface TeamStripActions {
  /** Queue a user goal without waking a participant. */
  enqueue: (request: EnqueueTeamTaskRequest) => Promise<string | null>
  /** Change a waiting assignment at the observed revision. */
  prioritize: (task: TeamTaskView, priority: TeamPriority) => Promise<string | null>
  /** Set or clear the Team-level pause; null means success, otherwise the failure message. */
  pauseTeam: (paused: boolean) => Promise<string | null>
  /** Interrupt the Lead and managed descendants after user confirmation. */
  stopTeam: () => Promise<string | null>
  /** Open the owner's existing chat in the right Sidebar. */
  openOwnerChat: (address: SubagentAddress) => void
}

/** Full props of the delegation strip in the composer dock. */
export type TeamDelegationStripProps = PropsRuntime<'conversation.input.dock'>
  & TeamStripActions & PropsLocale<typeof NS>

type Translate = TeamDelegationStripProps['t']

function Priority({ value, t, change, disabled, subject }: {
  value: TeamPriority
  t: Translate
  change: (priority: TeamPriority) => void
  disabled: boolean
  subject?: string
}) {
  return <select className={css.priority} value={value} disabled={disabled}
    aria-label={[t('queue.priority'), subject].filter(Boolean).join(' · ')}
    onChange={(event) => { change(event.currentTarget.value as TeamPriority) }}>
    {(['high', 'normal', 'low'] as const).map(item => <option key={item} value={item}>{t(`queue.${item}`)}</option>)}
  </select>
}

function Intake({ enqueue, close, t }: Pick<TeamDelegationStripProps, 'enqueue' | 't'> & { close: () => void }) {
  const [subject, setSubject] = useState('')
  const [description, setDescription] = useState('')
  const [priority, setPriority] = useState<TeamPriority>('normal')
  const [pending, setPending] = useState<EnqueueTeamTaskRequest>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const save = async () => {
    const request = pending ?? { subject, description, priority, operationId: randomUUID() as TeamOperationId }
    setPending(request)
    setBusy(true)
    try {
      const problem = await enqueue(request)
      if (problem === null) close()
      else setError(problem)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally { setBusy(false) }
  }
  const locked = pending !== undefined
  return <Modal open title={t('queue.add')} closeLabel={t('disable.close')} onClose={() => { if (!busy) close() }}
    className={css.dialog ?? ''} contentClassName={css.content ?? ''}
    footer={<>
      <Button variant="outline" disabled={busy} onClick={close}>{t('pr.cancel')}</Button>
      <Button variant="primary" disabled={busy || !subject.trim() || !description.trim()}
        onClick={() => { void save() }}>{t('queue.save')}</Button>
    </>}>
    <div className={css.intake}>
      <label>{t('queue.goal')}<input data-modal-autofocus value={subject} disabled={locked} maxLength={200}
        onChange={(event) => { setSubject(event.currentTarget.value) }} /></label>
      <label>{t('queue.criteria')}<textarea value={description} disabled={locked} maxLength={16384} rows={4}
        onChange={(event) => { setDescription(event.currentTarget.value) }} /></label>
      <label>{t('queue.priority')}<Priority value={priority} change={setPriority} disabled={locked} t={t} /></label>
      <span>{t('queue.hint')}</span>
      {error !== null && <span role="alert" className={css.failure}>{error}</span>}
    </div>
  </Modal>
}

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
function StripTaskRow({ task, sessionId, catalog, statuses, summaries, openOwnerChat, prioritize, t }: {
  task: VisibleTask
  sessionId: SessionId
  catalog: OwnerCatalog | undefined
  statuses: ReadonlyMap<SessionId, { readonly running: boolean | undefined }>
  summaries: Record<SessionId, SessionSummary>
  openOwnerChat: TeamStripActions['openOwnerChat']
  prioritize: TeamStripActions['prioritize'] | undefined
  t: TeamDelegationStripProps['t']
}) {
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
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
      {prioritize && task.status === 'pending' && <Priority subject={task.subject} value={task.priority ?? 'normal'}
        t={t} disabled={saving} change={(priority) => {
          setSaving(true)
          void prioritize(task, priority).then(setError, (cause: unknown) => {
            setError(cause instanceof Error ? cause.message : String(cause))
          }).finally(() => { setSaving(false) })
        }} />}
      {error !== null && <span className={css.failure} role="alert">{error}</span>}
      {chatAvailable ? (
        <Tooltip label={t('open.chat.owner', { name: chatName })} delayMs={500} portal side="top">
          <button
            type="button" className={css.chatButton}
            aria-label={t('open.chat.owner', { name: chatName })}
            onClick={() => { openOwnerChat({ parentSessionId: sessionId, childSessionId: owner, mode: 'continuable' }) }}
          >
            <span className={css.role}>{chatName}</span>
            <IconChevronRightOutlineRegular size={12} />
          </button>
        </Tooltip>
      ) : role !== undefined && (
        <Tooltip label={role} onlyWhenClipped delayMs={500} portal side="top">
          <span className={css.role}>{role}</span>
        </Tooltip>
      )}
      {owner !== undefined && <span className={css.activity}>{t(running ? 'owner.running' : 'owner.inactive')}</span>}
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
  sessionId, useSession, useProjection, useSessions, useSessionStatus, openOwnerChat, pauseTeam, stopTeam, enqueue, prioritize, t,
}: TeamDelegationStripProps) {
  const addressedChild = useSession(snapshot => snapshot.subagent !== null)
  const listedChild = useSessions(state => state.byId[sessionId]?.origin === 'subagent')
  const team = useProjection('agentTeam')
  const catalog = useSessions(state => state.projectionsBySession[sessionId]?.values.subagentCatalog) as OwnerCatalog | undefined
  const statuses = useSessionStatus(value => value)
  const summaries = useSessions(state => state.byId)
  const [adding, setAdding] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [saving, setSaving] = useState(false)
  const [failureText, setFailureText] = useState<string | null>(null)
  if (addressedChild || listedChild) return null
  if (team === undefined || !team.enabled) return null
  const tasks = team.tasks.filter((task): task is VisibleTask => task.status !== 'deleted')
  const plans = new Map((team.plans ?? []).map(plan => [plan.id, plan]))
  const opened = new Set<TeamPlanId>()
  const planHeading = (task: VisibleTask): TeamPlanView | undefined => {
    const plan = task.planId === undefined ? undefined : plans.get(task.planId)
    if (plan === undefined || opened.has(plan.id)) return undefined
    opened.add(plan.id)
    return plan
  }
  const failure = team.failure === undefined ? null : (
    <div className={css.failure} role="alert"><StateDot state="error" />{t('failure', { message: team.failure })}</div>
  )
  const coordinator = summaries[sessionId]?.projectionValues?.agentPreset === 'teamwork-coordinator'
  const paused = team.paused === true
  const expandable = tasks.length > 0 || catalog?.some(({ id }) =>
    (statuses.get(id)?.running ?? summaries[id]?.running) === true) === true
  if (!coordinator && !expandable && failure === null && !paused && !saving && !failureText) return null
  const caption = team.stopPhase ? t(`teamStop.${team.stopPhase}`) : t('pause.active')
  const submit = (next: boolean | 'stop'): void => {
    /* v8 ignore next -- the disabled pause button cannot emit the racing click; the guard is the commit-race backstop. */
    if (saving) return
    setSaving(true)
    setConfirming(false)
    setFailureText(null)
    const report = (message: string) => {
      setFailureText(next === 'stop' ? t('teamStop.stopping') + ' ' + message : t('pause.failed', { message }))
    }
    void (next === 'stop' ? stopTeam() : pauseTeam(next)).then((result) => {
      if (result !== null) report(result)
    }, (error: unknown) => {
      report(error instanceof Error ? error.message : String(error))
    }).finally(() => { setSaving(false) })
  }
  return (
    <section className={css.strip} aria-label={t('strip.label')} data-team-strip data-paused={paused || undefined}>
      <div className={css.header}>
        <button type="button" className={css.summary} disabled={!expandable} aria-expanded={expanded && expandable} onClick={() => { setConfirming(false); setExpanded(!expanded) }}>
          <IconUsersOutlineRegular size={14} />
          <span className={css.title}>{t('strip.label')}</span>
          <span className={css.progress}>{progressLabel(tasks, t)}</span>
          {expandable && (expanded ? <IconChevronDownOutlineRegular size={14} /> : <IconChevronUpOutlineRegular size={14} />)}
        </button>
        {coordinator && !failure && <button className={css.pauseButton} type="button" aria-label={t('queue.add')}
          onClick={() => { setAdding(true) }}><IconPlusOutlineRegular size={16} /></button>}
        <Tooltip label={paused ? t('pause.resume') : t('pause.hint')} delayMs={300} maxWidth={300} portal side="top">
          <button type="button" className={css.pauseButton} disabled={saving || team.stopPhase === 'stopping'} data-team-pause-toggle
            aria-label={paused ? t('pause.resume') : t('pause.pause')} onClick={() => { submit(!paused) }}>
            {paused ? <IconPlayOutlineRegular size={14} /> : <IconPauseOutlineRegular size={14} />}
          </button>
        </Tooltip>
      </div>
      {coordinator && adding && <Intake key={sessionId} t={t} enqueue={enqueue} close={() => { setAdding(false) }} />}
      {paused && (
        <div className={css.paused} role="status" data-team-paused>
          <span className={css.glyph} role="img" aria-label={caption}><StateDot state="warning" /></span>
          <span className={css.pausedText}>
            {caption}
            {!team.stopPhase && team.note !== undefined && (
              <Tooltip label={team.note} onlyWhenClipped delayMs={500} portal side="top">
                <span className={css.pauseNote}>{team.note}</span>
              </Tooltip>
            )}
          </span>
        </div>
      )}
      {failureText !== null && <p className={css.failure} role="alert">{failureText}</p>}
      {failure}
      {expanded && tasks.length > 0 && <ul className={css.tasks}>
        {tasks.map((task) => {
          const plan = planHeading(task)
          return <Fragment key={task.id}>
            {plan && <li className={css.plan} data-team-strip-plan={plan.id}>
              <span className={css.planRequest}>{plan.request}</span>
              <span className={css.planProgress}>{t('plan.steps', { done: plan.completed, total: plan.tasks.length })}</span>
            </li>}
            <StripTaskRow
              task={task} sessionId={sessionId} catalog={catalog}
              prioritize={coordinator ? prioritize : undefined}
              statuses={statuses} summaries={summaries} openOwnerChat={openOwnerChat} t={t}
            />
          </Fragment>
        })}
      </ul>}
      {expanded && expandable && !team.stopPhase && (
        <div className={css.stop}>
          {confirming && <>
            <span>{t('teamStop.hint')}</span>
            <button type="button" onClick={() => { setConfirming(false) }}>{t('pr.cancel')}</button>
          </>}
          <button type="button" disabled={saving} data-team-stop
            onClick={() => { if (confirming) submit('stop'); else setConfirming(true) }}>
            {confirming ? t('teamStop.confirm') : t('teamStop.action')}
          </button>
        </div>
      )}
    </section>
  )
}
