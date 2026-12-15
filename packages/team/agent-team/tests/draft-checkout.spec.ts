/** A reviewer must have been launched for the exact submitted commit. */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import AgentLoop from '@ocean/ocean-agent-loop'
import { mountAgentLoopTestDependencies } from '@ocean/ocean-agent-loop-testkit'
import SandboxPolicyService from '@ocean/ocean-sandbox-policy'
import { SessionId } from '@ocean/ocean-session'
import * as JsonlSessionPersistence from '@ocean/ocean-session-persistence-jsonl'
import SubagentService from '@ocean/ocean-subagent'
import * as SubagentSpawn from '@ocean/ocean-subagent-spawn-in-process'
import { expect, it, onTestFinished, vi } from 'vitest'
import { MockAdapter } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { mountWorkingDirectoryFixture } from '../../../subagent/subagent/tests/working-directory-fixture.ts'
import { assertReviewCheckout } from '../src/draft-board.ts'
import { emptyTeamState } from '../src/projection.ts'
import TeamService, { TeamError, TeamId, TeamTaskId } from '../src/index.ts'
import type { TeamPullRequest, TeamPullStatus } from '../src/types.ts'
import * as github from '../src/team-github.ts'
import * as publication from '../src/team-publish.ts'
import * as git from '../src/team-worktree.ts'
import { TestSessionQuery } from './test-session-query.ts'

const signal = new AbortController().signal
const receipt = { begin() {}, recordUnconfirmed: () => false }
const baseSha = 'a'.repeat(40)
const initial = 'b'.repeat(40)
const changed = 'c'.repeat(40)

it('requires the same owner, task, reviewer and confirmed SHA in the saved checkout facts', () => {
  const taskId = TeamTaskId('task-1')
  const ownerId = SessionId('writer')
  const reviewerId = SessionId('reader')
  const checkout = {
    taskId, ownerId, taskRevision: 2, baseSha, headSha: initial,
    repository: '/repo', path: '/repo/.git/checkout', branch: 'codex/team-' + '1'.repeat(32),
  }
  const draft = { taskId, revision: 1, taskRevision: 2, authorId: ownerId, snapshot: 'fix' }
  const state = { ...emptyTeamState(SessionId('lead')), worktrees: [checkout], drafts: [{ taskId, draft }] }
  expect(() => { assertReviewCheckout(state, taskId, ownerId) }).toThrow(/own commit/)
  expect(() => { assertReviewCheckout({ ...state, drafts: [] }, taskId, reviewerId) }).toThrow(/new draft/)
  const prior = { ...draft, authorId: SessionId('prior') }
  expect(() => { assertReviewCheckout({ ...state, drafts: [{ taskId, draft: prior }] }, taskId, reviewerId) }).toThrow(/new draft/)
  const pending = { ...state, worktrees: [{ ...checkout, commitPendingSha: changed }] }
  expect(() => { assertReviewCheckout(pending, taskId, reviewerId) }).toThrow(/confirm the writer commit/)
  const launch = { taskId, reviewerId, headSha: initial }
  for (const change of [{ taskId: TeamTaskId('other') }, { reviewerId: SessionId('other') }, { headSha: changed }]) {
    const stale = { ...state, reviewCheckouts: [{ ...launch, ...change }] }
    expect(() => { assertReviewCheckout(stale, taskId, reviewerId) }).toThrow(/start a reviewer/)
  }
})

