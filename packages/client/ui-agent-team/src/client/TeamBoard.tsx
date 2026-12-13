import { Fragment, useCallback, useEffect, useState } from 'react'
import type { SessionId } from '@ocean/ocean-session/types'
import type {
  TeamSpecialistRequest,
  TeamTaskHistory, TeamGoalReport, TeamRecovery, TeamUsageSummary, TeamUsageTotals, TeamDraftView, TeamTaskView, TeamTaskId,
  TeamPullRecord, TeamPullRequest, TeamPlanId, TeamPlanView,
} from '@ocean/ocean-agent-team/client'
import type {} from '@ocean/ocean-api-session-controller/client'
import {
  IconChecklistOutlineRegular, IconChevronDownOutlineRegular, IconClockOutlineRegular, IconRefreshOutlineRegular, InlineEditor,
  StateDot, Tooltip, type StateDotState,
} from '@ocean/ocean-client-ui-primitives'
import type { PropsLocale, PropsRuntime } from '@ocean/ocean-client-ui-slots'
import type {} from '@ocean/ocean-client-ui-subagent/client'
import type {} from '@ocean/ocean-client-ui-conversation/client'
import { NS, type TeamKey } from './locales.ts'
import { TeamPullCard } from './TeamPullCard.tsx'
import css from './TeamBoard.module.css'

/** Board reads and owner actions scoped to one root Session. */
export interface TeamBoardActions {
  /** Verify a pending commit without repeating the ref update. */
  reconcileCommit: (taskId: TeamTaskId, revision: number) => Promise<string | null>
  /** Stop the observed writer branch without deleting the checkout. */
  stopWriter: (taskId: TeamTaskId, revision: number) => Promise<string | null>
  /** Explicit owner request, returning a fresh PR observation or an actionable failure. */
  pullRequest: (request: TeamPullRequest) => Promise<TeamPullRecord | string>
  /** Read a fresh snapshot for this root and its descendants. */
  readUsage: () => Promise<TeamUsageSummary | null>
  /** Read the latest reviewed result on demand, including after Team mode is disabled. */
  readGoalReport: () => Promise<TeamGoalReport | null>
  /** Compare current assignments with Host jobs, Git and pending external operations. */
  readRecovery: () => Promise<TeamRecovery | null>
  /** Reassign one task to a live continuable descendant of the root. */
  reassignTask: (taskId: TeamTaskId, owner: SessionId, expectedRevision: number) => Promise<string | null>
  /** Replace one task's description (criterion) on a new revision. */
  editTaskCriterion: (taskId: TeamTaskId, description: string, expectedRevision: number) => Promise<string | null>
  /** Inspect the Lead journal on explicit expansion. */
  launchSpecialist: (request: TeamSpecialistRequest) => Promise<string | null>
  readHistory: (taskId: TeamTaskId) => Promise<TeamTaskHistory | null>
  /** Read one task's authoritative draft facts; null when the read fails. */
  readTaskDraft: (taskId: TeamTaskId) => Promise<TeamDraftView | null>
}

/** Full props of the task board below the shared subagent catalog. */
export type TeamBoardProps =
  PropsRuntime<'conversation.session.header.actions.subagent.footer'> & TeamBoardActions & PropsLocale<typeof NS>

type VisibleTask = TeamTaskView & { status: Exclude<TeamTaskView['status'], 'deleted'> }

/** Catalog fields the board reads: the owner display names and the reassignable modes. */
type CatalogEntry = { readonly id: SessionId; readonly label?: string; readonly name?: string; readonly mode?: string }

const statusKeys = {
  pending: 'status.pending', in_progress: 'status.in_progress', completed: 'status.completed',
} satisfies Record<VisibleTask['status'], TeamKey>

const dotStates = {
  pending: 'idle', in_progress: 'ongoing', completed: 'done',
} satisfies Record<VisibleTask['status'], StateDotState>

/**
 * Summarize visible tasks in the board and composer.
 * @param tasks - Tasks excluding deleted entries.
 * @param t - Team dictionary.
 * @returns Localized nonzero counts.
 */
export function progressLabel(tasks: readonly VisibleTask[], t: TeamBoardProps['t']): string {
  const completed = tasks.filter(task => task.status === 'completed').length
  const active = tasks.filter(task => task.status === 'in_progress').length
  const pending = tasks.length - completed - active
  return [
    ...completed > 0 ? [t('progress.completed', { count: completed })] : [],
    ...active > 0 ? [t('progress.active', { count: active })] : [],
    ...pending > 0 ? [t('progress.pending', { count: pending })] : [],
  ].join('\u2002·\u2002')
}


