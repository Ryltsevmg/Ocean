/** Goal completion checks against accepted Team task evidence. */
import { expect, it } from 'vitest'
import { SessionId } from '@ocean/ocean-session'
import { emptyTeamState, type TeamProjectionState } from '../src/projection.ts'
import { TeamId, TeamTaskId } from '../src/index.ts'
import type { TeamDraftFact, TeamTaskSnapshot, TeamWorktree } from '../src/types.ts'
import { evaluateTeamGoal } from '../src/team-goal.ts'

const ROOT = SessionId('lead')
const TEAM = TeamId('lead')
const GOAL = 'goal-1' as never
const WINDOW = { id: GOAL, original: 'initial objective', objective: 'current objective', start: 10, criteriaAt: 20 }
const REVIEWER = SessionId('reviewer')
const WORKER = SessionId('worker')

function task(overrides: Partial<TeamTaskSnapshot> = {}): TeamTaskSnapshot {
  return {
    id: TeamTaskId('task-1'), revision: 2, subject: 'Ship it', description: 'acceptance criteria',
    status: 'completed', blockedBy: [], writeScopes: [], ...overrides,
  }
}

function draftFacts(id: TeamTaskId, options: {
  acceptDecision?: 'accept' | 'rework'
  noDraft?: boolean
  noAssignment?: boolean
  noReview?: boolean
  noAcceptance?: boolean
  staleAcceptance?: boolean
  blocking?: string[]
  reviewerName?: string
  acceptedByName?: string
  limitations?: string
  userDecisions?: string
  authorName?: string
  snapshot?: string
  draftRevision?: number
} = {}): TeamDraftFact[] {
  const facts: TeamDraftFact[] = []
  const draftRevision = options.draftRevision ?? 1
  if (!options.noDraft) {
    facts.push({ kind: 'submit', draft: {
      revision: draftRevision, taskId: id, taskRevision: 1, authorId: WORKER, snapshot: options.snapshot ?? 'evidence',
      ...options.authorName === undefined ? {} : { authorName: options.authorName },
    } })
  }
  if (!options.noAssignment) {
    facts.push({ kind: 'assign', assignment: {
      revision: 1, taskId: id, taskRevision: 1, draftRevision, reviewerId: REVIEWER,
      ...options.reviewerName === undefined ? {} : { reviewerName: options.reviewerName },
    } })
  }
  if (!options.noAssignment && !options.noReview) {
    facts.push({ kind: 'review', review: {
      taskId: id, taskRevision: 1, draftRevision, assignmentRevision: 1, reviewerId: REVIEWER,
      verdict: 'verified',
      ...options.reviewerName === undefined ? {} : { reviewerName: options.reviewerName },
      ...options.blocking === undefined ? {} : { blocking: options.blocking },
    } })
  }
  if (!options.noAssignment && !options.noReview && !options.noAcceptance) {
    facts.push({ kind: 'accept', acceptance: {
      taskId: id,
      taskRevision: options.staleAcceptance ? 9 : 1,
      draftRevision,
      assignmentRevision: 1,
      decision: options.acceptDecision ?? 'accept',
      acceptedBy: ROOT,
      summary: 'accepted',
      ...options.acceptedByName === undefined ? {} : { acceptedByName: options.acceptedByName },
      ...options.limitations === undefined ? {} : { limitations: options.limitations },
      ...options.userDecisions === undefined ? {} : { userDecisions: options.userDecisions },
    } })
  }
  return facts
}

function worktree(id: TeamTaskId, headSha = 'a'.repeat(40)): TeamWorktree {
  return {
    taskId: id, taskRevision: 1, ownerId: WORKER, repository: '/repo', baseSha: 'b'.repeat(40),
    branch: 'team/task-1', path: '/repo/worktree', headSha,
  }
}

function state(overrides: Partial<TeamProjectionState> = {}): TeamProjectionState {
  return { ...emptyTeamState(ROOT), enabled: true, goalWindow: WINDOW, ...overrides }
}

function oneTask(overrides: Partial<TeamTaskSnapshot> = {}, facts = draftFacts(TeamTaskId('task-1')), extra: Partial<TeamProjectionState> = {}) {
  return state({
    tasks: [task(overrides)], drafts: [{ taskId: TeamTaskId('task-1'), ...foldFixture(facts) }], ...extra,
  })
}

