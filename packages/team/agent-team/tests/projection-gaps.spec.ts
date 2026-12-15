/** Projection edge transitions: goal clear, invalid handoffs, progress fallback, and writer replacement. */
import { expect, it } from 'vitest'
import { SessionId, SessionLogOffset } from '@ocean/ocean-session'
import { TeamId, TeamTaskId } from '../src/index.ts'
import { teamProjectionDefinition, type TeamProjectionState } from '../src/projection.ts'
import type { TeamTaskSnapshot, TeamWorktree } from '../src/types.ts'

const ROOT = SessionId('lead')
const TEAM = TeamId('lead')
const ID = TeamTaskId('task-1')
const OTHER_ID = TeamTaskId('task-2')
const OLD_OWNER = SessionId('old-owner')
const NEW_OWNER = SessionId('new-owner')

function event(seq: number, type: string, data: unknown) {
  return { seq, time: seq * 10, type, data } as never
}

function task(overrides: Partial<TeamTaskSnapshot> = {}): TeamTaskSnapshot {
  return {
    id: ID, revision: 2, subject: 'Subject', description: 'Criteria', status: 'in_progress',
    ownerId: OLD_OWNER, blockedBy: [], writeScopes: [], ...overrides,
  }
}

function worktree(ownerId: SessionId, taskId = ID): TeamWorktree {
  return {
    taskId, taskRevision: 2, ownerId, repository: '/repo', baseSha: 'a'.repeat(40), headSha: 'b'.repeat(40),
    path: '/repo/worktree', branch: `codex/team-${'c'.repeat(32)}`,
  }
}

function base(overrides: Partial<TeamProjectionState> = {}): TeamProjectionState {
  return { ...teamProjectionDefinition.init({ id: ROOT } as never, SessionLogOffset(0)), ...overrides }
}

it('clears an active goal window without touching task evidence', () => {
  const state = base({
    tasks: [task()],
    goalWindow: { id: 'goal', original: 'old', objective: 'new', start: 1, criteriaAt: 2 },
  })
  const next = teamProjectionDefinition.apply(state, event(3, 'goal/change', { operation: 'clear' }))
  expect(next.goalWindow).toBeUndefined()
  expect(next.tasks).toEqual(state.tasks)
  expect(next.failure).toBeUndefined()
})

it('rejects a handoff that does not match the current assignment', () => {
  const state = base({ tasks: [task()] })
  const next = teamProjectionDefinition.apply(state, event(3, 'team/handoff', {
    version: 1, teamId: TEAM,
    handoff: { taskId: ID, taskRevision: 2, ownerId: OLD_OWNER, phase: 'stopping' },
  }))
  expect(next.failure).toBe('writer stop does not match the current assignment')
})

it('rejects progress folds that have no original task criteria', () => {
  const state = base({ tasks: [task()] })
  const next = teamProjectionDefinition.apply(state, event(3, 'team/task', {
    version: 2, teamId: TEAM, task: task({ revision: 3, status: 'completed' }),
  }))
  expect(next.failure).toBe('missing original Team task criteria')
})

it('rejects a draft fact when the task has no original progress criteria', () => {
  const state = base({ tasks: [task()] })
  const next = teamProjectionDefinition.apply(state, event(3, 'team/draft', {
    version: 1, teamId: TEAM,
    fact: { kind: 'submit', draft: { revision: 1, taskId: ID, taskRevision: 2, authorId: OLD_OWNER, snapshot: 's' } },
  }))
  expect(next.failure).toBe('missing original Team task criteria')
})

it('rejects an invalid replacement of a retired writer', () => {
  const state = base({
    tasks: [task()],
    handoffs: [{ taskId: ID, taskRevision: 2, ownerId: OLD_OWNER, phase: 'stopped' }],
    worktrees: [worktree(OLD_OWNER)],
    progress: [{ id: ID, originalCriteria: 'Criteria', worked: 1 }],
  })
  const next = teamProjectionDefinition.apply(state, event(4, 'team/task', {
    version: 2, teamId: TEAM, task: task({ revision: 3, ownerId: NEW_OWNER, status: 'pending' }),
  }))
  expect(next.failure).toBe('invalid replacement of a retired writer')
})

it('replaces a retired writer and preserves only unrelated checkouts and readers', () => {
  const shared = {
    tasks: [task()],
    handoffs: [{ taskId: ID, taskRevision: 2, ownerId: OLD_OWNER, phase: 'stopped' as const }],
    worktrees: [worktree(OLD_OWNER), worktree(OLD_OWNER, OTHER_ID)],
    progress: [{ id: ID, originalCriteria: 'Criteria', worked: 1 }],
  }
  const next = teamProjectionDefinition.apply(base({
    ...shared,
    reviewCheckouts: [
      { taskId: ID, reviewerId: SessionId('reader-1'), headSha: 'b'.repeat(40) },
      { taskId: OTHER_ID, reviewerId: SessionId('reader-2'), headSha: 'b'.repeat(40) },
    ],
  }), event(5, 'team/task', {
    version: 2, teamId: TEAM, task: task({ revision: 3, ownerId: NEW_OWNER }),
  }))
  expect(next.failure).toBeUndefined()
  expect(next.worktrees).toEqual([
    { ...worktree(NEW_OWNER), taskRevision: 3 },
    worktree(OLD_OWNER, OTHER_ID),
  ])
  expect(next.reviewCheckouts).toEqual([
    { taskId: OTHER_ID, reviewerId: SessionId('reader-2'), headSha: 'b'.repeat(40) },
  ])

  const withoutReaders = teamProjectionDefinition.apply(base(shared), event(6, 'team/task', {
    version: 2, teamId: TEAM, task: task({ revision: 3, ownerId: NEW_OWNER }),
  }))
  expect(withoutReaders.failure).toBeUndefined()
  expect(withoutReaders.reviewCheckouts).toBeUndefined()
})
