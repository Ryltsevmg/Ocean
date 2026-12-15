/** Job execution identity, interrupted work and retained project status. */
import { Context } from '@deepseek-ai/cordis'
import { JobId } from '@ocean/ocean-jobs/brand'
import SessionStore, { SessionId, SessionLogOffset } from '@ocean/ocean-session'
import SessionProjectionRegistry from '@ocean/ocean-session-projection'
import { expect, it, onTestFinished } from 'vitest'
import { observeJobs, recoveryTask, teamJobsDefinition } from '../src/team-recovery.ts'
import { TeamTaskId, type TeamTaskView } from '../src/types.ts'

it('matches job lifetime and owner after restart, skipping copied history and forced settlements', async () => {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjectionRegistry)
  const registry = ctx.sessionProjections
  const jobs = await registry.register(teamJobsDefinition)
  const session = ctx.sessions.create()
  const owner = session.header.id
  const jobId = JobId('bash-a')
  const data = { owner, jobId, startedAt: 10, kind: 'bash', label: 'private label' }
  const registered = session.append('job/registered', data)
  const rows = registry.checkpoint(session)
  const settled = session.append('job/settled', {
    ...data, cause: 'teardown', status: 'failed', producerReported: false, finishedAt: 12,
  })
  const state = jobs.stateOf(session)
  expect(state.pending).toEqual([{ jobId, startedAt: 10 }])
  const events = [registered, settled]
  for (const checkpoint of [{}, rows, { teamJobs: { ...rows.teamJobs!, ver: 0 } }]) {
    const offset = registry.restoreFloor(checkpoint)!
    const restored = registry.restore(checkpoint, events.slice(offset), offset, session.header, SessionLogOffset(0))
    expect(teamJobsDefinition.stateSchema.parse(restored.checkpoint.teamJobs!.val)).toEqual(state)
  }
  const fork = registry.restore({}, events, SessionLogOffset(0), session.header, SessionLogOffset(2))
  expect(teamJobsDefinition.stateSchema.parse(fork.checkpoint.teamJobs!.val).pending).toEqual([])
  const live = { ...data, id: jobId, status: 'running' as const, output: { total: 0, earliest: 0, spillPaths: [] } }
  expect(observeJobs(owner, state, [live])).toEqual({ activeJobs: 1, uncertainJobs: 0 })
  expect(observeJobs(owner, state, [{ ...live, status: 'stopping' }])).toEqual({ activeJobs: 0, uncertainJobs: 1 })
  expect(observeJobs(owner, state, [{ ...live, startedAt: 20 }, { ...live, owner: SessionId('other') }]))
    .toEqual({ activeJobs: 1, uncertainJobs: 1 })
  session.append('job/registered', { ...data, owner: SessionId('other') })
  expect(jobs.stateOf(session).invalid).toBe(true)
})

it('keeps running work visible during pauses and flags unresolved publication before completion', () => {
  const ownerId = SessionId('writer')
  const task: TeamTaskView = {
    id: TeamTaskId('task-1'), status: 'in_progress', revision: 2, ownerId, subject: 'Fix', description: 'Test',
    ready: false, blockedBy: [], writeScopes: [], writeScopeWarnings: [],
  }
  const member = { id: ownerId, phase: 'idle' as const, activeJobs: 0, uncertainJobs: 0 }
  expect(recoveryTask(task, member, false, 'clean').reason).toBe('inactive')
  expect(recoveryTask(task, { ...member, activeJobs: 1 }, true, 'dirty').phase).toBe('running')
  expect(recoveryTask(task, member, true, 'unknown').reason).toBe('checkout')
  expect(recoveryTask({ ...task, status: 'pending' }, member, true, 'none').phase).toBe('paused')
  const handoff = { ownerId, taskId: task.id, taskRevision: 2, phase: 'stopping' as const }
  expect(recoveryTask({ ...task, handoff }, member, false, 'clean').reason).toBe('handoff')
  expect(recoveryTask({ ...task, handoff: { ...handoff, phase: 'stopped' } }, member, false, 'clean').phase).toBe('paused')
  const completed = { ...task, status: 'completed' as const }
  expect(recoveryTask(completed, member, false, 'clean').phase).toBe('completed')
  for (const phase of ['creating', 'publishing', 'merging', 'changed'] as const) {
    const pull = { taskId: task.id, taskRevision: 2, headSha: 'a'.repeat(40), repository: 'org/repo', base: 'main', phase }
    expect(recoveryTask({ ...completed, pull }, member, false, 'clean')).toMatchObject({ phase: 'attention', reason: 'pull' })
  }
  const worktree = {
    taskId: task.id, taskRevision: 2, ownerId, repository: '/repo', baseSha: 'a'.repeat(40),
    branch: 'team/task-1', path: '/repo/worktree', headSha: 'b'.repeat(40), commitPendingSha: 'c'.repeat(40),
  }
  expect(recoveryTask({ ...task, worktree }, member, false, 'clean')).toMatchObject({ phase: 'attention', reason: 'commit' })
  expect(recoveryTask(task, member, false, 'clean')).toMatchObject({ phase: 'attention', reason: 'inactive' })
  expect(recoveryTask(task, member, true, 'clean')).toMatchObject({ phase: 'paused' })
  expect(recoveryTask(task, undefined, false, 'clean')).toMatchObject({ phase: 'attention', reason: 'owner' })
  expect(recoveryTask(task, { ...member, phase: 'unknown' }, false, 'clean')).toMatchObject({ phase: 'attention', reason: 'owner' })
  expect(recoveryTask(task, { ...member, uncertainJobs: 1 }, false, 'clean')).toMatchObject({ phase: 'attention', reason: 'owner' })
  expect(recoveryTask({ ...task, status: 'pending' }, member, false, 'none')).toMatchObject({ phase: 'waiting' })
})
