/** Compare owned job registrations with current Host observations without controlling any execution. */
import { z } from 'zod'
import { brandString } from '@ocean/ocean-brand'
import type { JobId, JobView } from '@ocean/ocean-jobs'
import type { ProjectionDefinition } from '@ocean/ocean-session-projection'
import type { SessionId } from '@ocean/ocean-session'
import type { TeamRecovery, TeamTaskView } from './types.ts'

const execution = z.object({
  jobId: z.string().min(1).transform(value => brandString<JobId>(value)),
  startedAt: z.number().int().nonnegative(),
})
const stateSchema = z.strictObject({
  owner: z.string().min(1).transform(value => brandString<SessionId>(value)),
  inherited: z.number().int().nonnegative(),
  pending: z.array(execution.strict()),
  invalid: z.boolean(),
})

/** Minimal checkpoint. Labels, command lines, paths and outputs never enter the recovery report. */
export type TeamJobsState = z.infer<typeof stateSchema>

/** Keep only registrations without a matching producer-confirmed terminal record. */
export const teamJobsDefinition = {
  key: 'teamJobs',
  stateVersion: 1,
  stateSchema,
  init: (header, inherited) => ({ owner: header.id, inherited, pending: [], invalid: false }),
  apply(state: TeamJobsState, event): TeamJobsState {
    if (event.seq < state.inherited || (event.type !== 'job/registered' && event.type !== 'job/settled')) return state
    const parsed = execution.safeParse(event.data)
    if (!parsed.success || event.data.owner !== state.owner) return { ...state, invalid: true }
    const { jobId, startedAt } = parsed.data
    const index = state.pending.findIndex(row => row.jobId === jobId && row.startedAt === startedAt)
    if (event.type === 'job/settled' && z.literal(true).safeParse(event.data.producerReported).success) {
      return { ...state, pending: state.pending.filter((_, i) => i !== index) }
    }
    return index < 0 ? { ...state, pending: [...state.pending, parsed.data] } : state
  },
} satisfies ProjectionDefinition<'teamJobs', TeamJobsState>

/**
 * Count matching live jobs separately from unresolved or stopping executions.
 * @param owner - Session being inspected.
 * @param state - Its own open job records.
 * @param jobs - Current registry entries visible to the owner.
 * @returns Counts excluding unowned jobs and other sessions.
 */
export function observeJobs(
  owner: SessionId, state: TeamJobsState, jobs: readonly JobView[],
): { activeJobs: number; uncertainJobs: number } {
  const active = jobs.filter(job => job.owner === owner && (job.status === 'running' || job.status === 'stopping'))
  const missing = state.pending.filter(row => !active.some(job => job.id === row.jobId && job.startedAt === row.startedAt))
  return {
    activeJobs: active.filter(job => job.status === 'running').length,
    uncertainJobs: missing.length + active.filter(job => job.status === 'stopping').length,
  }
}

/**
 * Classify recorded work against the observed owner and checkout. A pause only blocks new starts.
 * @param task - Current board row.
 * @param member - Matching agent observation, if any.
 * @param paused - Whether new assignments are paused.
 * @param checkout - Observed Git state.
 * @returns Task status and any blocking uncertainty.
 */
export function recoveryTask(
  task: TeamTaskView, member: TeamRecovery['members'][number] | undefined, paused: boolean,
  checkout: TeamRecovery['tasks'][number]['checkout'],
): TeamRecovery['tasks'][number] {
  const row = { id: task.id, revision: task.revision, checkout }
  if (task.worktree?.commitPendingSha) return { ...row, phase: 'attention', reason: 'commit' }
  if (task.handoff?.phase === 'stopping') return { ...row, phase: 'attention', reason: 'handoff' }
  if (task.pull && ['publishing', 'creating', 'merging', 'changed'].includes(task.pull.phase)) {
    return { ...row, phase: 'attention', reason: 'pull' }
  }
  if (checkout === 'unknown') return { ...row, phase: 'attention', reason: 'checkout' }
  if (task.status === 'completed') return { ...row, phase: 'completed' }
  if (task.status === 'pending') return { ...row, phase: paused ? 'paused' : 'waiting' }
  if (task.handoff?.phase === 'stopped') return { ...row, phase: 'paused' }
  if (!member || member.phase === 'unknown' || member.uncertainJobs) return { ...row, phase: 'attention', reason: 'owner' }
  if (member.phase === 'running' || member.activeJobs) return { ...row, phase: 'running' }
  return paused ? { ...row, phase: 'paused' } : { ...row, phase: 'attention', reason: 'inactive' }
}