async function fixture(headSha = initial) {
  const root = await mkdtemp(join(tmpdir(), 'team-review-'))
  const ctx = new Context()
  onTestFinished(async () => {
    vi.restoreAllMocks()
    await ctx.fiber.dispose()
    await rm(root, { recursive: true, force: true })
  })
  await mountAgentLoopTestDependencies(ctx)
  await mountWorkingDirectoryFixture(ctx)
  await ctx.plugin(JsonlSessionPersistence, { root })
  await ctx.plugin(TestSessionQuery)
  await ctx.plugin(SandboxPolicyService, { mode: 'read-only' })
  await ctx.plugin(AgentLoop, { agents: [] })
  await ctx.plugin(SubagentService)
  await ctx.plugin(SubagentSpawn, { providerName: 'spawn' })
  await ctx.plugin(TeamService)
  ctx.llm.registerAdapter(['mock'], new MockAdapter(['hang', 'hang']))
  const lead = await ctx.agentLoop.create(SessionId('lead'), { provider: 'mock', model: 'mock' })
  const spec = { provider: 'spawn', label: 'review', parent: lead, signal, delivery: 'parent' as const,
    prompt: [{ type: 'text' as const, text: 'check result' }] }
  const writer = await ctx.subagents.startActivation({ ...spec, label: 'writer' })
  const owner = ctx.agents.get(writer.childId)!
  const taskId = TeamTaskId('task-1')
  const teamId = TeamId(lead.id)
  function commit(revision: number, sha: string) {
    lead.session.append('team/task', { version: 2, teamId, task: {
      id: taskId, revision, subject: 'fix', description: 'fix', status: 'in_progress', ownerId: owner.id, writeScopes: ['src'], blockedBy: [],
    } })
    lead.session.append('team/worktree', { version: 1, teamId, worktree: {
      taskId, taskRevision: revision, ownerId: owner.id, baseSha, headSha: sha,
      repository: '/repo', path: '/repo/.git/checkout', branch: 'codex/team-' + '1'.repeat(32),
    } })
  }
  commit(1, headSha)
  const submit = (revision: number) => ctx.agentTeams.submitDraftForTool(owner, {
    taskId, expectedTaskRevision: revision, expectedDraftRevision: revision - 1, snapshot: 'fix',
  }, signal, receipt)
  await submit(1)
  const binding = { taskId, expectedTaskRevision: 1, expectedDraftRevision: 1, expectedAssignmentRevision: 1 }
  const assign = (reviewer: SessionId, task = 1, draft = 1, assignment = 0) => ctx.agentTeams.assignDraftReviewerForTool(lead, {
    taskId, reviewer, expectedTaskRevision: task, expectedDraftRevision: draft, expectedAssignmentRevision: assignment,
  }, signal, receipt)
  const accept = () => ctx.agentTeams.acceptDraftForTool(lead, { ...binding, decision: 'accept', summary: 'verified' }, signal, receipt)
  return { ctx, root, lead, taskId, teamId, spec, commit, submit, binding, assign, accept, writer, owner }
}

it('rejects inherited approval authority when the assigned Session never inspected the commit', async () => {
  const { ctx, lead, taskId, teamId, spec, assign, binding, accept } = await fixture()
  const other = await ctx.subagents.startActivation(spec)
  const reviewer = ctx.agents.get(other.childId)!
  await expect(assign(other.childId)).rejects.toMatchObject({ code: 'TEAM_REVIEW_STALE' })
  const reference = { taskId, taskRevision: 1, draftRevision: 1, reviewerId: reviewer.id }
  lead.session.append('team/draft', { version: 1, teamId, fact: { kind: 'assign', assignment: { ...reference, revision: 1 } } })
  await expect(ctx.agentTeams.reviewDraftForTool(reviewer, { ...binding, verdict: 'ok' }, signal, receipt))
    .rejects.toMatchObject({ code: 'TEAM_REVIEW_STALE' })
  lead.session.append('team/draft', { version: 1, teamId, fact: { kind: 'review', review: {
    ...reference, assignmentRevision: 1, verdict: 'ok',
  } } })
  await expect(accept()).rejects.toMatchObject({ code: 'TEAM_REVIEW_STALE' })
  lead.session.append('team/draft', { version: 1, teamId, fact: { kind: 'accept', acceptance: {
    taskId, taskRevision: 1, draftRevision: 1, assignmentRevision: 1, acceptedBy: lead.id, decision: 'accept', summary: 'legacy',
  } } })
  expect(ctx.agentTeams.getDraft(lead, taskId)).toMatchObject({
    assignment: { stale: true }, review: { stale: true }, acceptance: { stale: true },
  })
  await expect(ctx.agentTeams.updateTask(lead, { taskId, expectedRevision: 1, action: 'complete' }))
    .rejects.toMatchObject({ code: 'TEAM_REVIEW_STALE' })
})

it('rejects a base checkout before there is a result commit', async () => {
  const { lead, assign } = await fixture(baseSha)
  await expect(assign(lead.id)).rejects.toMatchObject({ code: 'TEAM_REVIEW_COMMIT_REQUIRED' })
})