/** Fold the fixture facts into one per-task facts record. */
function foldFixture(facts: readonly TeamDraftFact[]) {
  const result: { draft?: never; assignment?: never; review?: never; acceptance?: never } = {}
  for (const fact of facts) {
    if (fact.kind === 'submit') result.draft = fact.draft as never
    else if (fact.kind === 'assign') result.assignment = fact.assignment as never
    else if (fact.kind === 'review') result.review = fact.review as never
    else result.acceptance = fact.acceptance as never
  }
  return result
}

it('ignores goals without Team work and rejects unreadable or mismatched history', () => {
  expect(evaluateTeamGoal(GOAL, state({ failure: 'corrupt', tasks: [task()] })))
    .toBe('Check the unreadable Team history before completing the goal.')
  expect(evaluateTeamGoal(GOAL, state({ tasks: [] }))).toBeUndefined()
  expect(evaluateTeamGoal(GOAL, state({ tasks: [task()], goalWindow: undefined })))
    .toBe('Check the Team goal history before completing the goal.')
  expect(evaluateTeamGoal(GOAL, state({ tasks: [task()], goalWindow: { ...WINDOW, id: 'other' } })))
    .toBe('Check the Team goal history before completing the goal.')
  // No progress rows, no worked row, and a worked row at the window boundary all mean no Team scope.
  expect(evaluateTeamGoal(GOAL, state({ tasks: [task()] }))).toBeUndefined()
  expect(evaluateTeamGoal(GOAL, state({
    tasks: [task()],
    progress: [{ id: TeamTaskId('task-1'), originalCriteria: 'old', worked: WINDOW.start }],
  }))).toBeUndefined()
})

it('refuses disabled teams and unfinished or unverified task results', () => {
  const progress = [{ id: TeamTaskId('task-1'), originalCriteria: 'old', worked: WINDOW.start + 1 }]
  expect(evaluateTeamGoal(GOAL, oneTask({}, draftFacts(TeamTaskId('task-1')), { enabled: false, progress })))
    .toContain('Enable the Team')
  expect(evaluateTeamGoal(GOAL, oneTask({ status: 'pending' }, draftFacts(TeamTaskId('task-1')), { progress })))
    .toContain('unfinished')
  expect(evaluateTeamGoal(GOAL, state({
    tasks: [task()], progress: [{ id: TeamTaskId('missing'), originalCriteria: 'old', worked: 11 }],
  }))).toContain('unfinished')

  const variants: Array<Parameters<typeof draftFacts>[1]> = [
    { noDraft: true },
    { noAcceptance: true },
    { acceptDecision: 'rework' },
    { staleAcceptance: true },
    { noReview: true },
    { blocking: ['fails'] },
  ]
  for (const variant of variants) {
    const facts = draftFacts(TeamTaskId('task-1'), variant)
    expect(evaluateTeamGoal(GOAL, oneTask({}, facts, { progress }))).toContain('Reopen Team task')
  }
})

it('reports accepted final work with optional metadata and inherited criteria', () => {
  const id = TeamTaskId('task-1')
  const complete = oneTask({}, draftFacts(id, {
    reviewerName: 'reviewer-name', acceptedByName: 'lead-name', limitations: 'local only',
    userDecisions: 'skip release', authorName: 'worker-name', snapshot: 'exact evidence',
  }), {
    progress: [{ id, originalCriteria: 'original criteria', worked: 11, submitted: 30, completed: 12 }],
    worktrees: [worktree(id, 'c'.repeat(40))],
    reviewCheckouts: [{ taskId: id, reviewerId: REVIEWER, headSha: 'c'.repeat(40) }],
  })
  const result = evaluateTeamGoal(GOAL, complete)
  expect(result).toMatchObject({
    original: 'initial objective', objective: 'current objective',
    results: [{
      id, subject: 'Ship it', criteria: 'acceptance criteria', originalCriteria: 'original criteria',
      taskRevision: 1, draftRevision: 1, headSha: 'c'.repeat(40), evidence: 'exact evidence',
      reviewer: 'reviewer-name', verdict: 'verified', summary: 'accepted',
      limitations: 'local only', userDecisions: 'skip release',
    }],
  })

  const minimal = oneTask({}, draftFacts(id), {
    progress: [{ id, worked: 11, submitted: 21 } as never],
  })
  expect(evaluateTeamGoal(GOAL, minimal)).toMatchObject({
    results: [{
      originalCriteria: 'acceptance criteria', reviewer: REVIEWER,
      evidence: 'evidence',
    }],
  })
  expect(evaluateTeamGoal(GOAL, minimal)).not.toHaveProperty('results.0.headSha')
  expect(evaluateTeamGoal(GOAL, oneTask({}, draftFacts(id), {
    progress: [{ id, originalCriteria: 'criteria', worked: 11, submitted: 20 }],
  }))).toBe('Repeat the final Team check against the updated goal.')
  expect(evaluateTeamGoal(GOAL, oneTask({}, draftFacts(id), {
    progress: [{ id, originalCriteria: 'criteria', worked: 11 }],
  }))).toBe('Repeat the final Team check against the updated goal.')
})

