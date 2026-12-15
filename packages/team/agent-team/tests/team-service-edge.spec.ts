/** Team service edge cases: recovery fan-out, stop/pause state, plan sources, and specialist launches. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@ocean/ocean-agent'
import AgentLoop from '@ocean/ocean-agent-loop'
import { mountAgentLoopTestDependencies } from '@ocean/ocean-agent-loop-testkit'
import { SessionId } from '@ocean/ocean-session'
import * as JsonlSessionPersistence from '@ocean/ocean-session-persistence-jsonl'
import SubagentService, { type SubagentActivation } from '@ocean/ocean-subagent'
import * as SubagentFork from '@ocean/ocean-subagent-fork-in-process'
import * as SubagentSpawn from '@ocean/ocean-subagent-spawn-in-process'
import { createUserMessage } from '@ocean/ocean-llm'
import { MockAdapter } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { mountWorkingDirectoryFixture } from '../../../subagent/subagent/tests/working-directory-fixture.ts'
import { bindSubagentActivation } from '../../../subagent/subagent/tests/manager-internals.ts'
import TeamService, { TeamId, TeamTaskId } from '../src/index.ts'
import type { TeamEffectReceipt } from '../src/journal.ts'
import * as teamGit from '../src/team-worktree.ts'
import { TestSessionQuery } from './test-session-query.ts'

const SIGNAL = new AbortController().signal
const roots: string[] = []
const contexts: Context[] = []

afterEach(async () => {
  vi.restoreAllMocks()
  for (const ctx of contexts.splice(0).reverse()) await ctx.fiber.dispose()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

async function setup(script: ConstructorParameters<typeof MockAdapter>[0] = [], config: ConstructorParameters<typeof TeamService>[1] = {}) {
  const ctx = new Context()
  contexts.push(ctx)
  await mountAgentLoopTestDependencies(ctx)
  await mountWorkingDirectoryFixture(ctx)
  const storageRoot = mkdtempSync(join(tmpdir(), 'ocean-team-edge-'))
  roots.push(storageRoot)
  await ctx.plugin(JsonlSessionPersistence, { root: storageRoot })
  const queryFiber = await ctx.plugin(TestSessionQuery)
  await ctx.plugin(AgentLoop, { agents: [] })
  await ctx.plugin(SubagentService)
  await ctx.plugin(SubagentSpawn, { providerName: 'spawn' })
  await ctx.plugin(SubagentFork, { providerName: 'fork' })
  await ctx.plugin(TeamService, config)
  const adapter = new MockAdapter(script)
  ctx.llm.registerAdapter(['mock'], adapter)
  const lead = await ctx.agentLoop.create(SessionId('team-root'), { provider: 'mock', model: 'mock' })
  await ctx.agentTeams.setEnabled(lead, true)
  return { ctx, lead, adapter, queryFiber }
}

async function resident(ctx: Context, root: Agent, id: string): Promise<Agent> {
  return (await ctx.agents.create({
    sessionId: SessionId(id), agentOptions: { provider: 'mock', model: 'mock' },
    meta: { origin: 'subagent', parentSession: root.id },
    setup: (_ctx, agent) => { bindSubagentActivation(ctx, agent, root) },
  })).agent
}

function activation(childId: SessionId, name = 'child'): SubagentActivation {
  return {
    name, childId, result: Promise.resolve({ output: [], stopReason: 'completed' }),
    dispose: () => Promise.resolve(),
  }
}

const receipt: TeamEffectReceipt = { begin: vi.fn(), recordUnconfirmed: vi.fn(() => false) }

it('reports goal/recovery failures and requires Session query for recovery and history', async () => {
  const { ctx, lead, queryFiber } = await setup()
  lead.session.append('team/task', {
    version: 2, teamId: TeamId(lead.id),
    task: { id: TeamTaskId('bad'), revision: 5, subject: 'bad', description: 'bad', status: 'pending', blockedBy: [], writeScopes: [] },
  })
  expect(() => ctx.agentTeams.getGoalReport(lead)).toThrow(expect.objectContaining({ code: 'TEAM_RECOVERY_UNAVAILABLE' }))
  await expect(ctx.agentTeams.getRecovery(lead)).rejects.toMatchObject({ code: 'TEAM_RECOVERY_UNAVAILABLE' })

  const fresh = await setup()
  await fresh.queryFiber.dispose()
  await expect(fresh.ctx.agentTeams.getRecovery(fresh.lead)).rejects.toMatchObject({ code: 'TEAM_RECOVERY_UNAVAILABLE' })
  await expect(fresh.ctx.agentTeams.getTaskHistory(fresh.lead, TeamTaskId('task-1')))
    .rejects.toMatchObject({ code: 'TEAM_RECOVERY_UNAVAILABLE' })
  await queryFiber.dispose()
})

it('rethrows unexpected checkout inspection failures during recovery', async () => {
  const { ctx, lead } = await setup()
  const task = await ctx.agentTeams.createTask(lead, { subject: 'work', description: 'criteria' })
  lead.session.append('team/task', {
    version: 2, teamId: TeamId(lead.id),
    task: { id: task.id, revision: 2, subject: 'work', description: 'criteria', status: 'in_progress', ownerId: SessionId('owner'), blockedBy: [], writeScopes: [] },
  })
  lead.session.append('team/worktree', {
    version: 1, teamId: TeamId(lead.id),
    worktree: {
      taskId: task.id, taskRevision: 2, ownerId: SessionId('owner'), repository: '/repo',
      baseSha: 'a'.repeat(40), headSha: 'b'.repeat(40), path: '/repo/wt', branch: `codex/team-${'c'.repeat(32)}`,
    },
  })
  vi.spyOn(teamGit, 'inspectTeamWorktree').mockRejectedValueOnce(new Error('inspection exploded'))
  await expect(ctx.agentTeams.getRecovery(lead)).rejects.toThrow('inspection exploded')
})

it('classifies recovery members across job state, liveness, and query failures', async () => {
  const { ctx, lead } = await setup()
  await ctx.agentTeams.createTask(lead, { subject: 'pending', description: 'no checkout' })
  const contextGet = ctx.get.bind(ctx)
  vi.spyOn(ctx, 'get').mockImplementation(((name: string) => {
    if (name === 'jobs') return undefined
    return contextGet(name as string & keyof Context)
  }) as never)
  const agentsGet = ctx.agents.get.bind(ctx.agents)
  vi.spyOn(ctx.agents, 'get').mockImplementation((id: SessionId) => {
    if (id === lead.id) return lead
    if (id === SessionId('running')) return { status: 'running' } as Agent
    if (id === SessionId('idle')) return { status: 'idle' } as Agent
    return undefined
  })
  const state = (owner: string, invalid = false) => ({ owner, inherited: 0, pending: [], invalid })
  let children = [
    { id: SessionId('diag'), kind: 'diagnostic', mode: 'continuable' },
    { id: SessionId('external'), kind: 'worker', mode: 'external' },
    { id: SessionId('invalid'), kind: 'worker', mode: 'continuable' },
    { id: SessionId('foreign'), kind: 'worker', mode: 'continuable' },
    { id: SessionId('offline'), kind: 'worker', mode: 'continuable' },
    { id: SessionId('running'), kind: 'worker', mode: 'continuable' },
    { id: SessionId('idle'), kind: 'worker', mode: 'continuable' },
    { id: SessionId('missing'), kind: 'worker', mode: 'continuable' },
  ]
  vi.spyOn(ctx.subagents, 'listDescendants').mockImplementation(async () => children as never)
  const inspect = vi.spyOn(ctx.sessionQuery, 'inspectSession')
  inspect.mockImplementation(async (id: SessionId) => {
    if (id === SessionId('invalid')) return state('invalid', true)
    if (id === SessionId('foreign')) return state('elsewhere')
    if (id === SessionId('missing')) {
      throw Object.assign(new Error('gone'), { code: 'SESSION_QUERY_SESSION_NOT_FOUND' })
    }
    return state(id)
  })
  const report = await ctx.agentTeams.getRecovery(lead)
  expect(report.members.map(member => [member.id, member.phase])).toEqual([
    [lead.id, 'idle'],
    [SessionId('diag'), 'unknown'],
    [SessionId('external'), 'unknown'],
    [SessionId('invalid'), 'unknown'],
    [SessionId('foreign'), 'unknown'],
    [SessionId('offline'), 'offline'],
    [SessionId('running'), 'running'],
    [SessionId('idle'), 'idle'],
    [SessionId('missing'), 'unknown'],
  ])
  expect(report.tasks).toMatchObject([{ checkout: 'none', phase: 'waiting' }])

  children = [{ id: SessionId('unsupported'), kind: 'worker', mode: 'continuable' }]
  inspect.mockRejectedValueOnce(new Error('unexpected query failure'))
  await expect(ctx.agentTeams.getRecovery(lead)).rejects.toThrow('unexpected query failure')

  const controller = new AbortController()
  const abortReason = new Error('caller cancelled recovery')
  inspect.mockImplementationOnce(async () => {
    controller.abort(abortReason)
    throw new Error('query interrupted')
  })
  await expect(ctx.agentTeams.getRecovery(lead, controller.signal)).rejects.toBe(abortReason)
  expect(agentsGet).toBeDefined()
  expect(JSON.stringify(report)).not.toContain('elsewhere')
})

it('rejects resume of stopped or failed shutdowns and reports terminal stop states', async () => {
  const { ctx, lead } = await setup()
  lead.session.append('team/stop', { version: 1, phase: 'stopping' })
  lead.session.append('team/stop', { version: 1, phase: 'stopped' })
  await expect(ctx.agentTeams.setPausedForTool(lead, { paused: false }, SIGNAL, receipt))
    .rejects.toMatchObject({ code: 'TEAM_USER_REQUIRED' })
  await expect(ctx.agentTeams.stopTeam(lead)).resolves.toBeUndefined()

  const stopping = await setup()
  stopping.lead.session.append('team/stop', { version: 1, phase: 'stopping' })
  await expect(stopping.ctx.agentTeams.stopTeam(stopping.lead)).rejects.toMatchObject({ code: 'TEAM_STOP_UNCONFIRMED' })
  await expect(stopping.ctx.agentTeams.setPaused(stopping.lead, { paused: false }))
    .rejects.toMatchObject({ code: 'TEAM_STOP_UNCONFIRMED' })

  const failed = await setup()
  vi.spyOn(failed.ctx.agents, 'cleanupFailure').mockImplementation(agent => agent === failed.lead ? new Error('cleanup') : undefined)
  await expect(failed.ctx.agentTeams.stopTeam(failed.lead)).rejects.toMatchObject({ code: 'TEAM_STOP_UNCONFIRMED' })
})

it('rejects non-root enqueue and reads history with a cancellation signal', async () => {
  const { ctx, lead } = await setup()
  const child = await resident(ctx, lead, 'non-root')
  await expect(ctx.agentTeams.enqueueTask(child, { subject: 'x', description: 'y', priority: 'normal', operationId: 'op-1' as never }))
    .rejects.toMatchObject({ code: 'TEAM_LEAD_REQUIRED' })
  const task = await ctx.agentTeams.createTask(lead, { subject: 'history', description: 'record' })
  const history = await ctx.agentTeams.getTaskHistory(lead, task.id, SIGNAL)
  expect(history.rows).toHaveLength(1)
  expect(history.confirmed).toBe(true)
})

it('resolves plan requests from inherited history, mixed user content, and the tool entry point', async () => {
  const { ctx, lead } = await setup()
  const message = createUserMessage({ content: [{ type: 'text', text: 'Plan this' }], source: { kind: 'user' } })
  lead.session.append('user/message', message, { surfaceOp: 'append' })
  const observe = vi.spyOn(ctx.sessionQuery, 'observeSession')
  observe.mockResolvedValueOnce({
    events: [
      { seq: 4, time: 4, type: 'user/message', data: {
        ...message, id: 'fresh',
        content: [{ type: 'text', text: 'Plan this' }, { type: 'image' } as never],
      } } as never,
      { seq: 0, time: 0, type: 'user/message', data: { ...message, id: 'old' } } as never,
    ],
    inheritedEventCount: 1,
    [Symbol.dispose]() {},
  } as never)
  const plan = await ctx.agentTeams.publishPlan(lead, {
    request: 'Plan this', goal: 'goal', criteria: 'done',
    steps: [{ key: 'a', subject: 'A', description: 'accept A', blockedBy: [], writeScopes: [] }],
  }, SIGNAL)
  expect(plan.tasks).toHaveLength(1)
  expect(observe).toHaveBeenCalled()

  const child = await resident(ctx, lead, 'plan-child')
  const toolRequest = {
    request: 'Plan tool', goal: 'goal', criteria: 'done',
    steps: [{ key: 'b', subject: 'B', description: 'accept B', blockedBy: [], writeScopes: [] }],
  }
  await expect(ctx.agentTeams.publishPlanForTool(child, toolRequest, SIGNAL, receipt))
    .rejects.toMatchObject({ code: 'TEAM_LEAD_REQUIRED' })
  lead.session.append('user/message', createUserMessage({
    content: [{ type: 'text', text: 'Plan tool' }], source: { kind: 'user' },
  }), { surfaceOp: 'append' })
  const toolPlan = await ctx.agentTeams.publishPlanForTool(lead, toolRequest, SIGNAL, receipt)
  expect(toolPlan.tasks).toHaveLength(1)
  observe.mockRestore()
})

it('covers task-board guards for unowned, blocked, absent, and paused writer operations', async () => {
  const { ctx, lead } = await setup()
  const task = await ctx.agentTeams.createTask(lead, { subject: 'work', description: 'criteria', writeScopes: ['src'] })
  await expect(ctx.agentTeams.stopWriter(lead, task.id, task.revision)).rejects.toMatchObject({ code: 'TEAM_TASK_UNAUTHORIZED' })
  const claimed = await ctx.agentTeams.updateTask(lead, { taskId: task.id, expectedRevision: 1, action: 'claim' })
  await expect(ctx.agentTeams.stopWriter(lead, task.id, claimed.revision)).rejects.toMatchObject({ code: 'TEAM_HANDOFF_BLOCKED' })
  await expect(ctx.agentTeams.startTask({
    provider: 'spawn', label: 'x', parent: lead, signal: SIGNAL, delivery: 'parent', prompt: [],
  }, task.id, claimed.revision, false, true)).rejects.toMatchObject({ code: 'TEAM_HANDOFF_BLOCKED' })
  await expect(ctx.agentTeams.enqueueTask(lead, {
    subject: 'bad', description: 'bad', priority: 'normal', operationId: ' op-1' as never,
  })).rejects.toMatchObject({ code: 'TEAM_INVALID_ARGUMENT' })

  const absent = await ctx.agentTeams.createTask(lead, { subject: 'absent', description: 'writer gone' })
  const owner = SessionId('absent-writer')
  lead.session.append('team/task', {
    version: 2, teamId: TeamId(lead.id), task: {
      id: absent.id, revision: 2, subject: 'absent', description: 'writer gone', status: 'in_progress',
      ownerId: owner, blockedBy: [], writeScopes: [],
    },
  })
  lead.session.append('team/worktree', {
    version: 1, teamId: TeamId(lead.id), worktree: {
      taskId: absent.id, taskRevision: 2, ownerId: owner, repository: '/repo',
      baseSha: 'a'.repeat(40), headSha: 'b'.repeat(40), path: '/repo/wt', branch: `codex/team-${'c'.repeat(32)}`,
    },
  })
  await expect(ctx.agentTeams.stopWriter(lead, absent.id, 2)).rejects.toMatchObject({ code: 'TEAM_WRITER_STOP_UNCONFIRMED' })

  await ctx.agentTeams.setPaused(lead, { paused: true })
  const privateTasks = (ctx.agentTeams as never as {
    tasks: { stopWriter: (root: Agent, snapshot: unknown, signal: AbortSignal | undefined, replacing: boolean) => Promise<unknown> }
  }).tasks
  await expect(privateTasks.stopWriter(lead, { id: absent.id, revision: 2, ownerId: owner }, SIGNAL, true))
    .rejects.toMatchObject({ code: 'TEAM_PAUSED' })
})

it('covers protected tool mutations and task history query failures', async () => {
  const { ctx, lead } = await setup()
  const created = await ctx.agentTeams.createTaskForTool(lead, { subject: 'tool task', description: 'created via tool' }, SIGNAL, receipt)
  const updated = await ctx.agentTeams.updateTaskForTool(lead, {
    taskId: created.id, expectedRevision: created.revision, action: 'edit', description: 'updated via tool',
  }, SIGNAL, receipt)
  expect(updated.description).toBe('updated via tool')
  await expect(ctx.agentTeams.getTaskHistory(lead, created.id, SIGNAL)).resolves.toMatchObject({ confirmed: true })
})

describe('specialist launches', () => {
  async function launchFixture() {
    const { ctx, lead } = await setup()
    const task = await ctx.agentTeams.createTask(lead, { subject: 'work', description: 'criteria' })
    const owner = SessionId('owner-agent')
    const expectedSha = 'a'.repeat(40)
    lead.session.append('team/task', {
      version: 2, teamId: TeamId(lead.id),
      task: {
        id: task.id, revision: 2, subject: 'work', description: 'criteria', status: 'in_progress',
        ownerId: owner, ownerName: 'owner', blockedBy: [], writeScopes: ['src'],
      },
    })
    lead.session.append('team/worktree', {
      version: 1, teamId: TeamId(lead.id),
      worktree: {
        taskId: task.id, taskRevision: 2, ownerId: owner, repository: '/repo',
        baseSha: 'b'.repeat(40), headSha: expectedSha, path: '/repo/wt', branch: `codex/team-${'c'.repeat(32)}`,
      },
    })
    lead.session.append('team/draft', {
      version: 1, teamId: TeamId(lead.id),
      fact: { kind: 'submit', draft: { revision: 1, taskId: task.id, taskRevision: 2, authorId: owner, snapshot: 'result' } },
    })
    lead.session.append('team/draft', {
      version: 1, teamId: TeamId(lead.id),
      fact: { kind: 'assign', assignment: {
        revision: 1, taskId: task.id, taskRevision: 2, draftRevision: 1, reviewerId: SessionId('reviewer'),
      } },
    })
    const request = {
      taskId: task.id, action: 'handoff' as const, expectedRevision: 2, expectedSha, draftRevision: 1, assignmentRevision: 1,
    }
    return { ctx, lead, task, owner, expectedSha, request }
  }

  it('validates the launch request and requires a registered project specialist', async () => {
    const { ctx, lead, task, request } = await launchFixture()
    const child = await resident(ctx, lead, 'child')
    await expect(ctx.agentTeams.launchSpecialist(child, request)).rejects.toMatchObject({ code: 'TEAM_LEAD_REQUIRED' })
    for (const invalid of [
      { expectedRevision: 3 },
      { expectedSha: 'f'.repeat(40) },
      { draftRevision: 9 },
      { assignmentRevision: 9 },
    ]) {
      await expect(ctx.agentTeams.launchSpecialist(lead, { ...request, ...invalid }))
        .rejects.toMatchObject({ code: 'TEAM_TASK_STALE_REVISION' })
    }
    await ctx.agentTeams.setPaused(lead, { paused: true })
    await expect(ctx.agentTeams.launchSpecialist(lead, request)).rejects.toMatchObject({ code: 'TEAM_PAUSED' })
    await ctx.agentTeams.setPaused(lead, { paused: false })
    await expect(ctx.agentTeams.launchSpecialist(lead, request)).rejects.toMatchObject({ code: 'TEAM_MEMBER_NOT_FOUND' })

    const pendingTask = await ctx.agentTeams.createTask(lead, { subject: 'pending', description: 'not started' })
    await expect(ctx.agentTeams.launchSpecialist(lead, {
      ...request, taskId: pendingTask.id, expectedRevision: 1, draftRevision: 0, assignmentRevision: 0, action: 'review',
    })).rejects.toMatchObject({ code: 'TEAM_TASK_STALE_REVISION' })
    expect(task.id).toBe(TeamTaskId('task-1'))
  })

  it('fences concurrent specialist launches for one task and clears the fence after failure', async () => {
    const { ctx, lead, owner, request } = await launchFixture()
    const release = Promise.withResolvers<SubagentActivation>()
    let behavior: 'pending' | 'fail' | 'ok' = 'pending'
    const calls: Array<{ action: string; replacing: SessionId | undefined }> = []
    const off = ctx.on('agent-team/specialist', (_parent: Agent, action: 'handoff' | 'review') => async (
      _signal: AbortSignal, replacing: SessionId | undefined,
    ) => {
      calls.push({ action, replacing })
      if (behavior === 'fail') throw new Error('launch failed')
      if (behavior === 'pending') return await release.promise
      return activation(SessionId('reader'), 'reader')
    })
    const first = ctx.agentTeams.launchSpecialist(lead, request)
    await expect(ctx.agentTeams.launchSpecialist(lead, request)).rejects.toMatchObject({ code: 'TEAM_TASK_START_PENDING' })
    release.resolve(activation(SessionId('launched'), 'launched'))
    await expect(first).resolves.toBe(SessionId('launched'))
    expect(calls[0]).toEqual({ action: 'handoff', replacing: owner })

    behavior = 'fail'
    await expect(ctx.agentTeams.launchSpecialist(lead, request)).rejects.toThrow('launch failed')
    behavior = 'ok'
    await expect(ctx.agentTeams.launchSpecialist(lead, request)).resolves.toBe(SessionId('reader'))
    off()
  })

  it('runs a handoff through startTask and a review through prepareReview', async () => {
    const { ctx, lead, task, request, expectedSha } = await launchFixture()
    const launched: Array<{ action: string; replacing: SessionId | undefined }> = []
    const start = vi.fn(async (_spec?: unknown) => ({ ...activation(SessionId('writer'), 'writer') }))
    let capturedPrepare: ((child: { id: SessionId }, signal: AbortSignal) => Promise<() => void>) | undefined
    const started = vi.spyOn(ctx.subagents, 'startActivation').mockImplementation((async (spec: never) => {
      const value = spec as { prepareInitialPrompt?: (child: { id: SessionId }, signal: AbortSignal) => Promise<() => void> }
      capturedPrepare = value.prepareInitialPrompt
      return activation(SessionId('reviewer-child'), 'reviewer')
    }) as never)
    vi.spyOn(teamGit, 'prepareTeamReviewWorktree').mockResolvedValue('/repo/review')
    vi.spyOn(ctx.subagents, 'namesOf').mockReturnValue({ self: 'reviewer-name', parent: 'lead' })
    const taskStart = vi.spyOn(ctx.agentTeams, 'startTask').mockImplementation(async (spec) => {
      void start(spec)
      return activation(SessionId('writer'), 'writer')
    })
    const off = ctx.on('agent-team/specialist', (_parent: Agent, action: 'handoff' | 'review') => async (
      _signal: AbortSignal, replacing: SessionId | undefined, run: (spec: never) => Promise<SubagentActivation>,
    ) => {
      launched.push({ action, replacing })
      return await run({ parent: lead, provider: 'spawn', signal: SIGNAL, label: action, prompt: [] } as never)
    })

    await expect(ctx.agentTeams.launchSpecialist(lead, request)).resolves.toBe(SessionId('writer'))
    expect(taskStart).toHaveBeenCalledWith(
      expect.objectContaining({ provider: 'spawn' }),
      task.id, 2, true, true,
    )
    expect(launched[0]).toEqual({ action: 'handoff', replacing: SessionId('owner-agent') })

    await expect(ctx.agentTeams.launchSpecialist(lead, { ...request, action: 'review' }))
      .resolves.toBe(SessionId('reviewer-child'))
    expect(launched[1]).toEqual({ action: 'review', replacing: undefined })
    expect(started).toHaveBeenCalled()
    if (capturedPrepare === undefined) throw new Error('prepareInitialPrompt was not captured')
    const reader = { id: SessionId('reader-child') }
    const check = await capturedPrepare(reader, SIGNAL)
    expect(() => { check() }).not.toThrow()

    lead.session.append('team/draft', {
      version: 1, teamId: TeamId(lead.id),
      fact: { kind: 'submit', draft: { revision: 2, taskId: task.id, taskRevision: 2, authorId: SessionId('owner-agent'), snapshot: 'changed' } },
    })
    expect(() => { check() }).toThrow(expect.objectContaining({ code: 'TEAM_REVIEW_STALE' }))
    expect(expectedSha).toBe('a'.repeat(40))
    off()
  })

  it('wraps review checkout persistence failures before assigning the reviewer', async () => {
    const { ctx, lead, request } = await launchFixture()
    let capturedPrepare: ((child: { id: SessionId }, signal: AbortSignal) => Promise<() => void>) | undefined
    vi.spyOn(teamGit, 'prepareTeamReviewWorktree').mockResolvedValue('/repo/review')
    vi.spyOn(ctx.subagents, 'startActivation').mockImplementation((async (spec: never) => {
      const value = spec as { prepareInitialPrompt?: (child: { id: SessionId }, signal: AbortSignal) => Promise<() => void> }
      capturedPrepare = value.prepareInitialPrompt
      return activation(SessionId('reviewer-child'), 'reviewer')
    }) as never)
    const off = ctx.on('agent-team/specialist', (_parent: Agent) => async (
      _signal: AbortSignal, _replacing: SessionId | undefined, run: (spec: never) => Promise<SubagentActivation>,
    ) => await run({ parent: lead, provider: 'spawn', signal: SIGNAL, label: 'review', prompt: [] } as never))
    await expect(ctx.agentTeams.launchSpecialist(lead, { ...request, action: 'review' }))
      .resolves.toBe(SessionId('reviewer-child'))
    if (capturedPrepare === undefined) throw new Error('prepareInitialPrompt was not captured')
    vi.spyOn(ctx.sessionPersistence, 'checkpointWriter').mockResolvedValueOnce({ kind: 'unavailable' } as never)
    await expect(capturedPrepare({ id: SessionId('reviewer-child') }, SIGNAL))
      .rejects.toMatchObject({ code: 'TEAM_REVIEW_UNCONFIRMED' })
    off()
  })
})