/** One rendered run of the task list: a plan with its tasks, or one task outside any plan. */
export interface TaskSection {
  readonly plan: TeamPlanView | undefined
  readonly tasks: readonly VisibleTask[]
}

/**
 * Keep the tasks of one plan together however priority order interleaves them.
 * @param tasks - Visible tasks in board order.
 * @param plans - Published plans keyed by id.
 * @returns Sections in the order of each first listed task; tasks keep their board order.
 */
export function planSections(tasks: readonly VisibleTask[], plans: ReadonlyMap<TeamPlanId, TeamPlanView>): TaskSection[] {
  const sections: TaskSection[] = []
  const grouped = new Set<TeamTaskId>()
  for (const task of tasks) {
    if (grouped.has(task.id)) continue
    const plan = task.planId === undefined ? undefined : plans.get(task.planId)
    const members = plan === undefined ? [task] : tasks.filter(entry => entry.planId === plan.id)
    for (const member of members) grouped.add(member.id)
    sections.push({ plan, tasks: members })
  }
  return sections
}

/** One localized operation outcome; `text` is already rendered through the dictionary. */
type CardOutcome = { readonly kind: 'none' } | { readonly kind: 'failed'; readonly text: string }

function entryName(entry: CatalogEntry): string {
  /* v8 ignore next: chooser candidates are continuable entries whose nonempty
     label is schema-guaranteed, so the id fallback has no live chooser path. */
  return entry.name ?? entry.label ?? entry.id
}

function useReport<T>(read: () => Promise<T | null>) {
  const [open, setOpen] = useState(false)
  const [snapshot, setSnapshot] = useState<T | null>()
  const [refresh, setRefresh] = useState(0)
  useEffect(() => {
    if (!open) return
    let current = true
    const finish = (value: T | null): void => {
      if (current) setSnapshot(value)
    }
    void read().then(finish, () => { finish(null) })
    return () => { current = false }
  }, [open, read, refresh])
  return {
    open, snapshot,
    toggle: (value: boolean) => {
      setOpen(value)
      if (!value) setSnapshot(undefined)
    },
    refresh: () => {
      setSnapshot(undefined)
      setRefresh(value => value + 1)
    },
  }
}

function GoalReport({ seq, readGoalReport, t }: Pick<TeamBoardProps, 'readGoalReport' | 't'> & { seq: number }) {
  const { open, snapshot, toggle } = useReport(readGoalReport)
  return <details className={css.checkout} onToggle={(event) => { toggle(event.currentTarget.open) }}>
    <summary className={css.disclosure}>
      <IconChecklistOutlineRegular size={14} />
      {t('report.title')}
      <IconChevronDownOutlineRegular size={14} />
    </summary>
    {open && snapshot === null && <p role="alert">{t('unavailable')}</p>}
    {open && snapshot && (snapshot.seq !== seq ? <p role="status">{t('draft.outdated')}</p> : <div data-team-report>
      <strong>{snapshot.objective}</strong>
      {snapshot.original !== snapshot.objective && <p>{t('report.original')} · {snapshot.original}</p>}
      {snapshot.results.map(row => <details key={row.id}>
        <summary>{row.subject} · {t('report.version', { task: row.taskRevision, draft: row.draftRevision })}</summary>
        <p>{t('criterion.label')} · {row.criteria}</p>
        {row.criteria !== row.originalCriteria && <p>{t('report.original')} · {row.originalCriteria}</p>}
        {row.headSha && <p>{t('checkout.head')} · {row.headSha}</p>}
        <strong>{t('draft.result')}</strong>
        <p className={css.description}>{row.evidence}</p>
        <strong>{t('draft.review')} · {row.reviewer}</strong>
        <p className={css.description}>{row.verdict}</p>
        <strong>{t('draft.accept')}</strong>
        <p className={css.description}>{row.summary}</p>
        <strong>{t('report.limits')}</strong>
        <p className={css.description}>{row.limitations ?? t('report.absent')}</p>
        <strong>{t('report.decisions')}</strong>
        <p className={css.description}>{row.userDecisions ?? t('report.absent')}</p>
      </details>)}
    </div>)}
  </details>
}