async function reviewed() {
  const setup = await fixture()
  const { ctx, root, taskId, spec, binding, assign } = setup
  vi.spyOn(git, 'prepareTeamReviewWorktree').mockResolvedValue(root)
  const activation = await ctx.agentTeams.startReview(spec, taskId, initial)
  const reviewer = ctx.agents.get(activation.childId)!
  await assign(reviewer.id)
  await ctx.agentTeams.reviewDraftForTool(reviewer, { ...binding, verdict: 'ok' }, signal, receipt)
  return { ...setup, activation, reviewer }
}

it('rejects unchanged evidence after rework and accepts a fresh draft after prior acceptance', async () => {
  const reworked = await reviewed()
  await reworked.ctx.agentTeams.acceptDraftForTool(reworked.lead, {
    ...reworked.binding, decision: 'rework', summary: 'needs tests',
  }, signal, receipt)
  await expect(reworked.ctx.agentTeams.submitDraftForTool(reworked.owner, {
    taskId: reworked.taskId, expectedTaskRevision: 1, expectedDraftRevision: 1, snapshot: 'fix',
  }, signal, receipt)).rejects.toMatchObject({ code: 'TEAM_DRAFT_NO_PROGRESS' })

  const accepted = await reviewed()
  await accepted.accept()
  await expect(accepted.ctx.agentTeams.submitDraftForTool(accepted.owner, {
    taskId: accepted.taskId, expectedTaskRevision: 1, expectedDraftRevision: 1, snapshot: 'fix',
  }, signal, receipt)).resolves.toMatchObject({ confirmed: true, draft: { revision: 2 } })
})

it('omits the author name when discovery returns the caller id', async () => {
  const { ctx, taskId, owner } = await fixture()
  vi.spyOn(ctx.subagents, 'namesOf').mockReturnValue({ self: owner.id })
  const submitted = await ctx.agentTeams.submitDraftForTool(owner, {
    taskId, expectedTaskRevision: 1, expectedDraftRevision: 1, snapshot: 'second version',
  }, signal, receipt)
  expect(submitted.draft).toMatchObject({ revision: 2 })
  expect(submitted.draft).not.toHaveProperty('authorName')
})

it('blocks commits and edits while a writer handoff is pending and reports raw commit failures', async () => {
  const { ctx, lead, taskId, teamId, owner, writer } = await fixture()
  const request = { taskId, expectedRevision: 1, expectedSha: initial, files: ['src'], message: 'fix' }
  vi.spyOn(git, 'commitTeamWorktree').mockRejectedValueOnce(new Error('git failed'))
  await expect(ctx.agentTeams.commitTask(owner, request, signal)).rejects.toThrow('git failed')
  lead.session.append('team/handoff', {
    version: 1, teamId, handoff: { taskId, taskRevision: 1, ownerId: writer.childId, phase: 'stopping' },
  })
  await expect(ctx.agentTeams.commitTask(owner, request, signal)).rejects.toMatchObject({ code: 'TEAM_HANDOFF_PENDING' })
  await expect(ctx.agentTeams.updateTask(lead, { taskId, expectedRevision: 1, action: 'edit', description: 'edited' }))
    .rejects.toMatchObject({ code: 'TEAM_HANDOFF_PENDING' })
})

it('blocks a writer commit when task dependencies are not ready', async () => {
  const { ctx, lead, taskId, teamId, owner } = await fixture()
  lead.session.append('team/task', {
    version: 2, teamId, task: {
      id: TeamTaskId('task-2'), revision: 1, subject: 'blocker', description: 'blocker', status: 'pending', blockedBy: [], writeScopes: [],
    },
  })
  lead.session.append('team/task', {
    version: 2, teamId, task: {
      id: taskId, revision: 2, subject: 'fix', description: 'fix', status: 'in_progress', ownerId: owner.id,
      writeScopes: ['src'], blockedBy: [TeamTaskId('task-2')],
    },
  })
  await expect(ctx.agentTeams.commitTask(owner, {
    taskId, expectedRevision: 2, expectedSha: initial, files: ['src'], message: 'fix',
  }, signal)).rejects.toMatchObject({ code: 'TEAM_TASK_BLOCKED' })
})

