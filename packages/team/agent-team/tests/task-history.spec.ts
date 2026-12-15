/** Task history folding: one row per relevant journal event with compact details. */
import { expect, it } from 'vitest'
import { SessionId } from '@ocean/ocean-session'
import { TeamId, TeamTaskId } from '../src/index.ts'
import { taskHistory } from '../src/task-history.ts'

const TEAM = TeamId('lead')
const OTHER_TEAM = TeamId('other')
const ID = TeamTaskId('task-1')
const OTHER_ID = TeamTaskId('task-2')
const ROOT = SessionId('lead')
const AUTHOR = SessionId('author')
const REVIEWER = SessionId('reviewer')

function event(seq: number, type: string, data: unknown) {
  return { seq, time: seq * 10, type, data } as never
}

const task = (overrides: Record<string, unknown> = {}) => ({
  id: ID, revision: 2, subject: 'subject', description: 'description', status: 'pending',
  blockedBy: [], writeScopes: [], ...overrides,
})

it('folds every task-related event and ignores foreign, deleted, inherited, or irrelevant records', () => {
  const events = [
    event(1, 'team/task', { teamId: TEAM, task: task() }),
    event(5, 'turn/start', {}),
    event(6, 'team/task', { teamId: OTHER_TEAM, task: task() }),
    event(7, 'team/task', { teamId: TEAM, task: task({ id: OTHER_ID }) }),
    event(8, 'team/task', { teamId: TEAM, task: task({ status: 'deleted' }) }),
    event(9, 'team/task', { teamId: TEAM, task: task() }),
    event(10, 'team/task', { teamId: TEAM, task: task({ status: 'completed', ownerName: 'owner-name' }) }),
    event(11, 'team/plan', { teamId: OTHER_TEAM, tasks: [task()] }),
    event(12, 'team/plan', { teamId: TEAM, tasks: [
      task({ status: 'deleted' }), task({ status: 'in_progress' }), task({ id: OTHER_ID }),
    ] }),
    event(13, 'team/draft', { teamId: OTHER_TEAM, fact: { kind: 'submit', draft: { taskId: ID } } }),
    event(14, 'team/draft', { teamId: TEAM, fact: {
      kind: 'submit', draft: { taskId: OTHER_ID, taskRevision: 1, revision: 1, authorId: AUTHOR, snapshot: 's' },
    } }),
    event(15, 'team/draft', { teamId: TEAM, fact: {
      kind: 'submit', draft: { taskId: ID, taskRevision: 1, revision: 1, authorId: AUTHOR, snapshot: 's' },
    } }),
    event(16, 'team/draft', { teamId: TEAM, fact: {
      kind: 'submit', draft: { taskId: ID, taskRevision: 1, revision: 2, authorId: AUTHOR, authorName: 'author-name', snapshot: 's' },
    } }),
    event(17, 'team/draft', { teamId: TEAM, fact: {
      kind: 'assign', assignment: { taskId: ID, taskRevision: 1, draftRevision: 2, revision: 1, reviewerId: REVIEWER },
    } }),
    event(18, 'team/draft', { teamId: TEAM, fact: {
      kind: 'assign', assignment: {
        taskId: ID, taskRevision: 1, draftRevision: 2, revision: 1, reviewerId: REVIEWER, reviewerName: 'reviewer-name',
      },
    } }),
    event(19, 'team/draft', { teamId: TEAM, fact: {
      kind: 'review', review: {
        taskId: ID, taskRevision: 1, draftRevision: 2, assignmentRevision: 1, reviewerId: REVIEWER, verdict: 'verified',
      },
    } }),
    event(20, 'team/draft', { teamId: TEAM, fact: {
      kind: 'review', review: {
        taskId: ID, taskRevision: 1, draftRevision: 2, assignmentRevision: 1, reviewerId: REVIEWER,
        reviewerName: 'reviewer-name', verdict: 'failed', blocking: ['first', 'second'],
      },
    } }),
    event(21, 'team/draft', { teamId: TEAM, fact: {
      kind: 'accept', acceptance: {
        taskId: ID, taskRevision: 1, draftRevision: 2, assignmentRevision: 1, decision: 'accept',
        acceptedBy: ROOT, summary: 'accepted summary',
      },
    } }),
    event(22, 'team/draft', { teamId: TEAM, fact: {
      kind: 'accept', acceptance: {
        taskId: ID, taskRevision: 1, draftRevision: 2, assignmentRevision: 1, decision: 'rework',
        acceptedBy: ROOT, acceptedByName: 'lead-name', summary: 'rework summary',
      },
    } }),
    event(23, 'team/worktree', { teamId: OTHER_TEAM, worktree: { taskId: ID, taskRevision: 1, commitPendingSha: 'p', headSha: 'h' } }),
    event(24, 'team/worktree', { teamId: TEAM, worktree: { taskId: OTHER_ID, taskRevision: 1, headSha: 'h' } }),
    event(25, 'team/worktree', { teamId: TEAM, worktree: { taskId: ID, taskRevision: 1, headSha: 'head-sha' } }),
    event(26, 'team/worktree', { teamId: TEAM, worktree: { taskId: ID, taskRevision: 2, commitPendingSha: 'pending-sha', headSha: 'head-sha' } }),
    event(27, 'team/review-checkout', { teamId: OTHER_TEAM, checkout: { taskId: ID, reviewerId: REVIEWER, headSha: 'h' } }),
    event(28, 'team/review-checkout', { teamId: TEAM, checkout: { taskId: OTHER_ID, reviewerId: REVIEWER, headSha: 'h' } }),
    event(29, 'team/review-checkout', { teamId: TEAM, checkout: { taskId: ID, reviewerId: REVIEWER, headSha: 'checkout-sha' } }),
    event(30, 'team/handoff', { teamId: OTHER_TEAM, handoff: { taskId: ID, taskRevision: 2, ownerId: ROOT, phase: 'stopping' } }),
    event(31, 'team/handoff', { teamId: TEAM, handoff: { taskId: OTHER_ID, taskRevision: 2, ownerId: ROOT, phase: 'stopping' } }),
    event(32, 'team/handoff', { teamId: TEAM, handoff: { taskId: ID, taskRevision: 2, ownerId: ROOT, phase: 'stopped' } }),
    event(33, 'team/pull', { teamId: OTHER_TEAM, pull: { taskId: ID, taskRevision: 2, phase: 'publishing', headSha: 'h' } }),
    event(34, 'team/pull', { teamId: TEAM, pull: { taskId: OTHER_ID, taskRevision: 2, phase: 'publishing', headSha: 'h' } }),
    event(35, 'team/pull', { teamId: TEAM, pull: { taskId: ID, taskRevision: 2, phase: 'published', headSha: 'pull-head' } }),
    event(36, 'team/pull', { teamId: TEAM, pull: {
      taskId: ID, taskRevision: 3, phase: 'tracking', headSha: 'pull-head',
      status: { number: 1, headSha: 'status-head', state: 'open', ci: 'pending', checks: [] },
    } }),
  ]
  const rows = taskHistory(events, 5, TEAM, ID)
  expect(rows.map(row => [row.seq, row.kind])).toEqual([
    [36, 'tracking'],
    [35, 'published'],
    [32, 'stopped'],
    [29, 'checkout'],
    [26, 'pendingCommit'],
    [25, 'head'],
    [22, 'rework'],
    [21, 'accept'],
    [20, 'review'],
    [19, 'review'],
    [18, 'reviewer'],
    [17, 'reviewer'],
    [16, 'result'],
    [15, 'result'],
    [12, 'in_progress'],
    [10, 'completed'],
    [9, 'pending'],
  ])
  expect(rows.find(row => row.seq === 36)).toMatchObject({ detail: 'status-head', revision: 3 })
  expect(rows.find(row => row.seq === 35)).toMatchObject({ detail: 'pull-head' })
  expect(rows.find(row => row.seq === 32)).toMatchObject({ revision: 2 })
  expect(rows.find(row => row.seq === 29)).toMatchObject({ detail: 'checkout-sha' })
  expect(rows.find(row => row.seq === 26)).toMatchObject({ detail: 'pending-sha', revision: 2 })
  expect(rows.find(row => row.seq === 25)).toMatchObject({ detail: 'head-sha', revision: 1 })
  expect(rows.find(row => row.seq === 22)).toMatchObject({ actor: 'lead-name', detail: 'rework summary' })
  expect(rows.find(row => row.seq === 21)).toMatchObject({ detail: 'accepted summary' })
  expect(rows.find(row => row.seq === 20)).toMatchObject({ actor: 'reviewer-name', detail: 'failed\nfirst\nsecond' })
  expect(rows.find(row => row.seq === 19)).toMatchObject({ actor: REVIEWER, detail: 'verified' })
  expect(rows.find(row => row.seq === 18)).toMatchObject({ actor: 'reviewer-name' })
  expect(rows.find(row => row.seq === 17)).toMatchObject({ actor: REVIEWER })
  expect(rows.find(row => row.seq === 16)).toMatchObject({ actor: 'author-name', detail: '#2' })
  expect(rows.find(row => row.seq === 15)).toMatchObject({ actor: AUTHOR, detail: '#1' })
  expect(rows.find(row => row.seq === 10)).toMatchObject({ actor: 'owner-name', detail: 'description' })
  expect(rows.find(row => row.seq === 9)).not.toHaveProperty('actor')
})