function Recovery({ root, catalog, tasks, readRecovery, t }: Pick<TeamBoardProps, 'readRecovery' | 't'> & {
  root: SessionId
  catalog: readonly CatalogEntry[]
  tasks: readonly VisibleTask[]
}) {
  const { open, snapshot, toggle, refresh } = useReport(readRecovery)
  const quiet = snapshot && !snapshot.stopping && snapshot.members.every(member =>
    (member.phase === 'idle' || member.phase === 'offline') && !member.activeJobs && !member.uncertainJobs)
  const phases = ['attention', 'running', 'paused', 'waiting', 'completed'] as const
  const stale = snapshot && (tasks.length !== snapshot.tasks.length || snapshot.tasks.some(row =>
    !tasks.some(task => task.id === row.id && task.revision === row.revision)))
  return <details className={css.checkout} onToggle={(event) => { toggle(event.currentTarget.open) }}>
    <summary className={css.disclosure}>
      <IconRefreshOutlineRegular size={14} />
      {t('recovery.title')}
      <IconChevronDownOutlineRegular size={14} />
    </summary>
    {open && <>
      {snapshot === null && <p role="alert">{t('unavailable')}</p>}
      {stale && <p role="status">{t('draft.outdated')}</p>}
      {snapshot && !stale && <div data-team-recovery>
        {snapshot.stopping && <p role="alert">{t('teamStop.stopping')}</p>}
        {snapshot.paused && <p>{t('recovery.paused')}</p>}
        {phases.map((phase) => {
          const rows = snapshot.tasks.filter(row => row.phase === phase)
          if (!rows.length) return null
          return <div key={phase} className={phase === 'attention' ? css.actionFailure : undefined}>
            <strong>{t(`recovery.${phase}`)} · {rows.length}</strong>
            {rows.map((row) => {
              const task = tasks.find(candidate => candidate.id === row.id)
              const cleanup = quiet && row.phase === 'completed' && row.checkout === 'clean'
                && task?.status === 'completed' && task.worktree && !task.worktree.commitPendingSha
                && (!task.pull || task.pull.phase === 'merged' || task.pull.phase === 'closed')
                && snapshot.members.some(member => member.id === task.worktree?.ownerId)
              return <p key={row.id}>
                {task?.subject}
                {row.reason && <> · {t(`recovery.${row.reason}`)}</>}
                {row.checkout !== 'none' && <> · {t(`recovery.${row.checkout}`)}</>}
                {cleanup && <><br /><span>{t('recovery.cleanup')}</span></>}
              </p>
            })}
          </div>
        })}
        {snapshot.members.map((member) => {
          const entry = catalog.find(item => item.id === member.id)
          return <p key={member.id} className={member.uncertainJobs || member.phase === 'unknown' ? css.actionFailure : undefined}>
            <strong>{member.id === root ? t('usage.lead') : entry ? entryName(entry) : member.id}</strong>
            {' · '}{t(`recovery.${member.phase}`)}
            {(member.activeJobs > 0 || member.uncertainJobs > 0) && <><br />{t('recovery.jobs', {
              active: member.activeJobs, uncertain: member.uncertainJobs,
            })}</>}
          </p>
        })}
      </div>}
      <button type="button" className={css.taskAction} disabled={snapshot === undefined} aria-busy={snapshot === undefined}
        onClick={refresh}>{t('draft.refresh')}</button>
    </>}
  </details>
}

function Usage({ root, catalog, readUsage, t }: Pick<TeamBoardProps, 'readUsage' | 't'> & {
  root: SessionId
  catalog: readonly CatalogEntry[]
}) {
  const { open, snapshot, toggle, refresh } = useReport(readUsage)
  const budget = snapshot?.budget
  const line = (v: TeamUsageTotals) => t('usage.line', {
    requests: v.requests, tokens: v.knownTokens, unknown: v.unknownRequests,
    elapsed: Math.round(v.wallMs / 100) / 10, active: Math.round(v.activeMs / 100) / 10,
  })
  return (
    <details className={css.checkout} onToggle={(event) => { toggle(event.currentTarget.open) }}>
      <summary className={css.disclosure}>
        <IconClockOutlineRegular size={14} />
        {t('usage.title')}
        <IconChevronDownOutlineRegular size={14} />
      </summary>
      {open && <>
        {snapshot === null && <p role="alert">{t('usage.missing')}</p>}
        {snapshot && <>
          {budget && <div data-team-budget role="status">
            <strong>{t(`budget.${budget.phase}`)}</strong>
            <p>{t('budget.summary', {
              used: budget.used, limit: budget.tokenLimit, pending: budget.inFlight, deadline: new Date(budget.deadline).toLocaleString(),
            })}</p>
            {budget.used > budget.tokenLimit
              ? <p className={css.actionFailure}>{t('budget.over', { n: budget.used - budget.tokenLimit })}</p>
              : !budget.uncertain && <p>{t('budget.remaining', { n: budget.tokenLimit - budget.used })}</p>}
            {budget.uncertain && <p className={css.stale}>{t('budget.uncertain')}</p>}
          </div>}
          <p>{line(snapshot)}</p>
          {snapshot.incomplete && <p className={css.stale}>{t('usage.partial')}</p>}
          {snapshot.members.map((member) => {
            const entry = catalog.find(item => item.id === member.id)
            const label = member.id === root ? t('usage.lead') : entry ? entryName(entry) : member.id
            return <p key={member.id}><strong>{label}</strong><br />{member.unavailable ? t('usage.missing') : line(member)}</p>
          })}
        </>}
        <button type="button" className={css.taskAction} disabled={snapshot === undefined} aria-busy={snapshot === undefined}
          onClick={refresh}>
          {t('draft.refresh')}
        </button>
      </>}
    </details>
  )
}