it('continues a replacement writer in the retained checkout with handoff guidance', async () => {
  const { ctx, lead, taskId, spec, writer } = await fixture()
  vi.spyOn(ctx.subagents, 'retireBranch').mockResolvedValue(undefined)
  const prior = ctx.agentTeams.getTask(lead, taskId).worktree!
  vi.spyOn(git, 'verifyTeamHandoffWorktree').mockResolvedValue(prior)
  const start = vi.spyOn(ctx.subagents, 'startActivation').mockResolvedValue({
    name: 'replacement', childId: SessionId('replacement'),
    result: Promise.resolve({ output: [], stopReason: 'completed' }),
    dispose: () => Promise.resolve(),
  } as never)
  await ctx.agentTeams.startTask(spec, taskId, 1, true, true)
  expect(writer).toBeDefined()
  const command = start.mock.calls[0]?.[0] as { prompt?: Array<{ type: string; text?: string }> }
  expect(command.prompt?.[0]?.text).toContain('Continue the existing checkout')
})

it('requires a new submission and a new review launch when a commit supersedes the inspected version', async () => {
  const { commit, submit, assign, accept, reviewer } = await reviewed()
  await expect(accept()).resolves.toMatchObject({ confirmed: true })
  commit(2, changed)
  await expect(accept()).rejects.toMatchObject({ code: 'TEAM_TASK_STALE_REVISION' })
  await expect(assign(reviewer.id, 2, 1, 1)).rejects.toMatchObject({ code: 'TEAM_DRAFT_STALE_REVISION' })
  await submit(2)
  await expect(assign(reviewer.id, 2, 2, 1)).rejects.toMatchObject({ code: 'TEAM_REVIEW_STALE' })
})

it('retains the verified decision after closing and requires reopening before another submission', async () => {
  const { activation, ctx, lead, taskId, accept, submit } = await reviewed()
  await activation.dispose()
  await accept()
  await ctx.agentTeams.updateTask(lead, { taskId, expectedRevision: 1, action: 'complete' })
  expect(ctx.agentTeams.getDraft(lead, taskId)).toMatchObject({
    assignment: { stale: false }, review: { stale: false }, acceptance: { stale: false },
  })
  await expect(submit(2)).rejects.toMatchObject({ code: 'TEAM_TASK_INVALID_TRANSITION' })
})

it('requires a completed, accepted writer task for publication and rejects a descendant caller', async () => {
  const { ctx, lead, taskId, reviewer } = await reviewed()
  const request = { taskId, expectedRevision: 1, expectedSha: initial, repository: 'owner/test', base: 'main', action: 'publish' as const }
  await expect(ctx.agentTeams.pullRequest(reviewer, request)).rejects.toMatchObject({ code: 'TEAM_LEAD_REQUIRED' })
  await expect(ctx.agentTeams.pullRequest(lead, request)).rejects.toMatchObject({ code: 'TEAM_PULL_STALE' })
})

async function completed() {
  const { ctx, lead, taskId, accept } = await reviewed()
  await accept()
  await ctx.agentTeams.updateTask(lead, { taskId, expectedRevision: 1, action: 'complete' })
  const status: TeamPullStatus = { number: 7, headSha: initial, state: 'open', ci: 'passed', checks: ['unit: success'] }
  const inspect = vi.spyOn(publication, 'inspectTeamBranch').mockResolvedValue('published')
  const push = vi.spyOn(publication, 'publishTeamBranch').mockResolvedValue(undefined)
  const find = vi.fn<github.TeamGitHub['find']>().mockResolvedValue(status)
  const create = vi.fn<github.TeamGitHub['create']>().mockResolvedValue(undefined)
  const merge = vi.fn<github.TeamGitHub['merge']>().mockResolvedValue(undefined)
  vi.spyOn(github, 'createTeamGitHub').mockReturnValue({ find, create, merge })
  const act = (action: TeamPullRequest['action'], fields: Partial<TeamPullRequest> = {}) => ctx.agentTeams.pullRequest(lead, {
    taskId, expectedRevision: 2, expectedSha: initial, repository: 'owner/test', base: 'main', action, ...fields,
  })
  const view = () => ctx.agentTeams.getTask(lead, taskId).pull
  return { ctx, lead, taskId, status, inspect, push, find, create, merge, act, view }
}

