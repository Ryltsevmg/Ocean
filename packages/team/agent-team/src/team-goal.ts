/** Completion checks against the Lead's own goal and reviewed task history. */
import type { GoalRef } from '@ocean/ocean-goal'
import { draftView } from './draft-board.ts'
import type { TeamProjectionState } from './projection.ts'
import type { TeamGoalReport, TeamTaskId } from './types.ts'

/**
 * Check tasks worked on during this goal and their prerequisites. An accepted
 * combined result must postdate every input and the latest objective edit.
 * @param goal - current goal identity.
 * @param state - live Team projection.
 * @returns accepted versions, a refusal, or undefined for goals without Team work.
 */
export function evaluateTeamGoal(goal: GoalRef['id'], state: TeamProjectionState): Omit<TeamGoalReport, 'seq'> | string | undefined {
  const results: TeamGoalReport['results'] = []
  if (state.failure) return 'Check the unreadable Team history before completing the goal.'
  if (!state.tasks.length) return undefined
  const window = state.goalWindow
  if (window?.id !== goal) return 'Check the Team goal history before completing the goal.'
  const progress = new Map(state.progress?.map(row => [row.id, row]))
  const scope = new Set([...progress.values()].filter(row => row.worked !== undefined && row.worked > window.start).map(row => row.id))
  if (!scope.size) return undefined
  if (!state.enabled) return 'Enable the Team to verify the results before completing the goal.'
  const tasks = new Map(state.tasks.map(task => [task.id, task]))
  const inputs = new Set<TeamTaskId>()
  for (const id of scope) {
    const task = tasks.get(id)
    if (task?.status !== 'completed') return `Team task "${id}" is unfinished. Resolve it before completing the goal.`
    const result = draftView(state, task)
    if (!result.draft || result.acceptance?.decision !== 'accept' || result.acceptance.stale || !result.review || result.review.blocking?.length) {
      return `Reopen Team task "${id}" and obtain independent review and acceptance of its current result.`
    }
    const headSha = state.worktrees?.find(row => row.taskId === id)?.headSha
    const { summary, limitations, userDecisions } = result.acceptance
    results.push({
      id, subject: task.subject, criteria: task.description,
      originalCriteria: progress.get(id)?.originalCriteria ?? task.description,
      taskRevision: result.draft.taskRevision, draftRevision: result.draft.revision, evidence: result.draft.snapshot,
      reviewer: result.review.reviewerName ?? result.review.reviewerId, verdict: result.review.verdict, summary,
      ...headSha && { headSha }, ...limitations && { limitations }, ...userDecisions && { userDecisions },
    })
    for (const dependency of task.blockedBy) {
      scope.add(dependency)
      inputs.add(dependency)
      if ((progress.get(id)?.submitted ?? -1) <= (progress.get(dependency)?.completed ?? Infinity)) {
        return `Recheck Team task "${id}" against the latest completed inputs.`
      }
    }
  }
  const finals = [...scope].filter(id => !inputs.has(id))
  const [final] = finals
  if (!final || finals.length !== 1) return 'Complete a reviewed combined check with all independent Team results as dependencies.'
  if ((progress.get(final)?.submitted ?? -1) <= window.criteriaAt) return 'Repeat the final Team check against the updated goal.'
  return { original: window.original, objective: window.objective, results }
}