const historyLabels = {
  ...statusKeys,
  reviewer: 'draft.reviewer', result: 'draft.result', review: 'draft.review', accept: 'draft.accept', rework: 'draft.rework',
  head: 'checkout.head', pendingCommit: 'checkout.pending', checkout: 'history.checkout',
  stopping: 'checkout.stopping', stopped: 'checkout.stopped',
  publishing: 'pr.publishing', published: 'pr.published', creating: 'pr.creating', tracking: 'pr.tracking',
  merging: 'pr.merging', merged: 'pr.merged', closed: 'pr.closed', changed: 'pr.changed',
} satisfies Record<TeamTaskHistory['rows'][number]['kind'], TeamKey>

function TaskHistory({ task, readHistory, t }: Pick<TeamBoardProps, 'readHistory' | 't'> & { task: VisibleTask }) {
  const read = useCallback(() => readHistory(task.id), [task.id, readHistory])
  const { open, snapshot, toggle, refresh } = useReport(read)
  const latest = snapshot?.confirmed && snapshot.rows.find(row =>
    !['pendingCommit', 'stopping', 'publishing', 'creating', 'merging'].includes(row.kind))
  return <details className={css.checkout} onToggle={(event) => { toggle(event.currentTarget.open) }}>
    <summary>{t('history.title')}</summary>
    {open && <div data-team-history>
      {snapshot === null && <p role="alert">{t('unavailable')}</p>}
      {snapshot && !snapshot.confirmed && <p role="status">{t('history.unconfirmed')}</p>}
      {snapshot?.rows.map(row => <p key={row.seq} className={css.description}>
        {latest === row && <><strong>{t('history.latest')}</strong><br /></>}
        <time>{new Date(row.time).toLocaleString()}</time>
        {row.revision !== undefined && <> · {t('history.revision', { revision: row.revision })}</>}
        <br /><strong>{t(historyLabels[row.kind])}</strong>
        {row.actor && <> · {row.actor}</>}
        {row.detail && <><br />{row.detail}</>}
      </p>)}
      <button type="button" className={css.taskAction} disabled={snapshot === undefined} onClick={refresh}>{t('history.refresh')}</button>
    </div>}
  </details>
}

function SpecialistActions({ task, view, launch, t }: Pick<TeamBoardProps, 't'> & {
  task: VisibleTask
  view: TeamDraftView
  launch: (request: TeamSpecialistRequest) => void
}) {
  const [action, select] = useState<TeamSpecialistRequest['action'] | null>(null)
  const { worktree, handoff } = task
  if (!worktree || worktree.commitPendingSha || handoff?.phase === 'stopping' || task.status !== 'in_progress') return null
  const { draft, assignment } = view
  const reviewable = !handoff && worktree.headSha !== worktree.baseSha &&
    draft?.taskRevision === task.revision && draft.authorId === task.ownerId
  if (!action) return <div className={css.taskActionRow}>
    <button type="button" className={css.taskAction} onClick={() => { select('handoff') }}>{t('launch.handoff')}</button>
    {reviewable && <button type="button" className={css.taskAction} onClick={() => { select('review') }}>{t('launch.review')}</button>}
  </div>
  return <div role="group" className={css.taskActions}>
    <p className={css.actionHint}>{action === 'review' ? t('launch.reader', { task: task.subject }) :
      t('launch.writer', { task: task.subject, owner: task.ownerName ?? task.ownerId ?? t('unowned') })}</p>
    <code className={css.description}>{worktree.headSha}</code>
    <div className={css.taskActionRow}>
      <button type="button" className={css.taskAction} onClick={() => {
        select(null)
        launch({ action, taskId: task.id, expectedRevision: task.revision, expectedSha: worktree.headSha,
          draftRevision: draft?.revision ?? 0, assignmentRevision: assignment?.revision ?? 0 })
      }}>{t('launch.confirm')}</button>
      <button type="button" className={css.taskAction} onClick={() => { select(null) }}>{t('pr.cancel')}</button>
    </div>
  </div>
}