it('reconciles lost push, create and merge responses without issuing a second mutation', async () => {
  const { ctx, lead, taskId, status, inspect, push, find, create, merge, act, view } = await completed()
  inspect.mockResolvedValueOnce('absent')
  const lost = new Error('lost response')
  push.mockImplementationOnce(async () => {
    expect(view()?.phase).toBe('publishing')
    throw lost
  })
  find.mockResolvedValueOnce(null)
  create.mockImplementationOnce(async () => {
    expect(view()?.phase).toBe('creating')
    throw lost
  })
  await expect(act('publish')).resolves.toMatchObject({ phase: 'tracking', status })
  await act('publish')
  expect(push).toHaveBeenCalledOnce()
  expect(create).toHaveBeenCalledOnce()
  expect(merge).not.toHaveBeenCalled()
  await expect(ctx.agentTeams.updateTask(lead, { action: 'reopen', taskId, expectedRevision: 2 }))
    .rejects.toMatchObject({ code: 'TEAM_PULL_ACTIVE' })
  merge.mockImplementationOnce(async () => {
    expect(view()?.phase).toBe('merging')
    find.mockResolvedValue({ ...status, state: 'merged' })
    throw lost
  })
  await expect(act('merge', { expectedNumber: 7 })).resolves.toMatchObject({ phase: 'merged' })
  expect(merge).toHaveBeenCalledWith(expect.objectContaining({ headSha: initial }), 7)
  await expect(act('merge', { expectedNumber: 7 })).rejects.toMatchObject({ code: 'TEAM_PULL_NOT_READY' })
  expect(merge).toHaveBeenCalledOnce()
  expect(lead.session.ownEvents().filter(event => event.type === 'team/pull').map(event => event.data.pull.phase))
    .toEqual(['publishing', 'published', 'creating', 'tracking', 'tracking', 'tracking', 'merging', 'merged'])
})

it('refuses stale consent, changed heads, failed CI and a replacement PR', async () => {
  const { act, find, merge, status } = await completed()
  await expect(act('merge')).rejects.toMatchObject({ code: 'TEAM_PULL_MISSING' })
  await expect(act('publish', { base: '../other' })).rejects.toMatchObject({ code: 'TEAM_PULL_TARGET' })
  await act('publish')
  await expect(act('refresh', { repository: 'another/repo' })).rejects.toMatchObject({ code: 'TEAM_PULL_TARGET' })
  await expect(act('merge', { expectedNumber: 9 })).rejects.toMatchObject({ code: 'TEAM_PULL_NOT_READY' })
  find.mockResolvedValueOnce({ ...status, number: 8 })
  await expect(act('refresh')).rejects.toMatchObject({ code: 'TEAM_PULL_REPLACED' })
  find.mockResolvedValueOnce({ ...status, headSha: changed })
  await expect(act('merge', { expectedNumber: 7 })).resolves.toMatchObject({ phase: 'changed' })
  await expect(act('merge', { expectedNumber: 7 })).rejects.toMatchObject({ code: 'TEAM_PULL_NOT_READY' })
  await act('refresh')
  find.mockResolvedValueOnce({ ...status, ci: 'failed' })
  await expect(act('merge', { expectedNumber: 7 })).resolves.toMatchObject({ status: { ci: 'failed' } })
  expect(merge).not.toHaveBeenCalled()
})

it('leaves creation and merge in doubt until a read confirms the result', async () => {
  const { act, find, create, merge, status, view } = await completed()
  find.mockResolvedValue(null)
  await expect(act('publish')).rejects.toMatchObject({ code: 'TEAM_PULL_UNCONFIRMED' })
  expect(view()?.phase).toBe('creating')
  await expect(act('publish')).rejects.toMatchObject({ code: 'TEAM_PULL_UNCONFIRMED' })
  expect(create).toHaveBeenCalledOnce()
  find.mockResolvedValue(status)
  await act('refresh')
  await expect(act('merge', { expectedNumber: 7 })).resolves.toMatchObject({ phase: 'merging' })
  await expect(act('merge', { expectedNumber: 7 })).rejects.toMatchObject({ code: 'TEAM_PULL_NOT_READY' })
  find.mockResolvedValue({ ...status, state: 'merged' })
  await expect(act('refresh')).resolves.toMatchObject({ phase: 'merged' })
  expect(merge).toHaveBeenCalledOnce()
})