it('requires completed dependencies that are newer than their inputs and one final result', () => {
  const id = TeamTaskId('task-1')
  const dep = TeamTaskId('task-2')
  const baseProgress = [
    { id, originalCriteria: 'dep criteria', worked: 11, submitted: 30, completed: 31 },
    { id: dep, originalCriteria: 'orig', worked: 11, submitted: 25, completed: 26 },
  ]
  const stale = state({
    tasks: [task({ blockedBy: [dep] }), task({ id: dep })],
    drafts: [
      { taskId: id, ...foldFixture(draftFacts(id)) },
      { taskId: dep, ...foldFixture(draftFacts(dep)) },
    ],
    progress: [
      { id, originalCriteria: 'criteria', worked: 11, submitted: 25, completed: 26 },
      { id: dep, originalCriteria: 'origin', worked: 11, submitted: 20, completed: 25 },
    ],
  })
  expect(evaluateTeamGoal(GOAL, stale)).toBe(`Recheck Team task "${id}" against the latest completed inputs.`)

  const unknownCompletion = state({
    tasks: [task({ blockedBy: [dep] }), task({ id: dep })],
    drafts: [
      { taskId: id, ...foldFixture(draftFacts(id)) },
      { taskId: dep, ...foldFixture(draftFacts(dep)) },
    ],
    progress: [{ id, originalCriteria: 'criteria', worked: 11, submitted: 30 }],
  })
  expect(evaluateTeamGoal(GOAL, unknownCompletion)).toContain('Recheck Team task')
  const unsubmitted = state({
    tasks: [task({ blockedBy: [dep] }), task({ id: dep })],
    drafts: [
      { taskId: id, ...foldFixture(draftFacts(id)) },
      { taskId: dep, ...foldFixture(draftFacts(dep)) },
    ],
    progress: [
      { id, originalCriteria: 'criteria', worked: 11 },
      { id: dep, originalCriteria: 'origin', worked: 11, submitted: 20, completed: 25 },
    ],
  })
  expect(evaluateTeamGoal(GOAL, unsubmitted)).toContain('Recheck Team task')

  const fresh = state({
    tasks: [task({ blockedBy: [dep] }), task({ id: dep })],
    drafts: [
      { taskId: id, ...foldFixture(draftFacts(id)) },
      { taskId: dep, ...foldFixture(draftFacts(dep)) },
    ],
    progress: baseProgress,
  })
  const report = evaluateTeamGoal(GOAL, fresh)
  expect(report).toMatchObject({ results: [{ id }, { id: dep }] })

  const parallel = state({
    tasks: [task(), task({ id: dep })],
    drafts: [
      { taskId: id, ...foldFixture(draftFacts(id)) },
      { taskId: dep, ...foldFixture(draftFacts(dep)) },
    ],
    progress: [
      { id, originalCriteria: 'criteria', worked: 11, submitted: 30 },
      { id: dep, originalCriteria: 'criteria', worked: 11, submitted: 30 },
    ],
  })
  expect(evaluateTeamGoal(GOAL, parallel)).toBe('Complete a reviewed combined check with all independent Team results as dependencies.')

  const cycle = state({
    tasks: [task({ blockedBy: [dep] }), task({ id: dep, blockedBy: [id] })],
    drafts: [
      { taskId: id, ...foldFixture(draftFacts(id)) },
      { taskId: dep, ...foldFixture(draftFacts(dep)) },
    ],
    progress: [
      { id, originalCriteria: 'criteria', worked: 11, submitted: 30, completed: 20 },
      { id: dep, originalCriteria: 'criteria', worked: 11, submitted: 30, completed: 20 },
    ],
  })
  expect(evaluateTeamGoal(GOAL, cycle)).toBe('Complete a reviewed combined check with all independent Team results as dependencies.')
})

it('exposes the Team identity used by empty projection state', () => {
  expect(TEAM).toBe(TeamId('lead'))
})