function DraftDetails({ launch, task, readTaskDraft, readHistory, t }: Pick<TeamBoardProps, 'readTaskDraft' | 'readHistory' | 't'> & {
  launch: ((request: TeamSpecialistRequest) => void) | undefined
  task: VisibleTask
}) {
  const [view, setView] = useState<TeamDraftView | null>()
  const [refresh, setRefresh] = useState(0)
  useEffect(() => {
    let current = true
    const finish = (result: TeamDraftView | null): void => {
      if (current) setView(result?.taskRevision === task.revision ? result : null)
    }
    void readTaskDraft(task.id).then(finish, () => { finish(null) })
    return () => { current = false }
  }, [task.id, task.revision, readTaskDraft, refresh])

  const { draft, assignment, review, acceptance } = view ?? {}
  return (
    <div className={css.taskActions}>
      {view === null && <p className={css.actionFailure} role="alert">{t('draft.failed')}</p>}
      {draft && <details>
        <summary>{t('draft.result')} · {draft.authorName ?? draft.authorId}
          {draft.taskRevision !== (task.status === 'completed' ? task.revision - 1 : task.revision) && <> · {t('draft.outdated')}</>}
        </summary>
        <p className={css.description}>{draft.snapshot}</p>
      </details>}
      {assignment && <p className={css.description}>
        {t('draft.reviewer')} · {assignment.reviewerName ?? assignment.reviewerId}
        {assignment.stale && <> · {t('draft.outdated')}</>}
      </p>}
      {review && <>
        <strong>{t('draft.review')} · {review.reviewerName ?? review.reviewerId}
          {review.stale && <> · {t('draft.outdated')}</>}
        </strong>
        <p className={css.description}>{review.verdict}</p>
        {review.blocking?.length ? <>
          <strong>{t('draft.blocking')}</strong>
          <p className={css.description}>{review.blocking.join('\n')}</p>
        </> : null}
      </>}
      {acceptance && <>
        {acceptance.stale && <p className={css.stale} role="status" data-team-draft-stale>{t('draft.stale')}</p>}
        <strong>
          {t(acceptance.decision === 'accept' ? 'draft.accept' : 'draft.rework')} · {acceptance.acceptedByName ?? acceptance.acceptedBy}
        </strong>
        <p className={css.description}>{acceptance.summary}</p>
      </>}
      <button type="button" className={css.taskAction} disabled={view === undefined} aria-busy={view === undefined}
        onClick={() => { setView(undefined); setRefresh(value => value + 1) }}>
        {t('draft.refresh')}
      </button>
      {view && launch && <SpecialistActions key={task.worktree?.headSha} task={task} view={view} launch={launch} t={t} />}
      <TaskHistory task={task} readHistory={readHistory} t={t} />
    </div>
  )
}

/** Heading of one published plan above its first task; the plan's other tasks follow indented. */
function PlanHeader({ plan, t }: { plan: TeamPlanView; t: TeamBoardProps['t'] }) {
  return <li className={css.plan} data-team-plan={plan.id}>
    <p className={css.planRequest}>{plan.request}</p>
    <p><span className={css.ownerLabel}>{t('plan.goal')}: </span>{plan.goal}</p>
    <p><span className={css.ownerLabel}>{t('plan.criteria')}: </span>{plan.criteria}</p>
    <p className={css.progress}>{t('plan.steps', { done: plan.completed, total: plan.tasks.length })}</p>
  </li>
}