it('requires a checkpoint before push and an explicit continuation after an uncertain publication', async () => {
  const { ctx, act, inspect, push, create, find } = await completed()
  inspect.mockResolvedValue('absent')
  vi.spyOn(ctx.sessionPersistence, 'checkpointWriter').mockRejectedValueOnce(new Error('disk full'))
  await expect(act('publish')).rejects.toMatchObject({ code: 'TEAM_PULL_CHECKPOINT' })
  expect(push).not.toHaveBeenCalled()
  find.mockResolvedValue(null)
  await expect(act('refresh')).rejects.toMatchObject({ code: 'TEAM_PULL_UNCONFIRMED' })
  inspect.mockResolvedValue('published')
  await expect(act('refresh')).resolves.toMatchObject({ phase: 'published' })
  await expect(act('refresh')).resolves.toMatchObject({ phase: 'published' })
  expect(create).not.toHaveBeenCalled()
  inspect.mockResolvedValue('absent')
  await expect(act('publish')).rejects.toMatchObject({ code: 'TEAM_PULL_CHANGED' })
  expect(push).not.toHaveBeenCalled()
})

it('requires a new confirmation after the provider refused the final preflight', async () => {
  const { act, merge, find, status } = await completed()
  await act('publish')
  merge.mockImplementationOnce(async () => {
    find.mockResolvedValue({ ...status, ci: 'pending' })
    throw new TeamError('checks changed', 'TEAM_GITHUB_MISMATCH')
  })
  await expect(act('merge', { expectedNumber: 7 })).resolves.toMatchObject({ phase: 'tracking', status: { ci: 'pending' } })
  await expect(act('merge', { expectedNumber: 7 })).rejects.toMatchObject({ code: 'TEAM_PULL_NOT_READY' })
  expect(merge).toHaveBeenCalledOnce()
})

it('keeps an unobserved push pending without pushing again or creating a pull request', async () => {
  const { act, inspect, push, find, create, view } = await completed()
  inspect.mockResolvedValue('absent')
  find.mockResolvedValue(null)
  await expect(act('publish')).rejects.toMatchObject({ code: 'TEAM_PULL_UNCONFIRMED' })
  expect(view()?.phase).toBe('publishing')
  await expect(act('publish')).rejects.toMatchObject({ code: 'TEAM_PULL_UNCONFIRMED' })
  inspect.mockResolvedValue('published')
  await expect(act('refresh')).resolves.toMatchObject({ phase: 'published' })
  expect(push).toHaveBeenCalledOnce()
  expect(create).not.toHaveBeenCalled()
})

it('reopens work in the same checkout without making it available to a second writer', async () => {
  const { ctx, lead, taskId } = await completed()
  const before = ctx.agentTeams.getTask(lead, taskId)
  await ctx.agentTeams.updateTask(lead, { taskId, expectedRevision: 2, action: 'reopen' })
  expect(ctx.agentTeams.getTask(lead, taskId)).toMatchObject({
    status: 'in_progress', revision: 3, ownerId: before.ownerId, worktree: before.worktree,
  })
  await expect(ctx.agentTeams.updateTask(lead, { taskId, expectedRevision: 3, action: 'release' }))
    .rejects.toMatchObject({ code: 'TEAM_TASK_WRITER_BUSY' })
  await expect(ctx.agentTeams.updateTask(lead, { taskId, expectedRevision: 3, action: 'complete' }))
    .rejects.toMatchObject({ code: 'TEAM_DRAFT_STALE_REVISION' })
})

