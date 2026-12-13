/** Pure task-view derivation shared by the task board and the client projection. */

import type { TeamState } from './projection.ts'
import type { TeamPlanRecord, TeamPlanView, TeamTaskSnapshot, TeamTaskView } from './types.ts'

/**
 * Whether two normalized file or directory prefixes overlap on path components.
 * @param left - normalized write scope.
 * @param right - normalized write scope.
 * @returns whether either scope contains the other.
 */
function scopesOverlap(left: string, right: string): boolean {
  left = left.normalize('NFC').toUpperCase().normalize('NFC')
  right = right.normalize('NFC').toUpperCase().normalize('NFC')
  return left === right || left.startsWith(`${right}/`) || right.startsWith(`${left}/`)
}

/**
 * Compare paths conservatively on case-insensitive volumes.
 * @param left - first task's relative paths.
 * @param right - second task's relative paths.
 * @returns whether any pair shares a file or directory tree.
 */
export function writeScopesOverlap(left: readonly string[], right: readonly string[]): boolean {
  return left.some(a => right.some(b => scopesOverlap(a, b)))
}

/**
 * Whether every current blocker of one task completed.
 * @param state - Team state supplying sibling tasks.
 * @param task - durable task snapshot to test.
 * @returns whether the task has no incomplete blockers.
 */
export function taskReady(state: TeamState, task: TeamTaskSnapshot): boolean {
  return task.blockedBy.every(id => state.tasks.find(candidate => candidate.id === id)?.status === 'completed')
}

/**
 * Derive one task view with saved owner identity, readiness, and advisory write overlaps.
 * A committing caller may pass its pre-append state because `task` supplies the
 * new value explicitly; blocker readiness, and other task scopes
 * do not change when that snapshot is appended.
 * @param state - Team state supplying sibling tasks for readiness and overlap checks.
 * @param task - durable task snapshot to view.
 * @returns a detached task view.
 */
export function projectTaskView(state: TeamState, task: TeamTaskSnapshot): TeamTaskView {
  const worktree = state.worktrees?.find(record => record.taskId === task.id && record.ownerId === task.ownerId)
  const handoff = state.handoffs?.find(record => record.taskId === task.id && record.ownerId === task.ownerId)
  const pull = state.pulls?.find(record => record.taskId === task.id && record.taskRevision === task.revision)
  const plan = state.plans?.find(entry => entry.taskIds.includes(task.id))
  const warnings = new Set<string>()
  for (const other of state.tasks) {
    if (other.id === task.id || other.status !== 'in_progress') continue
    if (writeScopesOverlap(task.writeScopes, other.writeScopes)) {
      warnings.add(`write scopes overlap with ${other.id}`)
    }
  }
  return {
    id: task.id,
    revision: task.revision,
    subject: task.subject,
    description: task.description,
    ...task.priority && { priority: task.priority },
    status: task.status,
    blockedBy: [...task.blockedBy],
    writeScopes: [...task.writeScopes],
    ...task.ownerId === undefined ? {} : { ownerId: task.ownerId },
    ...task.ownerName === undefined ? {} : { ownerName: task.ownerName },
    ...plan && { planId: plan.id },
    ready: task.status === 'pending' && taskReady(state, task),
    writeScopeWarnings: [...warnings],
    ...handoff && { handoff: { ...handoff } },
    ...pull && { pull: structuredClone(pull) },
    ...worktree === undefined ? {} : { worktree: { ...worktree } },
  }
}

const rank = { high: 0, normal: 1, low: 2 }

/**
 * Order waiting tasks by priority, retaining creation order for ties and
 * leaving active and finished tasks in place. Dependencies still govern admission.
 * @param state - Saved task graph.
 * @returns Detached visible task views.
 */
export function projectTaskList(state: TeamState): TeamTaskView[] {
  const visible = state.tasks.filter(task => task.status !== 'deleted')
  const waiting = visible.filter(task => task.status === 'pending')
    .sort((a, b) => rank[a.priority ?? 'normal'] - rank[b.priority ?? 'normal'])
  let index = 0
  return visible.map(task => projectTaskView(state, task.status === 'pending' ? waiting[index++] as TeamTaskSnapshot : task))
}

/**
 * Derive one plan view with its non-deleted tasks in publication order.
 * @param state - Team state supplying the plan tasks.
 * @param plan - durable plan to view.
 * @returns a detached plan view.
 */
export function projectPlanView(state: TeamState, plan: TeamPlanRecord): TeamPlanView {
  const tasks = new Map(state.tasks.map(task => [task.id, task]))
  const members = plan.taskIds.flatMap((id) => {
    const task = tasks.get(id)
    /* v8 ignore next -- the fold stores every plan task before the plan record. */
    return task === undefined ? [] : [task]
  })
  return {
    id: plan.id,
    sourceMessageId: plan.sourceMessageId,
    request: plan.request,
    goal: plan.goal,
    criteria: plan.criteria,
    tasks: members.filter(task => task.status !== 'deleted').map(task => projectTaskView(state, task)),
    completed: members.filter(task => task.status === 'completed').length,
  }
}

/**
 * Derive every plan view in publication order.
 * @param state - Team state supplying the plan tasks.
 * @param plans - published plans of that state.
 * @returns detached plan views.
 */
export function projectPlanList(state: TeamState, plans: readonly TeamPlanRecord[]): TeamPlanView[] {
  return plans.map(plan => projectPlanView(state, plan))
}