function TaskRow({
  canLaunch, inPlan, task, draftSeq, rootId, catalog, expanded, actions, onToggle, openOwnerChat, byId, buttons, openDependency, t,
}: Pick<TeamBoardProps, 't' | 'openOwnerChat'> & {
  /** Whether a plan heading precedes this task in the list. */
  inPlan: boolean
  byId: ReadonlyMap<TeamTaskId, VisibleTask>
  buttons: Map<TeamTaskId, HTMLButtonElement>
  openDependency: (id: TeamTaskId) => void
  task: VisibleTask
  canLaunch: boolean
  draftSeq: number | undefined
  rootId: SessionId
  catalog: readonly CatalogEntry[]
  expanded: boolean
  actions: Omit<TeamBoardActions, 'readUsage' | 'readRecovery' | 'readGoalReport'>
  onToggle: () => void
}) {
  const [stopRevision, setStopRevision] = useState<number | null>(null)
  const [editRevision, setEditRevision] = useState<number | null>(null)
  const [saving, setSaving] = useState(false)
  const changed = editRevision !== task.revision
  const [draft, setDraft] = useState('')
  const [choosingAssignee, setChoosingAssignee] = useState(false)
  const [outcome, setOutcome] = useState<CardOutcome>({ kind: 'none' })
  const owner = task.ownerName ?? task.ownerId ?? t('unowned')
  const blocked = task.status === 'pending' && !task.ready
  const overlap = task.status === 'pending' && task.writeScopeWarnings.length > 0
  const detailsId = `team-task-${rootId}-${task.id}`
  const candidates = catalog.filter(entry => entry.mode === 'continuable')
  /* v8 ignore next -- the test-environment CSS module proxy resolves every key; the fallback guards a missing export. */
  const criterionEditorClass = css.criterionEditor ?? ''
  const member = candidates.find(entry => entry.id === task.ownerId)
  const closePanels = (): void => {
    setEditRevision(null)
    setChoosingAssignee(false)
  }
  const run = (operation: Promise<string | null>, localized: (failure: string) => string): void => {
    setSaving(true)
    setOutcome({ kind: 'none' })
    void operation.then((failure) => {
      if (failure === null) closePanels()
      else setOutcome({ kind: 'failed', text: localized(failure) })
    }, (error: unknown) => {
      setOutcome({ kind: 'failed', text: localized(error instanceof Error ? error.message : String(error)) })
    }).finally(() => { setSaving(false) })
  }
  const save = (): void => {
    if (saving || changed) return
    run(actions.editTaskCriterion(task.id, draft, editRevision), failure => t('criterion.failed', { message: failure }))
  }
  return (
    <li className={inPlan ? css.taskInPlan : css.task} data-team-task={task.id} data-status={task.status} data-expanded={expanded}>
      <Tooltip label={task.subject} onlyWhenClipped disabled={expanded} delayMs={500} portal side="top">
        <button
          type="button"
          ref={(button) => {
            if (button) buttons.set(task.id, button)
            else buttons.delete(task.id)
          }}
          className={css.taskRow}
          aria-expanded={expanded}
          aria-controls={detailsId}
          onClick={() => { setStopRevision(null); onToggle() }}
        >
          <span className={css.glyph} role="img" aria-label={blocked ? t('blocked') : overlap ? t('writer.overlap') : t(statusKeys[task.status])}>
            <StateDot state={blocked || overlap ? 'warning' : dotStates[task.status]} />
          </span>
          <span className={css.subject}>{task.subject}</span>
          <span className={css.chevron} aria-hidden><IconChevronDownOutlineRegular size={14} /></span>
        </button>
      </Tooltip>
      {expanded && (
        <div className={css.details} id={detailsId} data-team-task-details>
          {task.description && <p className={css.description}>{task.description}</p>}
          {blocked && <div className={css.actionHint}>
            {t('blocked')}
            {task.blockedBy.map((id) => {
              const dependency = byId.get(id)
              if (dependency?.status === 'completed') return null
              return dependency
                ? <button type="button" className={css.dependency} key={id} onClick={() => { openDependency(id) }}>{dependency.subject}</button>
                : <div key={id}>{t('dependency.missing')}</div>
            })}
          </div>}
          {overlap && <p className={css.actionHint}>{t('writer.overlap')}</p>}
          <p className={css.owner} data-team-task-owner>
            <span className={css.ownerLabel}>{t('owner')}: </span>
            <Tooltip label={owner} onlyWhenClipped delayMs={500} portal side="top">
              <span className={css.ownerValue}>{owner}</span>
            </Tooltip>
          </p>
          {member && <button type="button" className={css.taskAction} onClick={() => {
            openOwnerChat({ parentSessionId: rootId, childSessionId: member.id, mode: 'continuable' })
          }}>{t('open.chat.owner', { name: entryName(member) })}</button>}
          {task.status === 'in_progress' && task.worktree && !task.worktree.commitPendingSha && task.handoff?.phase !== 'stopped' && (
            stopRevision === task.revision ? <div role="group" className={css.taskActions}>
              <p className={css.actionHint}>{t('writer.warn', { owner, task: task.subject })}</p>
              <div className={css.taskActionRow}>
                <button type="button" className={css.taskAction} disabled={saving} onClick={() => {
                  setStopRevision(null)
                  run(actions.stopWriter(task.id, stopRevision), failure => t('writer.failed', { message: failure }))
                }}>{t('writer.confirm')}</button>
                <button type="button" className={css.taskAction} onClick={() => { setStopRevision(null) }}>{t('pr.cancel')}</button>
              </div>
            </div> : <button type="button" className={css.taskAction} disabled={saving} onClick={() => {
              closePanels()
              setStopRevision(task.revision)
            }}>{t('writer.stop')}</button>
          )}
          {task.handoff && <p role="status" className={css.actionFailure}>
            {t(task.handoff.phase === 'stopping' ? 'checkout.stopping' : 'checkout.stopped')}
          </p>}
          {task.worktree?.commitPendingSha && <p role="alert" className={css.actionFailure}>
            {t('checkout.pending')} <code>{task.worktree.commitPendingSha}</code>
            <button type="button" className={css.taskAction} disabled={saving} onClick={() => {
              run(actions.reconcileCommit(task.id, task.revision), failure => t('checkout.failed', { message: failure }))
            }}>{t('checkout.verify')}</button>
          </p>}
          {task.worktree && <details className={css.checkout}>
            <summary>{t('checkout.title')} · {task.worktree.branch}</summary>
            <p>{task.worktree.path}</p>
            <p>{t('checkout.base')} <code>{task.worktree.baseSha}</code></p>
            <p>{t('checkout.head')} <code>{task.worktree.headSha}</code></p>
            {task.worktree.pullRequest && <p>{task.worktree.pullRequest}</p>}
          </details>}
          {task.status === 'completed' && task.worktree && !task.worktree.commitPendingSha
            && task.worktree.headSha !== task.worktree.baseSha && !task.worktree.pullRequest && (
            <TeamPullCard key={`${task.revision}:${task.worktree.headSha}`} task={task}
              checkout={task.worktree} pullRequest={actions.pullRequest} t={t} />
          )}
          <DraftDetails key={`${task.revision}:${draftSeq}`} task={task}
            launch={canLaunch && !saving && stopRevision !== task.revision
              ? (request) => { run(actions.launchSpecialist(request), message => t('launch.failed', { message })) }
              : undefined}
            readHistory={actions.readHistory} readTaskDraft={actions.readTaskDraft} t={t} />
          <div className={css.taskActions} data-team-task-actions
            hidden={!!task.worktree?.commitPendingSha || !!task.handoff || stopRevision === task.revision}>
            {editRevision !== null ? (
              <fieldset disabled={saving} className={css.editFields}>
                {changed && <p className={css.stale} role="alert">{t('criterion.changed')}</p>}
                <InlineEditor
                  value={draft} label={t('criterion.label')} className={criterionEditorClass}
                  onChange={setDraft}
                  onSave={save}
                  onCancel={() => { closePanels(); setOutcome({ kind: 'none' }) }}
                />
                <div className={css.taskActionRow}>
                  {changed ? <button type="button" className={css.taskAction}
                    onClick={() => { setEditRevision(task.revision); setOutcome({ kind: 'none' }) }}
                  >{t('criterion.rebase')}</button> : <button
                    type="button" className={css.taskAction} data-team-task-criterion-save
                    onClick={save}
                  >{t('criterion.save')}</button>}
                  <button
                    type="button" className={css.taskAction}
                    onClick={() => { closePanels(); setOutcome({ kind: 'none' }) }}
                  >{t('criterion.cancel')}</button>
                </div>
              </fieldset>
            ) : (
              <div className={css.taskActionRow}>
                <button
                  type="button" className={css.taskAction} data-team-task-criterion disabled={saving}
                  onClick={() => { setEditRevision(task.revision); setChoosingAssignee(false); setDraft(task.description); setOutcome({ kind: 'none' }) }}
                >{t('criterion.edit')}</button>
                {!task.worktree && candidates.length > 0 && (
                  <button
                    type="button" className={css.taskAction} data-team-task-reassign disabled={saving}
                    aria-expanded={choosingAssignee}
                    onClick={() => { setChoosingAssignee(value => !value); setEditRevision(null); setOutcome({ kind: 'none' }) }}
                  >{t('reassign.action')}</button>
                )}
              </div>
            )}
            {choosingAssignee && (
              <div
                className={css.assignees} role="group" aria-label={t('reassign.title')}
                data-team-task-assignees
                onKeyDown={(event) => { if (event.key === 'Escape') setChoosingAssignee(false) }}
              >
                {candidates.map(entry => (
                  <button
                    key={entry.id} type="button" className={css.taskAction}
                    data-team-task-assignee={entry.id}
                    onClick={() => { run(actions.reassignTask(task.id, entry.id, task.revision), failure => t('reassign.failed', { message: failure })); closePanels() }}
                  >{entryName(entry)}</button>
                ))}
                <p className={css.actionHint}>{t('reassign.hint')}</p>
              </div>
            )}
          </div>
          {outcome.kind === 'failed' && <p className={css.actionFailure} role="alert">{outcome.text}</p>}
        </div>
      )}
    </li>
  )
}