it('protects the original write scopes and checks pause and other owners in both directions', async () => {
  const { ctx, lead, taskId } = await completed()
  const reopen = () => ctx.agentTeams.updateTask(lead, { taskId, expectedRevision: 2, action: 'reopen' })
  await expect(ctx.agentTeams.updateTask(lead, { taskId, expectedRevision: 2, action: 'edit', writeScopes: ['other'] }))
    .rejects.toMatchObject({ code: 'TEAM_TASK_WRITER_BUSY' })
  await ctx.agentTeams.setPaused(lead, { paused: true })
  await expect(reopen()).rejects.toMatchObject({ code: 'TEAM_PAUSED' })
  await ctx.agentTeams.setPaused(lead, { paused: false })
  const other = await ctx.agentTeams.createTask(lead, { subject: 'other', description: 'other', writeScopes: ['src'] })
  const claim = (expectedRevision: number) => ctx.agentTeams.updateTask(lead, { taskId: other.id, expectedRevision, action: 'claim' })
  await claim(1)
  await expect(reopen()).rejects.toMatchObject({ code: 'TEAM_TASK_WRITER_BUSY' })
  await ctx.agentTeams.updateTask(lead, { taskId: other.id, expectedRevision: 2, action: 'release' })
  await reopen()
  await expect(claim(3)).rejects.toMatchObject({ code: 'TEAM_TASK_WRITER_BUSY' })
})

it('refuses late messages to a completed writer before and after disposal until explicit reopen', async () => {
  const { ctx, lead, taskId, writer, accept } = await reviewed()
  const send = () => ctx.subagents.sendMessage(lead, writer.childId, [{ type: 'text', text: 'continue' }], { signal })
  await accept()
  await ctx.agentTeams.updateTask(lead, { taskId, expectedRevision: 1, action: 'complete' })
  await expect(send()).rejects.toMatchObject({ code: 'INPUT_CLOSED' })
  await writer.dispose()
  const starts: SessionId[] = []
  ctx.on('subagent/start', (info) => { starts.push(info.id) })
  await expect(send()).rejects.toMatchObject({ code: 'INPUT_CLOSED' })
  expect(starts).toEqual([])
  expect(ctx.agents.get(writer.childId)).toBeUndefined()
  await ctx.agentTeams.updateTask(lead, { taskId, expectedRevision: 2, action: 'reopen' })
  await expect(send()).resolves.toBeDefined()
  expect(starts).toEqual([writer.childId])
})

it('rechecks writer ownership when completion races with materialization', async () => {
  const { ctx, lead, taskId, writer, accept } = await reviewed()
  await accept()
  await writer.dispose()
  ctx.on('agent/created', async ({ agent }) => {
    if (agent.id === writer.childId) {
      await ctx.agentTeams.updateTask(lead, { taskId, expectedRevision: 1, action: 'complete' })
    }
  })
  await expect(ctx.subagents.sendMessage(lead, writer.childId, [{ type: 'text', text: 'continue' }], { signal }))
    .rejects.toMatchObject({ code: 'INPUT_CLOSED' })
  expect(ctx.agentTeams.getTask(lead, taskId).status).toBe('completed')
  expect(ctx.agents.get(writer.childId)).toBeUndefined()
})

it.each(['before preparation', 'during preparation'])('blocks nested starts when the writer closes %s', async (timing) => {
  const { ctx, lead, taskId, spec, writer, accept } = await reviewed()
  const parent = ctx.agents.get(writer.childId)!
  await accept()
  const close = () => ctx.agentTeams.updateTask(lead, { taskId, expectedRevision: 1, action: 'complete' })
  if (timing === 'before preparation') await close()
  else ctx.on('agent/created', async () => { await close() })
  const starts: SessionId[] = []
  ctx.on('subagent/start', (info) => { starts.push(info.id) })
  await expect(ctx.subagents.startActivation({ ...spec, parent, label: 'late worker' }))
    .rejects.toMatchObject({ code: 'INPUT_CLOSED' })
  expect(starts).toEqual([])
})

it('refuses external execution by a descendant after its writer task closes', async () => {
  const { ctx, lead, taskId, spec, writer, accept } = await reviewed()
  const child = await ctx.subagents.startActivation({ ...spec, parent: ctx.agents.get(writer.childId)! })
  const start = vi.fn(async () => { throw new Error('unexpected external execution') })
  ctx.subagents.registerProvider({
    name: 'external', inheritsParentContext: false, start,
    capabilities: { agentOptions: false, agentPreset: false, outputSchema: false, depthLimit: false },
  })
  await accept()
  await ctx.agentTeams.updateTask(lead, { taskId, expectedRevision: 1, action: 'complete' })
  await expect(ctx.subagents.startActivation({ ...spec, parent: ctx.agents.get(child.childId)!, provider: 'external' }))
    .rejects.toMatchObject({ code: 'INPUT_CLOSED' })
  expect(start).not.toHaveBeenCalled()
})

