import { useState } from 'react'
import type { SessionId } from '@ocean/ocean-session/types'
import type { TeamDraftView, TeamTaskView, TeamTaskId } from '@ocean/ocean-agent-team/client'
import type {} from '@ocean/ocean-api-session-controller/client'
import {
  IconChecklistOutlineRegular, IconChevronDownOutlineRegular, InlineEditor,
  StateDot, Tooltip, type StateDotState,
} from '@ocean/ocean-client-ui-primitives'
import type { PropsLocale, PropsRuntime } from '@ocean/ocean-client-ui-slots'
import type {} from '@ocean/ocean-client-ui-subagent/client'
import type {} from '@ocean/ocean-client-ui-conversation/client'
import { NS, type TeamKey } from './locales.ts'
import css from './TeamBoard.module.css'

/** Board mutations the Client plugin supplies; null means success, otherwise the failure message. */
export interface TeamBoardActions {
  /** Reassign one task to a live continuable descendant of the root. */
  reassignTask: (taskId: TeamTaskId, owner: SessionId, expectedRevision: number) => Promise<string | null>
  /** Replace one task's description (criterion) on a new revision. */
  editTaskCriterion: (taskId: TeamTaskId, description: string, expectedRevision: number) => Promise<string | null>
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

function progressLabel(tasks: readonly VisibleTask[], t: TeamBoardProps['t']): string {
  const completed = tasks.filter(task => task.status === 'completed').length
  const active = tasks.filter(task => task.status === 'in_progress').length
  const pending = tasks.length - completed - active
  return [
    ...completed > 0 ? [t('progress.completed', { count: completed })] : [],
    ...active > 0 ? [t('progress.active', { count: active })] : [],
    ...pending > 0 ? [t('progress.pending', { count: pending })] : [],
  ].join('\u2002·\u2002')
}

/** One localized operation outcome; `text` is already rendered through the dictionary. */
type CardOutcome = { readonly kind: 'none' } | { readonly kind: 'failed'; readonly text: string }

function entryName(entry: CatalogEntry): string {
  /* v8 ignore next: chooser candidates are continuable entries whose nonempty
     label is schema-guaranteed, so the id fallback has no live chooser path. */
  return entry.name ?? entry.label ?? entry.id
}

function TaskRow({ task, rootId, catalog, staleAcceptance, expanded, actions, onToggle, t }: Pick<TeamBoardProps, 't'> & {
  task: VisibleTask
  rootId: SessionId
  catalog: readonly CatalogEntry[]
  staleAcceptance: boolean
  expanded: boolean
  actions: TeamBoardActions
  onToggle: () => void
}) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const [choosingAssignee, setChoosingAssignee] = useState(false)
  const [outcome, setOutcome] = useState<CardOutcome>({ kind: 'none' })
  const owner = task.ownerName ?? task.ownerId ?? t('unowned')
  const blocked = task.status === 'pending' && !task.ready
  const detailsId = `team-task-${rootId}-${task.id}`
  const candidates = catalog.filter(entry => entry.mode === 'continuable')
  /* v8 ignore next -- the test-environment CSS module proxy resolves every key; the fallback guards a missing export. */
  const criterionEditorClass = css.criterionEditor ?? ''
  const closePanels = (): void => {
    setEditing(false)
    setChoosingAssignee(false)
  }
  const report = (failure: string | null, localized: string): void => {
    setOutcome(failure === null ? { kind: 'none' } : { kind: 'failed', text: localized })
  }
  const run = (operation: Promise<string | null>, localized: (failure: string) => string): void => {
    void operation.then((failure) => { report(failure, failure === null ? '' : localized(failure)) }, (error: unknown) => {
      const message = error instanceof Error ? error.message : String(error)
      report(message, localized(message))
    })
  }
  return (
    <li className={css.task} data-team-task={task.id} data-status={task.status} data-expanded={expanded}>
      <Tooltip label={task.subject} onlyWhenClipped disabled={expanded} delayMs={500} portal side="top">
        <button
          type="button"
          className={css.taskRow}
          aria-expanded={expanded}
          aria-controls={detailsId}
          onClick={onToggle}
        >
          <span className={css.glyph} role="img" aria-label={blocked ? t('blocked') : t(statusKeys[task.status])}>
            <StateDot state={blocked ? 'warning' : dotStates[task.status]} />
          </span>
          <span className={css.subject}>{task.subject}</span>
          <span className={css.chevron} aria-hidden><IconChevronDownOutlineRegular size={14} /></span>
        </button>
      </Tooltip>
      {expanded && (
        <div className={css.details} id={detailsId} data-team-task-details>
          {task.description && <p className={css.description}>{task.description}</p>}
          <p className={css.owner} data-team-task-owner>
            <span className={css.ownerLabel}>{t('owner')}: </span>
            <Tooltip label={owner} onlyWhenClipped delayMs={500} portal side="top">
              <span className={css.ownerValue}>{owner}</span>
            </Tooltip>
          </p>
          {staleAcceptance && <p className={css.stale} role="status" data-team-draft-stale>{t('draft.stale')}</p>}
          <div className={css.taskActions} data-team-task-actions>
            {editing ? (
              <>
                <InlineEditor
                  value={draft} label={t('criterion.label')} className={criterionEditorClass}
                  onChange={setDraft}
                  onSave={() => { run(actions.editTaskCriterion(task.id, draft, task.revision), failure => t('criterion.failed', { message: failure })); closePanels() }}
                  onCancel={() => { closePanels(); setOutcome({ kind: 'none' }) }}
                />
                <div className={css.taskActionRow}>
                  <button
                    type="button" className={css.taskAction} data-team-task-criterion-save
                    onClick={() => { run(actions.editTaskCriterion(task.id, draft, task.revision), failure => t('criterion.failed', { message: failure })); closePanels() }}
                  >{t('criterion.save')}</button>
                  <button
                    type="button" className={css.taskAction}
                    onClick={() => { closePanels(); setOutcome({ kind: 'none' }) }}
                  >{t('criterion.cancel')}</button>
                </div>
              </>
            ) : (
              <div className={css.taskActionRow}>
                <button
                  type="button" className={css.taskAction} data-team-task-criterion
                  onClick={() => { setEditing(true); setChoosingAssignee(false); setDraft(task.description); setOutcome({ kind: 'none' }) }}
                >{t('criterion.edit')}</button>
                {candidates.length > 0 && (
                  <button
                    type="button" className={css.taskAction} data-team-task-reassign
                    aria-expanded={choosingAssignee}
                    onClick={() => { setChoosingAssignee(value => !value); setEditing(false); setOutcome({ kind: 'none' }) }}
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
            {outcome.kind === 'failed' && <p className={css.actionFailure} role="alert">{outcome.text}</p>}
          </div>
        </div>
      )}
    </li>
  )
}

/** Render the tasks and their card actions; the enclosing subagent menu owns scrolling. */
export function TeamBoard({ sessionId, useProjection, useSessions, reassignTask, editTaskCriterion, readTaskDraft, t }: TeamBoardProps) {
  const team = useProjection('agentTeam')
  const catalog = useSessions(state => state.projectionsBySession[sessionId]?.values.subagentCatalog) as readonly CatalogEntry[] | undefined
  const hasMembers = (catalog?.length ?? 0) > 0
  const [expandedTaskId, setExpandedTaskId] = useState<TeamTaskId | null>(null)
  const [staleAcceptances, setStaleAcceptances] = useState<Partial<Record<TeamTaskId, boolean>>>({})
  if (!team?.enabled) return null
  const tasks = team.tasks.filter((task): task is VisibleTask => task.status !== 'deleted')
  const failure = team.failure === undefined ? null : (
    <div className={css.error} role="alert"><StateDot state="error" />{t('failure', { message: team.failure })}</div>
  )
  if (tasks.length === 0) return failure === null ? null : <div className={css.board}>{failure}</div>
  const toggle = (task: VisibleTask): void => {
    const next = expandedTaskId === task.id ? null : task.id
    setExpandedTaskId(next)
    if (next === task.id) {
      void readTaskDraft(task.id).then((view) => {
        setStaleAcceptances(current => ({ ...current, [task.id]: view?.acceptance?.stale === true }))
      }, () => {
        setStaleAcceptances(current => ({ ...current, [task.id]: false }))
      })
    }
  }
  return (
    <section className={css.board} data-with-members={hasMembers} aria-label={t('trigger')} data-team-panel>
      <h3 className={css.header}>
        <span className={css.lead} aria-hidden><IconChecklistOutlineRegular size={14} /></span>
        <span className={css.title}>{t('tasks')}</span>
        <span className={css.progress}>{progressLabel(tasks, t)}</span>
      </h3>
      {failure}
      <ul className={css.tasks}>
        {tasks.map(task => (
          <TaskRow
            key={task.id} task={task} rootId={sessionId} catalog={catalog ?? []}
            staleAcceptance={staleAcceptances[task.id] === true}
            expanded={expandedTaskId === task.id}
            actions={{ reassignTask, editTaskCriterion, readTaskDraft }}
            onToggle={() => { toggle(task) }}
            t={t}
          />
        ))}
      </ul>
    </section>
  )
}