/** Render the tasks and their card actions; the enclosing subagent menu owns scrolling. */
export function TeamBoard({
  sessionId, useProjection, useSessions, readUsage, readRecovery, readGoalReport, reconcileCommit, stopWriter, reassignTask,
  launchSpecialist, editTaskCriterion, readTaskDraft, readHistory, pullRequest, openOwnerChat, t,
}: TeamBoardProps) {
  const team = useProjection('agentTeam')
  const coordinator = useSessions(state => state.byId[sessionId]?.projectionValues?.agentPreset === 'teamwork-coordinator')
  const catalog = useSessions(state => state.projectionsBySession[sessionId]?.values.subagentCatalog) as readonly CatalogEntry[] | undefined
  const hasMembers = (catalog?.length ?? 0) > 0
  const [buttons] = useState(() => new Map<TeamTaskId, HTMLButtonElement>())
  const [expandedTaskId, setExpandedTaskId] = useState<TeamTaskId | null>(null)
  const usage = <Usage key={sessionId} root={sessionId} catalog={catalog ?? []} readUsage={readUsage} t={t} />
  const report = team?.reportSeq === undefined ? null : <GoalReport key={`${sessionId}-${team.reportSeq}`}
    seq={team.reportSeq} readGoalReport={readGoalReport} t={t} />
  const tasks = team?.enabled ? team.tasks.filter((task): task is VisibleTask => task.status !== 'deleted') : []
  const failure = !team?.enabled || team.failure === undefined ? null : (
    <div className={css.error} role="alert"><StateDot state="error" />{t('failure', { message: team.failure })}</div>
  )
  if (!tasks.length) {
    if (failure || report) return <div className={css.board}>{failure}{report}{hasMembers && !failure && usage}</div>
    return hasMembers ? <div className={css.board}>{usage}</div> : null
  }
  const byId = new Map(tasks.map(task => [task.id, task]))
  const openDependency = (id: TeamTaskId): void => {
    buttons.get(id)?.focus()
    setExpandedTaskId(id)
  }
  const toggle = (task: VisibleTask): void => {
    const next = expandedTaskId === task.id ? null : task.id
    setExpandedTaskId(next)
  }
  const plans = new Map((team?.plans ?? []).map(plan => [plan.id, plan]))
  return (
    <section className={css.board} data-with-members={hasMembers} aria-label={t('trigger')} data-team-panel>
      <h3 className={css.header}>
        <span className={css.lead} aria-hidden><IconChecklistOutlineRegular size={14} /></span>
        <span className={css.title}>{t('tasks')}</span>
        <span className={css.progress}>{progressLabel(tasks, t)}</span>
      </h3>
      {failure}
      <ul className={css.tasks}>
        {planSections(tasks, plans).map(section => <Fragment key={section.plan?.id ?? section.tasks[0]?.id}>
          {section.plan && <PlanHeader plan={section.plan} t={t} />}
          {section.tasks.map(task => <TaskRow
            key={`${sessionId}:${task.id}`}
            task={task} rootId={sessionId} catalog={catalog ?? []}
            byId={byId} buttons={buttons} openDependency={openDependency} openOwnerChat={openOwnerChat}
            expanded={expandedTaskId === task.id} draftSeq={team?.draftSeq}
            canLaunch={coordinator && team?.enabled === true && !team.paused && !failure}
            actions={{ launchSpecialist,
              reconcileCommit, stopWriter, reassignTask, editTaskCriterion, readTaskDraft, readHistory, pullRequest }}
            onToggle={() => { toggle(task) }}
            t={t}
            inPlan={section.plan !== undefined}
          />)}
        </Fragment>)}
      </ul>
      <div className={css.tools}>
        {report}
        {usage}
        <Recovery key={`recovery-${sessionId}`} root={sessionId} catalog={catalog ?? []} tasks={tasks} readRecovery={readRecovery} t={t} />
      </div>
    </section>
  )
}