it('requires a checkpoint before retirement and blocks drafts during an uncertain stop', async () => {
  const { ctx, lead, taskId, spec, submit } = await fixture()
  const retire = vi.spyOn(ctx.subagents, 'retireBranch')
  vi.spyOn(ctx.sessionPersistence, 'checkpointWriter').mockRejectedValueOnce(new Error('disk full'))
  const replace = () => ctx.agentTeams.startTask(spec, taskId, 1, true, true)
  await expect(replace()).rejects.toMatchObject({ code: 'TEAM_HANDOFF_CHECKPOINT' })
  expect(retire).not.toHaveBeenCalled()
  expect(ctx.agentTeams.getTask(lead, taskId).handoff?.phase).toBe('stopping')
  await expect(submit(1)).rejects.toMatchObject({ code: 'TEAM_HANDOFF_PENDING' })
  retire.mockRejectedValueOnce(new Error('cleanup failed'))
  await expect(replace()).rejects.toMatchObject({ code: 'TEAM_WRITER_STOP_UNCONFIRMED' })
  expect(ctx.agentTeams.getTask(lead, taskId).handoff?.phase).toBe('stopping')
})

it('rejects a stale replacement and rechecks an unconfirmed stop before Git access', async () => {
  const { ctx, lead, taskId, spec } = await fixture()
  const verify = vi.spyOn(git, 'verifyTeamHandoffWorktree').mockRejectedValue(new Error('checkout moved'))
  const retire = vi.spyOn(ctx.subagents, 'retireBranch')
  const replace = (revision: number) => ctx.agentTeams.startTask(spec, taskId, revision, true, true)
  await expect(replace(2)).rejects.toMatchObject({ code: 'TEAM_TASK_STALE_REVISION' })
  expect(retire).not.toHaveBeenCalled()
  const checkpoint = ctx.sessionPersistence.checkpointWriter.bind(ctx.sessionPersistence)
  const spy = vi.spyOn(ctx.sessionPersistence, 'checkpointWriter').mockImplementation(async (session) => {
    if (session === lead.session && ctx.agentTeams.getTask(lead, taskId).handoff?.phase === 'stopped') throw new Error('disk full')
    return checkpoint(session)
  })
  await expect(replace(1)).rejects.toMatchObject({ code: 'TEAM_HANDOFF_CHECKPOINT' })
  expect(verify).not.toHaveBeenCalled()
  spy.mockRestore()
  await expect(replace(1)).rejects.toThrow('checkout moved')
  expect(retire).toHaveBeenCalledTimes(1)
  expect(ctx.agentTeams.getTask(lead, taskId).handoff?.phase).toBe('stopped')
})

it('stops only the observed writer while paused and preserves its checkout for explicit replacement', async () => {
  const { ctx, lead, taskId, writer } = await fixture()
  const original = ctx.agentTeams.getTask(lead, taskId)
  const retire = vi.spyOn(ctx.subagents, 'retireBranch')
  await expect(ctx.agentTeams.stopWriter(ctx.agents.get(writer.childId)!, taskId, 1)).rejects.toMatchObject({ code: 'TEAM_LEAD_REQUIRED' })
  await expect(ctx.agentTeams.stopWriter(lead, taskId, 2)).rejects.toMatchObject({ code: 'TEAM_TASK_STALE_REVISION' })
  await expect(ctx.agentTeams.stopWriter(lead, taskId, 1, AbortSignal.abort())).rejects.toMatchObject({ name: 'AbortError' })
  expect(retire).not.toHaveBeenCalled()
  await ctx.agentTeams.setPaused(lead, { paused: true })
  const stop = ctx.agentTeams.stopWriter(lead, taskId, 1)
  await expect(ctx.agentTeams.stopWriter(lead, taskId, 1)).rejects.toMatchObject({ code: 'TEAM_TASK_START_PENDING' })
  await stop
  expect(ctx.agentTeams.getTask(lead, taskId)).toMatchObject({
    ...original, handoff: { phase: 'stopped', ownerId: writer.childId },
  })
  expect(ctx.agents.get(writer.childId)).toBeUndefined()
  await ctx.agentTeams.stopWriter(lead, taskId, 1)
  expect(retire).toHaveBeenCalledTimes(1)
})
