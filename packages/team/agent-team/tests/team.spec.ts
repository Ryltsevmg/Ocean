import { afterEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { execFileSync, spawnSync } from 'node:child_process'
import { SandboxProvider, type ConfinedArgv, type SandboxMode, type SandboxPolicy } from '@ocean/ocean-sandbox'
import { LocalSandboxProvider } from '@ocean/ocean-sandbox-local'
import SandboxPolicyService from '@ocean/ocean-sandbox-policy'
import LocalSubprocessRuntime from '@ocean/ocean-subprocess-local'
import * as WorkspaceGit from '@ocean/ocean-workspace-changes/startup'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context, Service } from '@deepseek-ai/cordis'
import type { Agent } from '@ocean/ocean-agent'
import AgentLoop from '@ocean/ocean-agent-loop'
import { mountAgentLoopTestDependencies } from '@ocean/ocean-agent-loop-testkit'
import LocalFileSystem from '@ocean/ocean-fs-local'
import GoalService from '@ocean/ocean-goal'
import { JobId } from '@ocean/ocean-jobs/brand'
import { createUserMessage } from '@ocean/ocean-llm'
import { SessionLogOffset, SessionId } from '@ocean/ocean-session'
import * as JsonlSessionPersistence from '@ocean/ocean-session-persistence-jsonl'
import Commands from '@ocean/ocean-commands'
import SubagentService, { SubagentError, type SubagentActivation } from '@ocean/ocean-subagent'
import * as SubagentFork from '@ocean/ocean-subagent-fork-in-process'
import * as SubagentSpawn from '@ocean/ocean-subagent-spawn-in-process'
import { MockAdapter, textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { mountWorkingDirectoryFixture } from '../../../subagent/subagent/tests/working-directory-fixture.ts'
import { bindSubagentActivation } from '../../../subagent/subagent/tests/manager-internals.ts'
import TeamService, { TeamError, TeamId, TeamTaskId } from '../src/index.ts'
import { TeamOperationId, TeamPlanId, type PublishTeamPlanRequest, type TeamPlanStep } from '../src/types.ts'
import type { MessageId } from '@ocean/ocean-llm/brand'
import type { TeamEffectReceipt } from '../src/journal.ts'
import * as teamGit from '../src/team-worktree.ts'
import { teamProjectionDefinition, teamProjectionView } from '../src/projection.ts'
import type { TeamProjectionState } from '../src/projection.ts'
import { outsideTempWorkspaceParent } from '../../../../scripts/snapshot-workspace-parent.ts'
import { TestSessionQuery } from './test-session-query.ts'

const SIGNAL = new AbortController().signal
const roots: string[] = []
const contexts: Context[] = []

/** Resident idle recipients exercise delivery without scheduling model work. */
async function resident(ctx: Context, root: Agent, id: string): Promise<Agent> {
  return (await ctx.agents.create({
    sessionId: SessionId(id), agentOptions: { provider: 'mock', model: 'mock' },
    meta: { origin: 'subagent', parentSession: root.id },
    setup: (_ctx, agent) => { bindSubagentActivation(ctx, agent, root) },
  })).agent
}

afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  for (const ctx of contexts.splice(0).reverse()) await ctx.fiber.dispose()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

/** Detached Team state folded through the same projection definition as the service. */
function durable(agent: Agent): TeamProjectionState {
  let projected = teamProjectionDefinition.init(agent.session.header, agent.session.inheritedEventCount)
  for (const event of agent.session.snapshotEvents()) projected = teamProjectionDefinition.apply(projected, event)
  if (projected.failure !== undefined) throw new Error(projected.failure)
  return projected
}

async function setup(
  script: ConstructorParameters<typeof MockAdapter>[0],
  config: ConstructorParameters<typeof TeamService>[1] = {},
  enabled = true,
) {
  const ctx = new Context()
  contexts.push(ctx)
  await mountAgentLoopTestDependencies(ctx)
  await mountWorkingDirectoryFixture(ctx)
  const storageRoot = mkdtempSync(join(tmpdir(), 'ocean-team-'))
  roots.push(storageRoot)
  await ctx.plugin(JsonlSessionPersistence, { root: storageRoot })
  const queryFiber = await ctx.plugin(TestSessionQuery)
  await ctx.plugin(AgentLoop, { agents: [] })
  await ctx.plugin(SubagentService)
  await ctx.plugin(SubagentSpawn, { providerName: 'spawn' })
  await ctx.plugin(SubagentFork, { providerName: 'fork' })
  const teamFiber = await ctx.plugin(TeamService, config)
  const adapter = new MockAdapter(script)
  ctx.llm.registerAdapter(['mock'], adapter)
  const lead = await ctx.agentLoop.create(SessionId('team-root'), { provider: 'mock', model: 'mock' })
  if (enabled) await ctx.agentTeams.setEnabled(lead, true)
  return { ctx, lead, adapter, storageRoot, teamFiber, queryFiber }
}

function content(text: string) {
  return [{ type: 'text' as const, text }]
}

/** Start one teammate: a continuable child of the Lead. */
async function spawn(ctx: Context, lead: Agent, description: string | undefined, provider = 'spawn'): Promise<SubagentActivation> {
  const started = await ctx.subagents.startActivation({
    provider,
    label: `${description ?? 'shared'} responsibility`,
    prompt: content(`${description ?? 'shared'} initial`), parent: lead,
    signal: SIGNAL,
    delivery: 'parent',
  })
  return started
}

async function waitNoAgent(ctx: Context, id: SessionId): Promise<void> {
  await vi.waitFor(() => { expect(ctx.agents.get(id)).toBeUndefined() }, { timeout: 5_000 })
}

async function waitRunning(ctx: Context, id: SessionId): Promise<Agent> {
  return vi.waitFor(() => {
    const agent = ctx.agents.get(id)
    expect(agent?.status).toBe('running')
    return agent!
  }, { timeout: 5_000 })
}

it('reports unresolved jobs and live agents without resuming or modifying the team', async () => {
  const { ctx, lead } = await setup(['hang'])
  const child = await waitRunning(ctx, (await spawn(ctx, lead, 'worker')).childId)
  const registration = { owner: child.id, kind: 'bash', label: 'private command', startedAt: 1, jobId: JobId('bash-1') }
  child.session.append('job/registered', registration)
  const before = lead.session.ownEvents().length
  await expect(ctx.agentTeams.getRecovery(child)).rejects.toMatchObject({ code: 'TEAM_LEAD_REQUIRED' })
  const report = await ctx.agentTeams.getRecovery(lead)
  expect(report.members).toContainEqual({ id: child.id, phase: 'running', activeJobs: 0, uncertainJobs: 1 })
  expect(JSON.stringify(report)).not.toContain('private command')
  expect(lead.session.ownEvents()).toHaveLength(before)
  child.session.append('job/settled', {
    ...registration, cause: 'producer', status: 'completed', finishedAt: 2, producerReported: true,
  })
  expect((await ctx.agentTeams.getRecovery(lead)).members[1]?.uncertainJobs).toBe(0)
  await ctx.subagents.drainDescendants([lead])
})

it('reads only the selected board and task and distinguishes an unconfirmed checkpoint', async () => {
  const { ctx, lead } = await setup([])
  const team = ctx.agentTeams
  const task = await team.createTask(lead, { subject: 'Scope', description: 'original' })
  await team.createTask(lead, { subject: 'Private', description: 'unrelated' })
  lead.session.append('team/task', { version: 2, teamId: TeamId('foreign'), task: { ...task, subject: 'outside' } })
  await team.updateTask(lead, { taskId: task.id, action: 'edit', expectedRevision: 1, description: 'revised' })
  const before = lead.session.seq
  const history = await team.getTaskHistory(lead, task.id)
  expect(history.confirmed).toBe(true)
  expect(history.rows.map(row => row.detail)).toEqual(['revised', 'original'])
  expect(history.rows[0]!.seq).toBeGreaterThan(history.rows[1]!.seq)
  expect(lead.session.seq).toBe(before)
  vi.spyOn(ctx.sessionPersistence, 'checkpointWriter').mockResolvedValueOnce({ kind: 'unavailable' })
  expect(await team.getTaskHistory(lead, task.id)).toEqual({ ...history, confirmed: false })
  await expect(team.getTaskHistory(lead, TeamTaskId('task-99'))).rejects.toMatchObject({ code: 'TEAM_TASK_NOT_FOUND' })
  lead.session.append('team/task', { version: 2, teamId: TeamId(lead.id), task: {
    id: task.id, subject: 'gap', description: 'missing revision', status: 'pending', revision: 5, blockedBy: [], writeScopes: [],
  } })
  await expect(team.getTaskHistory(lead, task.id)).rejects.toMatchObject({ code: 'TEAM_RECOVERY_UNAVAILABLE' })
})

it('reads the bound run budget separately from history and removes it on provider unload', async () => {
  const { ctx, lead } = await setup([])
  const budget = { phase: 'stopping' as const, used: 120, tokenLimit: 100, deadline: 1000, inFlight: 1, uncertain: true }
  const off = ctx.on('agent-team/budget', root => root === lead ? budget : undefined)
  expect(await ctx.agentTeams.getUsage(lead)).toMatchObject({ budget, knownTokens: 0, requests: 0 })
  off()
  expect(await ctx.agentTeams.getUsage(lead)).not.toHaveProperty('budget')
})

it('retains the rest of the usage report if a member disappears during inspection', async () => {
  const { ctx, lead } = await setup(['hang'])
  const child = await waitRunning(ctx, (await spawn(ctx, lead, 'worker')).childId)
  const descendants = await ctx.subagents.listDescendants(lead.id)
  vi.spyOn(ctx.subagents, 'listDescendants').mockResolvedValue(descendants)
  const inspect = vi.spyOn(ctx.sessionQuery, 'inspectSession')
  inspect.mockRejectedValueOnce(Object.assign(new Error('gone'), { code: 'SESSION_QUERY_SESSION_NOT_FOUND' }))
  expect(await ctx.agentTeams.getUsage(lead)).toMatchObject({
    incomplete: true, members: [{ id: lead.id, unavailable: false }, { id: child.id, unavailable: true }],
  })
  inspect.mockRejectedValueOnce(new Error('corrupt history'))
  await expect(ctx.agentTeams.getUsage(lead)).rejects.toThrow('corrupt history')
  await ctx.subagents.drainDescendants([lead])
})

it('reads live nested usage only for the Lead and reports inaccessible branches', async () => {
  const { ctx, lead, queryFiber } = await setup(['hang', 'hang'])
  const child = await waitRunning(ctx, (await spawn(ctx, lead, 'worker')).childId)
  const nested = await waitRunning(ctx, (await spawn(ctx, child, 'helper')).childId)
  await expect(ctx.agentTeams.getUsage(child)).rejects.toMatchObject({ code: 'TEAM_LEAD_REQUIRED' })
  const live = await ctx.agentTeams.getUsage(lead, SIGNAL)
  expect(live.members.map(item => item.id)).toEqual([lead.id, child.id, nested.id])
  expect(live.incomplete).toBe(true)
  await ctx.subagents.drainDescendants([lead])
  const id = SessionId('missing')
  vi.spyOn(ctx.subagents, 'listDescendants').mockResolvedValueOnce([
    { id, parentId: lead.id, depth: 1, kind: 'diagnostic', reason: 'unavailable' },
  ])
  expect((await ctx.agentTeams.getUsage(lead)).members[1]).toEqual({ id, unavailable: true })
  await queryFiber.dispose()
  await expect(ctx.agentTeams.getUsage(lead)).rejects.toMatchObject({ code: 'TEAM_USAGE_QUERY_UNAVAILABLE' })
})

describe('Team task activation', () => {
  async function fixture() {
    const { ctx, lead, adapter } = await setup(['hang'])
    const task = await ctx.agentTeams.createTask(lead, { subject: 'inspect', description: 'check bounds' })
    const spec = { provider: 'spawn', label: 'inspector', prompt: content('inspect'), parent: lead, signal: SIGNAL, delivery: 'parent' as const }
    const launch = () => ctx.agentTeams.startTask(spec, task.id, task.revision)
    return { ctx, lead, adapter, task, spec, launch }
  }

  it('rejects invalid checkout deadlines', async () => {
    expect(() => new TeamService(new Context(), { gitTimeoutMs: 2 ** 31 })).toThrow('cannot exceed')
  })

  it('initializes only fresh roots, preserves opt-out and reports a missing writer', async () => {
    const { ctx, lead } = await setup([], {}, false)
    await ctx.agentTeams.initializeBoard(lead)
    expect(ctx.agentTeams.isEnabled(lead)).toBe(true)
    await ctx.agentTeams.setEnabled(lead, false)
    await ctx.agentTeams.initializeBoard(lead)
    const child = await resident(ctx, lead, 'non-root')
    await ctx.agentTeams.initializeBoard(child)
    expect(ctx.agentTeams.isEnabled(lead)).toBe(false)
    const fork = await ctx.agents.create({
      sessionId: SessionId('team-fork'), meta: { parentSession: lead.id, isSeeded: true },
      seed: [], inheritedEventCount: SessionLogOffset(0),
    })
    await ctx.agentTeams.initializeBoard(fork.agent)
    expect(ctx.agentTeams.isEnabled(fork.agent)).toBe(false)
    await fork.dispose()
    vi.spyOn(ctx.sessions, 'flush').mockResolvedValueOnce(false)
    await expect(ctx.agentTeams.initializeBoard(lead)).rejects.toMatchObject({ code: 'TEAM_MODE_PERSISTENCE_UNCONFIRMED' })
  })

  it('reports the saved id of a historical owner without a name', async () => {
    const { lead, task, launch } = await fixture()
    lead.session.append('team/task', {
      version: 2, teamId: TeamId(lead.id),
      task: { id: task.id, subject: task.subject, description: task.description, revision: 2,
        status: 'in_progress', ownerId: lead.id, writeScopes: [], blockedBy: [] },
    })
    await expect(launch()).rejects.toThrow(lead.id)
  })

  it('commits one assignment before the first prompt and fences simultaneous starts', async () => {
    const { ctx, lead, task, launch } = await fixture()
    const observed: unknown[] = []
    ctx.on('agent/inbox/inserted', ({ agent }) => {
      if (agent !== lead) observed.push(ctx.agentTeams.getTask(agent, task.id))
    })
    const starts = vi.fn()
    ctx.on('subagent/start', starts)
    const pending = launch()
    await expect(launch()).rejects.toMatchObject({ code: 'TEAM_TASK_START_PENDING' })
    const started = await pending
    expect(observed).toEqual([expect.objectContaining({
      revision: 2, status: 'in_progress', ownerId: started.childId, ownerName: started.name,
    })])
    await expect(launch()).rejects.toMatchObject({ code: 'TEAM_TASK_ALREADY_CLAIMED' })
    expect(starts).toHaveBeenCalledTimes(1)
    await started.dispose()
  })

  it('holds the assignment without delivering or retrying an unconfirmed write', async () => {
    const { ctx, lead, task, adapter, launch } = await fixture()
    vi.spyOn(ctx.sessionPersistence, 'checkpointWriter').mockRejectedValueOnce(new Error('checkpoint unavailable'))
    await expect(launch()).rejects.toMatchObject({ code: 'TEAM_TASK_PERSISTENCE_UNCONFIRMED' })
    expect(ctx.agentTeams.getTask(lead, task.id).ownerId).toBeDefined()
    await expect(launch()).rejects.toMatchObject({ code: 'TEAM_TASK_OWNER_UNCONFIRMED' })
    expect(adapter.requests).toHaveLength(0)
  })

  it('checks root authority, pause and write scopes before creating an owner', async () => {
    const { ctx, lead, task, spec, launch } = await fixture()
    const child = await resident(ctx, lead, 'non-owner')
    await expect(ctx.agentTeams.startTask({ ...spec, parent: child }, task.id, 1)).rejects.toMatchObject({ code: 'TEAM_LEAD_REQUIRED' })
    await ctx.agentTeams.setPaused(lead, { paused: true })
    await expect(launch()).rejects.toMatchObject({ code: 'TEAM_PAUSED' })
    await ctx.agentTeams.setPaused(lead, { paused: false })
    await expect(ctx.agentTeams.startTask(spec, task.id, 1, true)).rejects.toMatchObject({ code: 'TEAM_INVALID_WRITE_SCOPE' })
    const active = await ctx.agentTeams.createTask(lead, { subject: 'active', description: 'update', writeScopes: ['src'] })
    const next = await ctx.agentTeams.createTask(lead, { subject: 'next', description: 'update', writeScopes: ['src/app'] })
    await ctx.agentTeams.updateTask(lead, { taskId: active.id, expectedRevision: 1, action: 'claim' })
    await expect(ctx.agentTeams.startTask(spec, next.id, 1, true)).rejects.toMatchObject({ code: 'TEAM_TASK_WRITER_BUSY' })
    await expect(ctx.agentTeams.startTask(spec, active.id, 1)).rejects.toMatchObject({ code: 'TEAM_TASK_ALREADY_CLAIMED' })
  })

  it('runs caller preparation and rejects a newer revision at final inbox admission', async () => {
    const { ctx, lead, task, spec, adapter } = await fixture()
    const check = vi.fn(() => {
      const stored = durable(lead).tasks[0]!
      lead.session.append('team/task', { version: 2, teamId: TeamId(lead.id), task: {
        ...stored, revision: stored.revision + 1, subject: 'changed after confirmation',
      } })
    })
    await expect(ctx.agentTeams.startTask({ ...spec, prepareInitialPrompt: async () => check }, task.id, 1))
      .rejects.toMatchObject({ code: 'TEAM_TASK_STALE_REVISION' })
    expect(check).toHaveBeenCalledTimes(1)
    expect(adapter.requests).toHaveLength(0)
  })

  it('starts independent ready tasks together and keeps their dependent task blocked', async () => {
    const { ctx, lead } = await setup(['hang', 'hang'])
    const first = await ctx.agentTeams.createTask(lead, { subject: 'first', description: 'inspect one' })
    const second = await ctx.agentTeams.createTask(lead, { subject: 'second', description: 'inspect two' })
    const dependent = await ctx.agentTeams.createTask(lead, {
      subject: 'compare', description: 'compare both', blockedBy: [first.id, second.id],
    })
    const spec = {
      provider: 'spawn', label: 'inspector', parent: lead, signal: SIGNAL, delivery: 'parent' as const,
      prompt: content('inspect'),
    }
    const [left, right] = await Promise.all([
      ctx.agentTeams.startTask(spec, first.id, first.revision),
      ctx.agentTeams.startTask({ ...spec, label: 'second-inspector' }, second.id, second.revision),
    ])
    try {
      expect(ctx.agentTeams.getTask(lead, first.id)).toMatchObject({ status: 'in_progress', ownerId: left.childId })
      expect(ctx.agentTeams.getTask(lead, second.id)).toMatchObject({ status: 'in_progress', ownerId: right.childId })
      expect(ctx.agentTeams.getTask(lead, dependent.id).ready).toBe(false)
      await expect(ctx.agentTeams.startTask(spec, dependent.id, dependent.revision))
        .rejects.toMatchObject({ code: 'TEAM_TASK_BLOCKED' })
    } finally {
      await Promise.all([left.dispose(), right.dispose()])
    }
  })

  it('does not pass local preparation to a one-shot backend', async () => {
    const { ctx, spec, task } = await fixture()
    const start = vi.fn(async () => { throw new Error('unexpected external execution') })
    ctx.subagents.registerProvider({
      name: 'external', inheritsParentContext: false, start,
      capabilities: { agentOptions: false, agentPreset: false, outputSchema: false, depthLimit: false },
    })
    await expect(ctx.agentTeams.startTask({ ...spec, provider: 'external' }, task.id, 1))
      .rejects.toMatchObject({ code: 'UNSUPPORTED_CAPABILITY' })
    expect(start).not.toHaveBeenCalled()
  })

  it('revalidates dependencies and the task revision after child creation', async () => {
    const { ctx, lead, task, spec, launch, adapter } = await fixture()
    const dependent = await ctx.agentTeams.createTask(lead, { subject: 'review', description: 'verify', blockedBy: [task.id] })
    await expect(ctx.agentTeams.startTask(spec, dependent.id, dependent.revision)).rejects.toMatchObject({ code: 'TEAM_TASK_BLOCKED' })
    let edit: Promise<unknown> | undefined
    ctx.on('subagent/start', () => {
      edit = ctx.agentTeams.updateTask(lead, { taskId: task.id, expectedRevision: 1, action: 'edit', subject: 'changed' })
    })
    await expect(launch()).rejects.toMatchObject({ code: 'TEAM_TASK_STALE_REVISION' })
    await edit
    expect(adapter.requests).toHaveLength(0)
    expect(ctx.agentTeams.getTask(lead, task.id).ownerId).toBeUndefined()
  })
})

describe('Tree-owned task boards', () => {
  it.each(['spawn', 'fork'])('shares the configured root mode with real %s children', async (provider) => {
    const { ctx, lead } = await setup(['hang', 'hang'], { defaultEnabled: true }, false)
    expect(durable(lead).enabled).toBe(true)
    const task = await ctx.agentTeams.createTask(lead, { subject: 'configured', description: 'shared board' })
    const started = await spawn(ctx, lead, 'configured child', provider)
    const child = await waitRunning(ctx, started.childId)
    expect(ctx.agentTeams.isEnabled(child)).toBe(true)
    expect(ctx.agentTeams.listTasks(child)).toEqual([task])
    expect(child.session.ownEvents().filter(event => event.type === 'team/mode')).toEqual([])
    await ctx.agentTeams.setEnabled(lead, false)
    expect(ctx.agentTeams.isEnabled(child)).toBe(false)
    const later = await spawn(ctx, lead, 'disabled child', provider)
    const laterChild = await waitRunning(ctx, later.childId)
    expect(ctx.agentTeams.isEnabled(laterChild)).toBe(false)
    await later.dispose()
    await started.dispose()
  })

  it.each([undefined, false])('leaves new roots off with defaultEnabled=%s', async (defaultEnabled) => {
    const { lead } = await setup([], defaultEnabled === undefined ? {} : { defaultEnabled }, false)
    expect(durable(lead).enabled).toBeUndefined()
    expect(lead.session.ownEvents().filter(event => event.type === 'team/mode')).toEqual([])
  })

  it.each([false, true])('preserves a selection saved during setup: %s', async (enabled) => {
    const { ctx } = await setup([], { defaultEnabled: true }, false)
    const handle = await ctx.agents.create({
      sessionId: SessionId('selected-root'),
      setup: (_ctx, agent) => { agent.session.append('team/mode', { enabled }) },
    })
    expect(durable(handle.agent).enabled).toBe(enabled)
    expect(handle.agent.session.ownEvents().filter(event => event.type === 'team/mode')).toHaveLength(1)
    await handle.dispose()
  })

  it('initializes an ordinary fork independently of its inherited mode and tasks', async () => {
    const { ctx, lead } = await setup([], { defaultEnabled: true }, false)
    await ctx.agentTeams.createTask(lead, { subject: 'source', description: 'belongs to source' })
    await ctx.agentTeams.setEnabled(lead, false)
    const handle = await ctx.agents.create({
      sessionId: SessionId('configured-fork'),
      seed: lead.session.snapshotEvents(),
      meta: { parentSession: lead.id, isSeeded: true },
      inheritedEventCount: SessionLogOffset(lead.session.seq),
    })
    expect(ctx.agentTeams.isEnabled(handle.agent)).toBe(true)
    expect(ctx.agentTeams.listTasks(handle.agent)).toEqual([])
    expect(handle.agent.session.ownEvents().filter(event => event.type === 'team/mode')).toHaveLength(1)
    await handle.dispose()
  })

  it('unregisters default initialization when the Team service unloads', async () => {
    const { ctx, teamFiber } = await setup([], { defaultEnabled: true }, false)
    await teamFiber.dispose()
    const handle = await ctx.agents.create({ sessionId: SessionId('without-team') })
    expect(handle.agent.session.ownEvents().filter(event => event.type === 'team/mode')).toEqual([])
    await handle.dispose()
  })

  it('rejects Agent creation if saving the configured mode fails', async () => {
    const { ctx } = await setup([], { defaultEnabled: true }, false)
    const failure = new Error('mode save failed')
    const id = SessionId('failed-mode-save')
    vi.spyOn(ctx.sessions, 'flush').mockRejectedValueOnce(failure)
    await expect(ctx.agents.create({ sessionId: id })).rejects.toBe(failure)
    expect(ctx.agents.get(id)).toBeUndefined()
    expect(ctx.sessions.get(id)).toBeUndefined()
  })

  it('does not register a Team slash command', async () => {
    const { ctx, lead } = await setup([], {}, false)
    await ctx.plugin(Commands)
    expect(ctx.commands.list(lead).some(command => command.name === 'team')).toBe(false)
  })

  it('rejects disabled task access and descendant mode changes without appending', async () => {
    const { ctx, lead } = await setup([], {}, false)
    const child = await resident(ctx, lead, 'mode-child')
    expect(ctx.agentTeams.isEnabled(lead)).toBe(false)
    expect(() => ctx.agentTeams.listTasks(lead)).toThrow('enable Agent Teams')
    await expect(ctx.agentTeams.createTask(lead, { subject: 'off', description: 'off' })).rejects.toThrow('enable Agent Teams')
    await expect(ctx.agentTeams.setEnabled(child, true)).rejects.toThrow('root Session')
    const cancel = new AbortController()
    cancel.abort(new Error('cancelled selection'))
    await expect(ctx.agentTeams.setEnabled(lead, true, cancel.signal)).rejects.toThrow('cancelled selection')
    expect(lead.session.ownEvents().filter(event => event.type === 'team/mode')).toEqual([])
  })

  it.each(['create', 'claim'] as const)('disables queued %s while an admitted reassignment finishes', async (action) => {
    const { ctx, lead } = await setup(['hang'])
    const { childId } = await spawn(ctx, lead, 'worker')
    const child = await waitRunning(ctx, childId)
    const task = await ctx.agentTeams.createTask(lead, { subject: 'work', description: 'retained assignment' })
    const entered = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    const discover = ctx.subagents.listDescendants.bind(ctx.subagents)
    vi.spyOn(ctx.subagents, 'listDescendants').mockImplementationOnce(async (...args) => {
      entered.resolve(undefined)
      await release.promise
      return discover(...args)
    })
    const admitted = ctx.agentTeams.updateTask(lead, {
      taskId: task.id, expectedRevision: task.revision, action: 'reassign', owner: childId,
    })
    await entered.promise
    const queued = action === 'create'
      ? ctx.agentTeams.createTask(child, { subject: 'queued', description: 'must not start' })
      : ctx.agentTeams.updateTask(child, { taskId: task.id, expectedRevision: 2, action: 'claim' })
    const rejected = expect(queued).rejects.toMatchObject({ code: 'TEAM_DISABLED' })
    const disabling = ctx.agentTeams.setEnabled(lead, false)
    try {
      expect(ctx.agentTeams.isEnabled(child)).toBe(false)
      await disabling
      expect(ctx.agents.get(childId)).toBe(child)
    } finally {
      release.resolve(undefined)
      await Promise.allSettled([admitted, rejected, disabling])
    }
    await expect(admitted).resolves.toMatchObject({ revision: 2, ownerId: childId })
    await rejected
    await ctx.agentTeams.setEnabled(lead, true)
    expect(ctx.agentTeams.listTasks(lead)).toEqual([expect.objectContaining({ id: task.id, revision: 2, ownerId: childId })])
  })

  it('admits queued work using the latest selection after off then on', async () => {
    const { ctx, lead } = await setup([])
    const entered = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    const flush = ctx.sessions.flush.bind(ctx.sessions)
    vi.spyOn(ctx.sessions, 'flush').mockImplementationOnce(async (session) => {
      entered.resolve(undefined)
      await release.promise
      return await flush(session)
    })
    const admitted = ctx.agentTeams.createTask(lead, { subject: 'first', description: 'awaiting persistence' })
    await entered.promise
    const queued = ctx.agentTeams.createTask(lead, { subject: 'second', description: 'uses latest mode' })
    const disabling = ctx.agentTeams.setEnabled(lead, false)
    const enabling = ctx.agentTeams.setEnabled(lead, true)
    try {
      expect(ctx.agentTeams.isEnabled(lead)).toBe(true)
      expect(lead.session.ownEvents().filter(event => event.type === 'team/mode').map(event => event.data.enabled))
        .toEqual([true, false, true])
      await Promise.all([disabling, enabling])
    } finally {
      release.resolve(undefined)
      await Promise.allSettled([admitted, queued, disabling, enabling])
    }
    await expect(queued).resolves.toMatchObject({ subject: 'second' })
    expect(ctx.agentTeams.listTasks(lead).map(task => task.subject)).toEqual(['first', 'second'])
  })

  it.each([false, true])('keeps Team unavailable without storage (flush observer: %s)', async (hasFlushObserver) => {
    const ctx = new Context()
    contexts.push(ctx)
    await mountAgentLoopTestDependencies(ctx, { workingDirectory: true })
    await ctx.plugin(SubagentService)
    if (hasFlushObserver) ctx.on('session/flush', () => undefined)
    const session = ctx.sessions.create()
    expect(await ctx.sessions.flush(session)).toBe(hasFlushObserver)

    await ctx.plugin(TeamService)

    expect(ctx.get('sessionPersistence')).toBeUndefined()
    expect(ctx.get('agentTeams') === undefined).toBe(true)
  })

  it('rejects reads and mutations after a Team projection fails', async () => {
    const { ctx, lead } = await setup([])
    lead.session.append('team/task', {
      version: 2,
      teamId: TeamId(lead.id),
      task: {
        id: TeamTaskId('task-1'), revision: 2, subject: 'invalid', description: 'missing initial revision',
        status: 'pending', blockedBy: [], writeScopes: [],
      },
    })
    expect(() => ctx.agentTeams.listTasks(lead)).toThrow('must begin at revision 1')
    const eventCount = lead.session.snapshotEvents().length
    await expect(ctx.agentTeams.createTask(lead, { subject: 'blocked', description: 'blocked' }))
      .rejects.toThrow('must begin at revision 1')
    expect(lead.session.snapshotEvents()).toHaveLength(eventCount)
  })

  it('propagates unavailable subagent runtime errors', async () => {
    const { ctx, lead } = await setup([])
    const failure = new Error('runtime unavailable')
    vi.spyOn(ctx.subagents, 'rootOf').mockImplementation(() => { throw failure })
    expect(() => ctx.agentTeams.listTasks(lead)).toThrow(failure)
  })

  it('rejects task limits that are not positive safe integers and removed configuration keys', async () => {
    for (const value of [0, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      await expect(setup([], { maxTasks: value })).rejects.toThrow()
    }
    for (const key of ['maxMembers', 'maxMessageBytes', 'disposalTimeoutMs']) {
      await expect(setup([], { [key]: 1 })).rejects.toThrow(`${key} is no longer supported`)
    }
  })

  it('makes every root a Lead and every live subagent below it a teammate', async () => {
    const { ctx, lead } = await setup(['hang', 'hang', 'hang'])
    const namedActivation = await spawn(ctx, lead, 'alpha')
    const named = await waitRunning(ctx, namedActivation.childId)
    const unnamed = await waitRunning(ctx, (await spawn(ctx, lead, undefined)).childId)
    const grandchildId = (await ctx.subagents.startActivation({
      provider: 'spawn', label: 'nested', delivery: 'caller', signal: SIGNAL,
      prompt: content('nested'), parent: named,
    })).childId
    const grandchild = await waitRunning(ctx, grandchildId)

    const shared = await ctx.agentTeams.createTask(lead, { subject: 'shared', description: 'visible at every depth' })
    for (const agent of [lead, named, unnamed, grandchild]) {
      expect(ctx.agentTeams.getTask(agent, shared.id).id).toBe(shared.id)
    }

    await namedActivation.dispose()
    await waitNoAgent(ctx, named.id)
    const task = await ctx.agentTeams.createTask(grandchild, { subject: 'still active', description: 'creator offline' })
    expect(ctx.agentTeams.listTasks(lead).map(row => row.id)).toContain(task.id)

    const impostor = { ...lead } as Agent
    expect(() => ctx.agentTeams.listTasks(impostor)).toThrow(expect.objectContaining({ code: 'UNAUTHORIZED' }))

    await ctx.subagents.drainDescendants([lead])
    await Promise.all([waitNoAgent(ctx, grandchild.id), waitNoAgent(ctx, named.id), waitNoAgent(ctx, unnamed.id)])
  })

  it('treats an ordinary fork as a new Root Team and filters inherited Team state', async () => {
    const { ctx, lead } = await setup([textResponse('alpha done')])
    const alpha = (await spawn(ctx, lead, 'alpha')).childId
    await waitNoAgent(ctx, alpha)
    await ctx.agentTeams.createTask(lead, { subject: 'parent task', description: 'belongs to parent' })
    const handle = await ctx.agents.create({
      sessionId: SessionId('ordinary-fork'),
      seed: lead.session.snapshotEvents(),
      meta: { parentSession: lead.id, isSeeded: true },
      inheritedEventCount: SessionLogOffset(lead.session.seq),
      agentOptions: { provider: 'mock', model: 'mock' },
    })

    expect(durable(handle.agent)).toMatchObject({ tasks: [] })
    expect(ctx.agentTeams.isEnabled(handle.agent)).toBe(false)
    await ctx.agentTeams.setEnabled(handle.agent, true)
    const task = await ctx.agentTeams.createTask(handle.agent, { subject: 'fork task', description: 'independent' })
    await expect(ctx.agentTeams.updateTask(handle.agent, {
      taskId: task.id, expectedRevision: 1, action: 'reassign', owner: alpha,
    })).rejects.toMatchObject({ code: 'TEAM_MEMBER_NOT_FOUND' })
    await handle.dispose()
  })

  it('clears a prior owner name when reassigning to an unnamed historical member', async () => {
    const { ctx, lead } = await setup([])
    const legacy = await resident(ctx, lead, 'legacy-worker')
    lead.session.append('subagent/catalog', {
      version: 0, childId: legacy.id, childCreatedAt: legacy.session.header.createdAt,
      mode: 'continuable', label: 'Historical worker',
    })
    const created = await ctx.agentTeams.createTask(lead, { subject: 'Review', description: 'Historical assignment' })
    const claimed = await ctx.agentTeams.updateTask(lead, {
      taskId: created.id, expectedRevision: created.revision, action: 'claim',
    })
    expect(claimed.ownerName).toBe('lead')
    const reassigned = await ctx.agentTeams.updateTask(lead, {
      taskId: created.id, expectedRevision: claimed.revision, action: 'reassign', owner: legacy.id,
    })
    expect(reassigned.ownerId).toBe(legacy.id)
    expect(reassigned).not.toHaveProperty('ownerName')
  })

  it('assigns deep descendants by id and rejects historical roster authority', async () => {
    const { ctx, lead } = await setup(['hang', 'hang'])
    const child = await waitRunning(ctx, (await spawn(ctx, lead, 'parent')).childId)
    const grandchild = await waitRunning(ctx, (await spawn(ctx, child, 'nested')).childId)
    const task = await ctx.agentTeams.createTask(lead, { subject: 'nested work', description: 'deep assignment' })
    const assigned = await ctx.agentTeams.updateTask(lead, {
      taskId: task.id, expectedRevision: task.revision, action: 'reassign', owner: grandchild.id,
    })
    expect(assigned).toMatchObject({ ownerId: grandchild.id, ownerName: 'agent-1/agent-1' })
    for (const phase of ['provisioning', 'active'] as const) {
      lead.session.append('team/member', {
        version: 2, teamId: TeamId(lead.id),
        member: { id: SessionId('old-child'), name: 'legacy', description: 'old', provider: 'spawn', context: 'fresh', phase },
      })
    }
    for (const owner of [SessionId('old-child'), SessionId('nested'), SessionId('unrelated-root')]) {
      await expect(ctx.agentTeams.updateTask(lead, {
        taskId: task.id, expectedRevision: assigned.revision, action: 'reassign', owner,
      })).rejects.toMatchObject({ code: 'TEAM_MEMBER_NOT_FOUND' })
    }
  })

  it('constructs with the default task limit and serializes concurrent task commits', async () => {
    const { ctx, lead, teamFiber } = await setup([], {}, false)
    await teamFiber.dispose()
    class DirectTeamService extends TeamService {
      initialize(): Promise<void> { return this[Service.init]() }
    }
    const direct = new DirectTeamService(ctx)
    await direct.initialize()
    expect(direct.isEnabled(lead)).toBe(false)
    await direct.setEnabled(lead, true)
    const [first, second] = await Promise.all([
      direct.createTask(lead, { subject: 'one', description: 'one' }),
      direct.createTask(lead, { subject: 'two', description: 'two' }),
    ])
    expect([first.id, second.id]).toEqual([TeamTaskId('task-1'), TeamTaskId('task-2')])
  })

  it.each([
    ['create', 'disposed'], ['claim', 'disposed'], ['create', 'cancelled'], ['claim', 'cancelled'],
  ] as const)('rejects a queued %s after its caller is %s', async (action, stopped) => {
    const { ctx, lead } = await setup([])
    const child = await ctx.agents.create({
      sessionId: SessionId('queued-caller'), agentOptions: { provider: 'mock', model: 'mock' },
      meta: { origin: 'subagent', parentSession: lead.id },
      setup: (_ctx, agent) => { bindSubagentActivation(ctx, agent, lead) },
    })
    const task = await ctx.agentTeams.createTask(lead, { subject: 'existing', description: 'remains unclaimed' })
    const flush = ctx.sessions.flush.bind(ctx.sessions)
    const entered = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    vi.spyOn(ctx.sessions, 'flush').mockImplementationOnce(async (session) => {
      entered.resolve(undefined)
      await release.promise
      return await flush(session)
    })
    const creating = ctx.agentTeams.createTask(lead, { subject: 'blocking', description: 'holds the transaction queue' })
    try {
      await entered.promise
      const controller = new AbortController()
      const queued = action === 'create'
        ? ctx.agentTeams.createTask(child.agent, { subject: 'stopped', description: 'must not be committed' }, controller.signal)
        : ctx.agentTeams.updateTask(child.agent, { taskId: task.id, expectedRevision: task.revision, action: 'claim' }, controller.signal)
      const rejected = expect(queued).rejects.toMatchObject(stopped === 'disposed' ? { code: 'UNAUTHORIZED' } : { name: 'AbortError' })
      if (stopped === 'disposed') await child.dispose()
      else controller.abort()
      release.resolve(undefined)
      await creating
      await rejected
      expect(ctx.agentTeams.listTasks(lead).map(item => item.subject)).toEqual(['existing', 'blocking'])
      expect(ctx.agentTeams.getTask(lead, task.id)).toMatchObject({ revision: 1, status: 'pending' })
      expect(lead.inbox.nextStep).toHaveLength(0)
    } finally {
      release.resolve(undefined)
      await creating
    }
  })

  it('does not treat a descriptor-backed Session without a parent as a Team member', async () => {
    const { ctx, lead } = await setup([])
    lead.session.append('subagent/descriptor', { version: 3, mode: 'continuable', provider: 'spawn', label: 'forged' })
    expect(() => ctx.agentTeams.listTasks(lead)).toThrow(expect.objectContaining({ code: 'UNAUTHORIZED' }))
  })

  it('does not reinterpret an orphaned subagent child as a Team root', async () => {
    const { ctx } = await setup([textResponse('ordinary child done'), textResponse('orphan turn')])
    const parent = await ctx.agents.create({
      sessionId: SessionId('temporary-parent'),
      agentOptions: { provider: 'mock', model: 'mock' },
    })
    const child = (await spawn(ctx, parent.agent, 'orphan')).childId
    await waitNoAgent(ctx, child)
    await parent.dispose()
    const orphan = await ctx.agents.resume({
      resumeSessionId: child,
      agentOptions: { provider: 'mock', model: 'mock' },
    })
    expect(() => ctx.agentTeams.listTasks(orphan.agent)).toThrow(expect.objectContaining({ code: 'UNAUTHORIZED' }))
    orphan.agent.followup(createUserMessage({ content: content('run without a Team'), source: { kind: 'user' } }))
    await orphan.agent.whenIdle()
    await orphan.dispose()

    const rootWithOfflineSource = await ctx.agents.create({
      sessionId: SessionId('orphan-ordinary-root'),
      meta: { parentSession: SessionId('absent-parent') },
      agentOptions: { provider: 'mock', model: 'mock' },
    })
    await ctx.agentTeams.setEnabled(rootWithOfflineSource.agent, true)
    expect(ctx.agentTeams.listTasks(rootWithOfflineSource.agent)).toEqual([])
    await rootWithOfflineSource.dispose()
  })
})

describe('Team pause', () => {
  it.each(['spawn', 'fork'])('blocks new %s assignments throughout a paused tree until resume', async (provider) => {
    const { ctx, lead } = await setup(['hang', 'hang'])
    const running = await spawn(ctx, lead, 'active')
    const child = await waitRunning(ctx, running.childId)
    await ctx.agentTeams.setPaused(lead, { paused: true })
    const starts = vi.fn()
    ctx.on('subagent/start', starts)
    for (const parent of [lead, child]) {
      await expect(spawn(ctx, parent, 'blocked', provider)).rejects.toMatchObject({ code: 'TEAM_PAUSED' })
    }
    expect(starts).not.toHaveBeenCalled()
    expect(child.status).toBe('running')
    await ctx.agentTeams.setPaused(lead, { paused: false })
    const accepted = await spawn(ctx, lead, 'resumed', provider)
    await accepted.dispose()
    await running.dispose()
  })

  it('removes the pause check when the Team service unloads', async () => {
    const { ctx, lead, teamFiber } = await setup(['hang'], {}, false)
    await ctx.agentTeams.setPaused(lead, { paused: true })
    await expect(spawn(ctx, lead, 'blocked')).rejects.toMatchObject({ code: 'TEAM_PAUSED' })
    await teamFiber.dispose()
    const accepted = await spawn(ctx, lead, 'independent')
    await accepted.dispose()
  })

  it('rechecks the pause after local child creation before initial inbox delivery', async () => {
    const { ctx, lead, adapter } = await setup(['hang'])
    let pause: Promise<unknown> | undefined
    ctx.on('subagent/start', () => { pause = ctx.agentTeams.setPaused(lead, { paused: true }) })
    await expect(spawn(ctx, lead, 'pending')).rejects.toMatchObject({ code: 'TEAM_PAUSED' })
    await pause
    expect(adapter.requests).toHaveLength(0)
  })

  it('checks a pause appended during directory resolution before invoking the external provider', async () => {
    const { ctx, lead } = await setup([])
    const start = vi.fn(async () => { throw new Error('unexpected provider invocation') })
    ctx.subagents.registerProvider({
      name: 'external', inheritsParentContext: false, start,
      capabilities: { agentOptions: false, agentPreset: false, outputSchema: false, depthLimit: false },
    })
    const pending = spawn(ctx, lead, 'pending', 'external')
    const pause = ctx.agentTeams.setPaused(lead, { paused: true })
    await expect(pending).rejects.toMatchObject({ code: 'TEAM_PAUSED' })
    await pause
    expect(start).not.toHaveBeenCalled()
  })

  it('rejects a descendant pause and appends only changed values with the latest note', async () => {
    const { ctx, lead } = await setup(['hang'])
    const started = await spawn(ctx, lead, 'worker')
    const child = await waitRunning(ctx, started.childId)
    await expect(ctx.agentTeams.setPaused(child, { paused: true })).rejects.toMatchObject({ code: 'TEAM_LEAD_REQUIRED' })
    expect(lead.session.ownEvents().filter(event => event.type === 'team/pause')).toEqual([])
    expect(ctx.agentTeams.isPaused(lead)).toBe(false)

    const paused = await ctx.agentTeams.setPaused(lead, { paused: true, note: 'holding assignments' })
    expect(paused).toEqual({ paused: true, note: 'holding assignments' })
    expect(ctx.agentTeams.isPaused(lead)).toBe(true)
    expect(ctx.agentTeams.isPaused(child)).toBe(true)
    expect(lead.session.ownEvents().filter(event => event.type === 'team/pause')).toHaveLength(1)
    // Repeating the exact stored value flushes without a duplicate event.
    await expect(ctx.agentTeams.setPaused(lead, { paused: true, note: 'holding assignments' })).resolves.toEqual(paused)
    expect(lead.session.ownEvents().filter(event => event.type === 'team/pause')).toHaveLength(1)
    // A new note replaces the stored one; a fact without a note clears it.
    await expect(ctx.agentTeams.setPaused(lead, { paused: true, note: 'switching writers' }))
      .resolves.toEqual({ paused: true, note: 'switching writers' })
    await expect(ctx.agentTeams.setPaused(lead, { paused: true })).resolves.toEqual({ paused: true })
    expect(durable(lead)).toMatchObject({ paused: true })
    expect(durable(lead).note).toBeUndefined()
    expect(lead.session.ownEvents().filter(event => event.type === 'team/pause')).toHaveLength(3)
    await expect(ctx.agentTeams.setPaused(lead, { paused: false })).resolves.toEqual({ paused: false })
    expect(ctx.agentTeams.isPaused(lead)).toBe(false)
    expect(durable(lead)).toMatchObject({ paused: false })
    expect(lead.session.ownEvents().filter(event => event.type === 'team/pause')).toHaveLength(4)
    await started.dispose()
    await waitNoAgent(ctx, child.id)
  })

  it('normalizes the note before appending and refuses empty or oversized text', async () => {
    const { ctx, lead } = await setup([])
    await expect(ctx.agentTeams.setPaused(lead, { paused: true, note: '  ' })).rejects.toMatchObject({ code: 'TEAM_INVALID_ARGUMENT' })
    await expect(ctx.agentTeams.setPaused(lead, { paused: true, note: 'x'.repeat(16_385) }))
      .rejects.toMatchObject({ code: 'TEAM_INVALID_ARGUMENT' })
    expect(lead.session.ownEvents().filter(event => event.type === 'team/pause')).toEqual([])
    const cancelled = new AbortController()
    cancelled.abort(new Error('cancelled pause'))
    await expect(ctx.agentTeams.setPaused(lead, { paused: true }, cancelled.signal)).rejects.toThrow('cancelled pause')
    expect(lead.session.ownEvents().filter(event => event.type === 'team/pause')).toEqual([])
    const paused = await ctx.agentTeams.setPaused(lead, { paused: true, note: '  padded note  ' })
    expect(paused).toEqual({ paused: true, note: 'padded note' })
    // 8192 astral emoji stay inside the 16384 UTF-16 code unit limit.
    await expect(ctx.agentTeams.setPaused(lead, { paused: true, note: '🌱'.repeat(8_192) }))
      .resolves.toEqual({ paused: true, note: '🌱'.repeat(8_192) })
    await expect(ctx.agentTeams.setPaused(lead, { paused: true, note: '🌱'.repeat(8_193) }))
      .rejects.toMatchObject({ code: 'TEAM_INVALID_ARGUMENT' })
  })

  it('starts an ordinary fork without the inherited pause and applies its own selection', async () => {
    const { ctx, lead } = await setup([])
    await ctx.agentTeams.setPaused(lead, { paused: true, note: 'parent paused' })
    const handle = await ctx.agents.create({
      sessionId: SessionId('paused-fork'),
      seed: lead.session.snapshotEvents(),
      meta: { parentSession: lead.id, isSeeded: true },
      inheritedEventCount: SessionLogOffset(lead.session.seq),
      agentOptions: { provider: 'mock', model: 'mock' },
    })
    expect(ctx.agentTeams.isPaused(handle.agent)).toBe(false)
    expect(durable(handle.agent).paused).toBeUndefined()
    await ctx.agentTeams.setPaused(handle.agent, { paused: true })
    expect(ctx.agentTeams.isPaused(handle.agent)).toBe(true)
    // Restoring the same journal without an inherited prefix replays the pause.
    const replayed = await ctx.agents.create({
      sessionId: SessionId('paused-replay'),
      seed: handle.agent.session.snapshotEvents(),
      agentOptions: { provider: 'mock', model: 'mock' },
    })
    expect(ctx.agentTeams.isPaused(replayed.agent)).toBe(true)
    expect(durable(replayed.agent)).toMatchObject({ paused: true })
    await Promise.all([handle.dispose(), replayed.dispose()])
  })

  it('keeps the pause independent of the Team selection in both orders', async () => {
    const { ctx, lead } = await setup([], {}, false)
    // The pause changes while the board is off.
    await expect(ctx.agentTeams.setPaused(lead, { paused: true, note: 'off and paused' }))
      .resolves.toEqual({ paused: true, note: 'off and paused' })
    expect(ctx.agentTeams.isPaused(lead)).toBe(true)
    await expect(ctx.agentTeams.createTask(lead, { subject: 'off', description: 'board stays off' }))
      .rejects.toMatchObject({ code: 'TEAM_DISABLED' })
    // Enabling does not clear the pause; disabling keeps it.
    await ctx.agentTeams.setEnabled(lead, true)
    expect(ctx.agentTeams.isPaused(lead)).toBe(true)
    await ctx.agentTeams.setEnabled(lead, false)
    expect(ctx.agentTeams.isPaused(lead)).toBe(true)
    // Reverse order: pause appended after the latest off still applies beside it.
    await ctx.agentTeams.setEnabled(lead, true)
    await ctx.agentTeams.setPaused(lead, { paused: false })
    await ctx.agentTeams.setEnabled(lead, false)
    await ctx.agentTeams.setPaused(lead, { paused: true })
    expect(lead.session.ownEvents().filter(event => event.type === 'team/mode').map(event => event.data.enabled))
      .toEqual([true, false, true, false])
    expect(ctx.agentTeams.isPaused(lead)).toBe(true)
  })

  it('lets an admitted task mutation finish and later work start across a pause append', async () => {
    const { ctx, lead } = await setup([])
    const entered = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    const flush = ctx.sessions.flush.bind(ctx.sessions)
    vi.spyOn(ctx.sessions, 'flush').mockImplementationOnce(async (session) => {
      entered.resolve(undefined)
      await release.promise
      return await flush(session)
    })
    const admitted = ctx.agentTeams.createTask(lead, { subject: 'admitted', description: 'finishes after the pause' })
    await entered.promise
    const pausing = ctx.agentTeams.setPaused(lead, { paused: true, note: 'mid-flight' })
    try {
      // The appended pause acts immediately, and the admitted operation keeps its queue place.
      expect(ctx.agentTeams.isPaused(lead)).toBe(true)
      await pausing
    } finally {
      release.resolve(undefined)
      await Promise.allSettled([admitted, pausing])
    }
    await expect(admitted).resolves.toMatchObject({ subject: 'admitted' })
    // The pause gates only new spawn assignments: board work still starts and commits.
    await ctx.agentTeams.createTask(lead, { subject: 'later', description: 'board ignores the pause' })
    expect(ctx.agentTeams.listTasks(lead).map(task => task.subject)).toEqual(['admitted', 'later'])
    expect(ctx.agentTeams.isPaused(lead)).toBe(true)
  })

  it('keeps an unconfirmed pause visible and writes a repeat without a duplicate event', async () => {
    const { ctx, lead } = await setup([])
    const marked: string[] = []
    const receipt = {
      begin: () => { marked.push('begin') },
      recordUnconfirmed: (error: Error) => { marked.push(error.message); return true },
    }
    vi.spyOn(ctx.sessions, 'flush').mockRejectedValueOnce(new Error('storage unavailable'))
    await expect(ctx.agentTeams.setPausedForTool(lead, { paused: true, note: 'hold' }, SIGNAL, receipt))
      .rejects.toMatchObject({
        code: 'TEAM_PAUSE_PERSISTENCE_UNCONFIRMED',
        message: 'the Team pause is visible, but persistence was not confirmed; read it before retrying',
        cause: new Error('storage unavailable'),
      })
    expect(marked).toEqual(['begin', 'the Team pause is visible, but persistence was not confirmed; read it before retrying'])
    expect(ctx.agentTeams.isPaused(lead)).toBe(true)
    // The repeat of the same stored value flushes without appending a duplicate.
    await expect(ctx.agentTeams.setPausedForTool(lead, { paused: true, note: 'hold' }, SIGNAL, receipt)).resolves.toEqual({ paused: true, note: 'hold' })
    expect(lead.session.ownEvents().filter(event => event.type === 'team/pause')).toHaveLength(1)
    // A changed value appends and acts immediately even while its flush stays unconfirmed:
    // the appended fact is visible and governs, the unknown outcome is about durability only.
    vi.spyOn(ctx.sessions, 'flush').mockResolvedValue(false)
    await expect(ctx.agentTeams.setPaused(lead, { paused: false })).rejects.toMatchObject({ code: 'TEAM_PAUSE_PERSISTENCE_UNCONFIRMED' })
    expect(ctx.agentTeams.isPaused(lead)).toBe(false)
    expect(lead.session.ownEvents().filter(event => event.type === 'team/pause').map(event => event.data))
      .toEqual([{ version: 1, paused: true, note: 'hold' }, { version: 1, paused: false }])
  })
})

describe('Team shared task DAG', () => {
  it('fails loudly when the durable numeric task id space is exhausted', async () => {
    const { ctx, lead } = await setup([])
    const id = TeamTaskId(`task-${Number.MAX_SAFE_INTEGER}`)
    lead.session.append('team/task', {
      version: 2,
      teamId: TeamId(lead.id),
      task: {
        id,
        revision: 1,
        subject: 'last numeric task',
        description: 'occupies the final safe numeric task id',
        status: 'pending',
        blockedBy: [],
        writeScopes: [],
      },
    })
    await ctx.sessions.flush(lead.session)

    await expect(ctx.agentTeams.createTask(lead, {
      subject: 'cannot allocate',
      description: 'no safe numeric task id remains',
    })).rejects.toMatchObject({ code: 'TEAM_TASK_LIMIT' })
  })

  it('bounds non-deleted tasks while retaining deleted task ids as tombstones', async () => {
    const { ctx, lead } = await setup([], { maxTasks: 1 })
    const first = await ctx.agentTeams.createTask(lead, { subject: 'first', description: 'first task' })
    await expect(ctx.agentTeams.createTask(lead, { subject: 'overflow', description: 'overflow task' }))
      .rejects.toMatchObject({ code: 'TEAM_TASK_LIMIT' })

    const deleted = await ctx.agentTeams.updateTask(lead, {
      taskId: first.id,
      expectedRevision: first.revision,
      action: 'delete',
    })
    const second = await ctx.agentTeams.createTask(lead, { subject: 'second', description: 'second task' })
    expect(deleted.status).toBe('deleted')
    expect(second.id).toBe(TeamTaskId('task-2'))
    expect(ctx.agentTeams.getTask(lead, first.id).status).toBe('deleted')
    expect(ctx.agentTeams.listTasks(lead).map(task => task.id)).toEqual([second.id])
  })

  it('enforces CAS, ownership, dependencies, transitions, and write-scope warnings', async () => {
    const { ctx, lead } = await setup(['hang', 'hang', textResponse('beta integrated update')])
    const firstMember = await spawn(ctx, lead, 'alpha')
    const alpha = await waitRunning(ctx, firstMember.childId)
    const secondMember = await spawn(ctx, lead, 'beta')
    const beta = await waitRunning(ctx, secondMember.childId)

    const first = await ctx.agentTeams.createTask(alpha, {
      subject: 'first',
      description: 'first task',
      writeScopes: ['src', './src', 'src'],
    })
    const second = await ctx.agentTeams.createTask(beta, {
      subject: 'second',
      description: 'second task',
      blockedBy: [first.id],
      writeScopes: ['src/feature'],
    })
    expect(first.writeScopes).toEqual(['src'])
    await expect(ctx.agentTeams.updateTask(beta, {
      taskId: second.id,
      expectedRevision: second.revision,
      action: 'claim',
    })).rejects.toMatchObject({ code: 'TEAM_TASK_BLOCKED' })

    const claimed = await ctx.agentTeams.updateTask(alpha, {
      taskId: first.id,
      expectedRevision: first.revision,
      action: 'claim',
    })
    await expect(ctx.agentTeams.updateTask(beta, {
      taskId: first.id,
      expectedRevision: claimed.revision,
      action: 'claim',
    })).rejects.toMatchObject({ code: 'TEAM_TASK_ALREADY_CLAIMED' })
    expect(ctx.agentTeams.getTask(beta, second.id)).toMatchObject({
      ready: false,
      writeScopeWarnings: [`write scopes overlap with ${first.id}`],
    })
    await expect(ctx.agentTeams.updateTask(beta, {
      taskId: first.id,
      expectedRevision: claimed.revision,
      action: 'edit',
      subject: 'stolen',
    })).rejects.toMatchObject({ code: 'TEAM_TASK_UNAUTHORIZED' })
    await expect(ctx.agentTeams.updateTask(alpha, {
      taskId: first.id,
      expectedRevision: first.revision,
      action: 'complete',
    })).rejects.toMatchObject({ code: 'TEAM_TASK_STALE_REVISION' })

    const completed = await ctx.agentTeams.updateTask(alpha, {
      taskId: first.id,
      expectedRevision: claimed.revision,
      action: 'complete',
    })
    expect(completed.status).toBe('completed')
    expect(ctx.agentTeams.getTask(beta, second.id).ready).toBe(true)
    const secondClaim = await ctx.agentTeams.updateTask(beta, {
      taskId: second.id,
      expectedRevision: second.revision,
      action: 'claim',
    })
    const released = await ctx.agentTeams.updateTask(beta, {
      taskId: second.id,
      expectedRevision: secondClaim.revision,
      action: 'release',
    })
    expect(released).toMatchObject({ status: 'pending', ready: true })
    expect('ownerId' in released).toBe(false)
    expect('ownerName' in released).toBe(false)

    await Promise.all([firstMember.dispose(), secondMember.dispose()])
    await Promise.all([waitNoAgent(ctx, alpha.id), waitNoAgent(ctx, beta.id)])
  })

  it('rejects malformed scopes and every invalid dependency relation', async () => {
    const { ctx, lead } = await setup([])
    const first = await ctx.agentTeams.createTask(lead, { subject: 'one', description: 'one' })
    const second = await ctx.agentTeams.createTask(lead, {
      subject: 'two', description: 'two', blockedBy: [first.id],
    })
    await expect(ctx.agentTeams.createTask(lead, {
      subject: 'bad', description: 'bad', blockedBy: [TeamTaskId('missing')],
    })).rejects.toMatchObject({ code: 'TEAM_TASK_NOT_FOUND' })
    await expect(ctx.agentTeams.updateTask(lead, {
      taskId: first.id,
      expectedRevision: first.revision,
      action: 'set_dependencies',
      blockedBy: [second.id],
    })).rejects.toMatchObject({ code: 'TEAM_TASK_DEPENDENCY_CYCLE' })
    await expect(ctx.agentTeams.updateTask(lead, {
      taskId: first.id,
      expectedRevision: first.revision,
      action: 'set_dependencies',
      blockedBy: [first.id],
    })).rejects.toMatchObject({ code: 'TEAM_TASK_DEPENDENCY_CYCLE' })
    await expect(ctx.agentTeams.updateTask(lead, {
      taskId: first.id,
      expectedRevision: first.revision,
      action: 'set_dependencies',
      blockedBy: [second.id, second.id],
    })).rejects.toMatchObject({ code: 'TEAM_INVALID_ARGUMENT' })
    for (const scope of ['', '.', '..', '/root', 'C:\\root', 'C:root', 'a//b', 'a/../b']) {
      await expect(ctx.agentTeams.createTask(lead, {
        subject: 'scope', description: 'scope', writeScopes: [scope],
      })).rejects.toMatchObject({ code: 'TEAM_INVALID_WRITE_SCOPE' })
    }
  })

  it('rejects incomplete mutations, invalid transitions, and deletion of a live blocker', async () => {
    const { ctx, lead } = await setup([])
    await expect(ctx.agentTeams.createTask(lead, { subject: ' ', description: 'invalid' }))
      .rejects.toMatchObject({ code: 'TEAM_INVALID_ARGUMENT' })
    await expect(ctx.agentTeams.createTask(lead, { subject: 'invalid', description: '' }))
      .rejects.toMatchObject({ code: 'TEAM_INVALID_ARGUMENT' })
    await expect(ctx.agentTeams.createTask(lead, { subject: 'x'.repeat(201), description: 'too long' }))
      .rejects.toMatchObject({ code: 'TEAM_INVALID_ARGUMENT' })
    const blocker = await ctx.agentTeams.createTask(lead, { subject: 'blocker', description: 'blocker' })
    await ctx.agentTeams.createTask(lead, {
      subject: 'dependent', description: 'dependent', blockedBy: [blocker.id],
    })
    expect(() => ctx.agentTeams.getTask(lead, TeamTaskId('missing')))
      .toThrow(expect.objectContaining({ code: 'TEAM_TASK_NOT_FOUND' }))
    for (const action of ['release', 'complete', 'reopen'] as const) {
      await expect(ctx.agentTeams.updateTask(lead, {
        taskId: blocker.id,
        expectedRevision: blocker.revision,
        action,
      })).rejects.toMatchObject({ code: 'TEAM_TASK_INVALID_TRANSITION' })
    }
    await expect(ctx.agentTeams.updateTask(lead, {
      taskId: blocker.id,
      expectedRevision: blocker.revision,
      action: 'edit',
    })).rejects.toMatchObject({ code: 'TEAM_INVALID_ARGUMENT' })
    await expect(ctx.agentTeams.updateTask(lead, {
      taskId: blocker.id,
      expectedRevision: blocker.revision,
      action: 'set_dependencies',
    })).rejects.toMatchObject({ code: 'TEAM_INVALID_ARGUMENT' })
    await expect(ctx.agentTeams.updateTask(lead, {
      taskId: blocker.id,
      expectedRevision: blocker.revision,
      action: 'delete',
    })).rejects.toMatchObject({ code: 'TEAM_TASK_HAS_DEPENDENTS' })
  })

  it('supports Lead reassignment, completion, reopen, and deletion permissions', async () => {
    const { ctx, lead } = await setup(['hang'])
    const started = await spawn(ctx, lead, 'owner')
    const owner = await waitRunning(ctx, started.childId)
    const task = await ctx.agentTeams.createTask(owner, { subject: 'lifecycle', description: 'lifecycle' })
    const assigned = await ctx.agentTeams.updateTask(lead, {
      taskId: task.id,
      expectedRevision: task.revision,
      action: 'reassign',
      owner: owner.id,
    })
    await expect(ctx.agentTeams.updateTask(owner, {
      taskId: task.id,
      expectedRevision: assigned.revision,
      action: 'reassign',
      owner: lead.id,
    })).rejects.toMatchObject({ code: 'TEAM_LEAD_REQUIRED' })
    const complete = await ctx.agentTeams.updateTask(owner, {
      taskId: task.id,
      expectedRevision: assigned.revision,
      action: 'complete',
    })
    await expect(ctx.agentTeams.updateTask(lead, {
      taskId: task.id,
      expectedRevision: complete.revision,
      action: 'reassign',
      owner: lead.id,
    })).rejects.toMatchObject({ code: 'TEAM_TASK_INVALID_TRANSITION' })
    const reopened = await ctx.agentTeams.updateTask(owner, {
      taskId: task.id,
      expectedRevision: complete.revision,
      action: 'reopen',
    })
    expect(reopened).not.toHaveProperty('ownerId')
    expect(reopened).not.toHaveProperty('ownerName')
    const claimed = await ctx.agentTeams.updateTask(owner, {
      taskId: task.id,
      expectedRevision: reopened.revision,
      action: 'claim',
    })
    const deleted = await ctx.agentTeams.updateTask(owner, {
      taskId: task.id,
      expectedRevision: claimed.revision,
      action: 'delete',
    })
    expect(deleted.status).toBe('deleted')
    expect(ctx.agentTeams.listTasks(lead)).toEqual([])
    await expect(ctx.agentTeams.updateTask(owner, {
      taskId: task.id,
      expectedRevision: deleted.revision,
      action: 'edit',
      subject: 'late',
    })).rejects.toMatchObject({ code: 'TEAM_TASK_DELETED' })
    await started.dispose()
    await waitNoAgent(ctx, owner.id)
  })

  it('covers partial edits, Lead ownership, unassignment, and blocked reassignment', async () => {
    const { ctx, lead } = await setup(['hang'])
    const started = await spawn(ctx, lead, 'editor')
    const editor = await waitRunning(ctx, started.childId)
    const blocker = await ctx.agentTeams.createTask(lead, { subject: 'blocker', description: 'blocker' })
    const task = await ctx.agentTeams.createTask(lead, {
      subject: 'draft',
      description: 'draft description',
      blockedBy: [blocker.id],
    })
    await expect(ctx.agentTeams.updateTask(lead, {
      taskId: TeamTaskId('missing-update'), expectedRevision: 1, action: 'delete',
    })).rejects.toMatchObject({ code: 'TEAM_TASK_NOT_FOUND' })
    await expect(ctx.agentTeams.updateTask(lead, {
      taskId: task.id, expectedRevision: task.revision, action: 'reassign', owner: editor.id,
    })).rejects.toMatchObject({ code: 'TEAM_TASK_BLOCKED' })

    const leadClaim = await ctx.agentTeams.updateTask(lead, {
      taskId: blocker.id, expectedRevision: blocker.revision, action: 'claim',
    })
    expect(leadClaim).toMatchObject({ ownerId: lead.id, ownerName: 'lead' })
    const completedBlocker = await ctx.agentTeams.updateTask(lead, {
      taskId: blocker.id, expectedRevision: leadClaim.revision, action: 'complete',
    })
    expect(completedBlocker.status).toBe('completed')
    const assigned = await ctx.agentTeams.updateTask(lead, {
      taskId: task.id, expectedRevision: task.revision, action: 'reassign', owner: editor.id,
    })
    const subject = await ctx.agentTeams.updateTask(editor, {
      taskId: task.id, expectedRevision: assigned.revision, action: 'edit', subject: 'edited subject',
    })
    const description = await ctx.agentTeams.updateTask(editor, {
      taskId: task.id,
      expectedRevision: subject.revision,
      action: 'edit',
      description: 'edited description',
    })
    const scopes = await ctx.agentTeams.updateTask(editor, {
      taskId: task.id,
      expectedRevision: description.revision,
      action: 'edit',
      writeScopes: ['src/nested'],
    })
    expect(scopes).toMatchObject({
      subject: 'edited subject',
      description: 'edited description',
      writeScopes: ['src/nested'],
    })
    const unassigned = await ctx.agentTeams.updateTask(lead, {
      taskId: task.id, expectedRevision: scopes.revision, action: 'reassign',
    })
    expect(unassigned).toMatchObject({ status: 'pending' })
    expect('ownerId' in unassigned).toBe(false)
    expect('ownerName' in unassigned).toBe(false)

    const broad = await ctx.agentTeams.createTask(lead, {
      subject: 'broad scope', description: 'broad scope', writeScopes: ['src'],
    })
    const narrow = await ctx.agentTeams.createTask(lead, {
      subject: 'narrow scope', description: 'narrow scope', writeScopes: ['src/nested'],
    })
    const disjoint = await ctx.agentTeams.createTask(lead, {
      subject: 'disjoint scope', description: 'disjoint scope', writeScopes: ['docs'],
    })
    await ctx.agentTeams.updateTask(lead, {
      taskId: broad.id, expectedRevision: broad.revision, action: 'claim',
    })
    await ctx.agentTeams.updateTask(lead, {
      taskId: narrow.id, expectedRevision: narrow.revision, action: 'claim',
    })
    await ctx.agentTeams.updateTask(lead, {
      taskId: disjoint.id, expectedRevision: disjoint.revision, action: 'claim',
    })
    expect(ctx.agentTeams.getTask(lead, broad.id).writeScopeWarnings)
      .toEqual([`write scopes overlap with ${narrow.id}`])

    const rootAssigned = await ctx.agentTeams.updateTask(lead, {
      taskId: task.id, expectedRevision: unassigned.revision, action: 'reassign', owner: lead.id,
    })
    expect(rootAssigned).toMatchObject({ status: 'in_progress', ownerId: lead.id, ownerName: 'lead' })

    await started.dispose()
    await waitNoAgent(ctx, editor.id)
  })
})

describe('Task-board persistence', () => {
  it('commits tasks without writing inboxes or starting idle agents', async () => {
    const { ctx, lead, adapter } = await setup([])
    const alpha = await resident(ctx, lead, 'notify-alpha')
    const beta = (await ctx.agents.create({
      sessionId: SessionId('notify-beta'), meta: { origin: 'subagent', parentSession: alpha.id },
      agentOptions: { provider: 'mock', model: 'mock' },
      setup: (_ctx, agent) => { bindSubagentActivation(ctx, agent, lead, [lead.id, alpha.id]) },
    })).agent
    const unrelated = await ctx.agentLoop.create(SessionId('unrelated'), { provider: 'mock', model: 'mock' })
    const unbound = (await ctx.agents.create({
      sessionId: SessionId('unbound-subagent'),
      meta: { origin: 'subagent', parentSession: lead.id },
      agentOptions: { provider: 'mock', model: 'mock' },
    })).agent
    const first = await ctx.agentTeams.createTask(lead, { subject: 'one', description: 'first change' })
    await ctx.agentTeams.updateTask(beta, {
      taskId: first.id, expectedRevision: first.revision, action: 'claim',
    })
    for (const agent of [lead, alpha, beta, unrelated, unbound]) {
      expect(agent.inbox.nextStep).toHaveLength(0)
      expect(agent.inbox.nextTurn).toHaveLength(0)
      expect(agent.status).toBe('idle')
      expect(agent.session.snapshotEvents().filter(event => event.type === 'agent/inbox/spliced')).toHaveLength(0)
    }
    expect(adapter.requests).toHaveLength(0)
  })

  it('resolves task commits only after persistence succeeds', async () => {
    const { ctx, lead } = await setup([])
    const flush = ctx.sessions.flush.bind(ctx.sessions)
    const entered = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    vi.spyOn(ctx.sessions, 'flush').mockImplementationOnce(async (session) => {
      entered.resolve(undefined)
      await release.promise
      return await flush(session)
    })
    let committed = false
    const creating = ctx.agentTeams.createTask(lead, { subject: 'one', description: 'wait for flush' }).then((task) => {
      committed = true
      return task
    })
    try {
      await entered.promise
      expect(committed).toBe(false)
    } finally {
      release.resolve(undefined)
      await creating
    }
    expect(committed).toBe(true)
    vi.spyOn(ctx.sessions, 'flush').mockRejectedValueOnce(new Error('storage unavailable'))
    await expect(ctx.agentTeams.createTask(lead, { subject: 'two', description: 'failed flush' })).rejects.toMatchObject({
      code: 'TEAM_TASK_PERSISTENCE_UNCONFIRMED',
      message: 'task "task-2" revision 1 is visible, but persistence was not confirmed; read the task before retrying',
      cause: new Error('storage unavailable'),
    })
    expect(ctx.agentTeams.getTask(lead, TeamTaskId('task-2'))).toMatchObject({ subject: 'two', revision: 1 })
    expect(ctx.agentTeams.listTasks(lead)).toHaveLength(2)
    await expect(ctx.agentTeams.updateTask(lead, {
      taskId: TeamTaskId('task-1'), expectedRevision: 99, action: 'claim',
    })).rejects.toMatchObject({ code: 'TEAM_TASK_STALE_REVISION' })
  })

  it('reports unconfirmed task revisions when no flush listener participates', async () => {
    const { ctx, lead } = await setup([])
    vi.spyOn(ctx.sessions, 'flush').mockResolvedValue(false)

    await expect(ctx.agentTeams.createTask(lead, { subject: 'unconfirmed', description: 'read before retrying' }))
      .rejects.toMatchObject({ code: 'TEAM_TASK_PERSISTENCE_UNCONFIRMED' })
    const taskId = TeamTaskId('task-1')
    expect(ctx.agentTeams.getTask(lead, taskId)).toMatchObject({ subject: 'unconfirmed', revision: 1 })

    await expect(ctx.agentTeams.updateTask(lead, { taskId, expectedRevision: 1, action: 'claim' }))
      .rejects.toMatchObject({ code: 'TEAM_TASK_PERSISTENCE_UNCONFIRMED' })
    expect(ctx.agentTeams.getTask(lead, taskId)).toMatchObject({ revision: 2, ownerId: lead.id })
  })

})

describe('Result drafts', () => {
  const receipt = { begin() {}, recordUnconfirmed: () => false }

  /** Real spawned author and reviewer so durable-catalog discovery can resolve the reviewer. */
  async function draftFixture() {
    const { ctx, lead, adapter } = await setup(['hang', 'hang'])
    const workerActivation = await spawn(ctx, lead, 'worker')
    const worker = await waitRunning(ctx, workerActivation.childId)
    const checkerActivation = await spawn(ctx, lead, 'checker')
    const checker = await waitRunning(ctx, checkerActivation.childId)
    const task = await ctx.agentTeams.createTask(lead, { subject: 'result work', description: 'owned result' })
    const owned = await ctx.agentTeams.updateTask(worker, {
      taskId: task.id, expectedRevision: task.revision, action: 'claim',
    })
    return {
      ctx, lead, adapter, worker, checker, task, owned,
      /** Dispose both hanging activations inside the test body, like the shared-root-mode tests. */
      finish: async () => {
        await workerActivation.dispose()
        await checkerActivation.dispose()
      },
    }
  }

  async function submit(ctx: Context, agent: Agent, owned: { id: TeamTaskId; revision: number }, draftRevision: number, snapshot = 'exact inputs and result') {
    return ctx.agentTeams.submitDraftForTool(agent, {
      taskId: owned.id, expectedTaskRevision: owned.revision, expectedDraftRevision: draftRevision, snapshot,
    }, SIGNAL, receipt)
  }

  it('keeps the goal open until the combined result passes review after all component versions', async () => {
    const { ctx, lead } = await setup(['hang', 'hang'])
    await ctx.plugin(GoalService)
    const team = ctx.agentTeams
    const owner = await spawn(ctx, lead, 'owner')
    const reviewer = await spawn(ctx, lead, 'reviewer')
    const worker = await waitRunning(ctx, owner.childId)
    const checker = await waitRunning(ctx, reviewer.childId)
    const goal = ctx.goals.create(lead, { objective: 'verify both paths together' })
    const close = () => ctx.goals.complete(lead, goal)
    const start = async (subject: string, blockedBy: TeamTaskId[] = []) => {
      const task = await team.createTask(lead, { subject, description: subject, blockedBy })
      return team.updateTask(worker, { taskId: task.id, action: 'claim', expectedRevision: task.revision })
    }
    const check = async (task: { id: TeamTaskId; revision: number }, pass: boolean, previous = 0) => {
      const target = { taskId: task.id, expectedTaskRevision: task.revision }
      await submit(ctx, worker, task, previous, pass ? 'both cases pass' : 'second case failed')
      const draft = { ...target, expectedDraftRevision: previous + 1 }
      await team.assignDraftReviewerForTool(lead, {
        ...draft, expectedAssignmentRevision: previous, reviewer: checker.id,
      }, SIGNAL, receipt)
      const version = { ...draft, expectedAssignmentRevision: previous + 1 }
      await team.reviewDraftForTool(checker, {
        ...version, verdict: pass ? 'verified' : 'failed', ...pass ? {} : { blocking: ['second case'] },
      }, SIGNAL, receipt)
      if (!pass) return
      await team.acceptDraftForTool(lead, {
        ...version, decision: 'accept', summary: 'verified both criteria', limitations: 'local only', userDecisions: 'skip release',
      }, SIGNAL, receipt)
      await team.updateTask(worker, { taskId: task.id, action: 'complete', expectedRevision: task.revision })
    }
    const first = await start('first')
    const second = await start('second')
    await check(first, true)
    expect(close).toThrow(/unfinished/)
    await check(second, true)
    expect(close).toThrow(/combined/)
    const integration = await start('verify both', [first.id, second.id])
    await check(integration, false)
    expect(close).toThrow(/unfinished/)
    expect(ctx.goals.get(lead)).toMatchObject({ phase: 'active', revision: goal.revision })
    await check(integration, true, 1)
    await team.createTask(lead, { subject: 'later', description: 'unrelated' })
    const updated = ctx.goals.edit(lead, goal, { objective: 'verify both paths after restart' })
    expect(close).toThrow(expect.objectContaining({ code: 'GOAL_STALE_REVISION' }))
    expect(() => ctx.goals.complete(lead, updated)).toThrow(/updated goal/)
    await check(await start('restart check', [integration.id]), true)
    expect(ctx.agentTeams.getGoalReport(lead)).toBeUndefined()
    expect(ctx.goals.complete(lead, updated).phase).toBe('complete')
    const report = ctx.agentTeams.getGoalReport(lead)
    expect(report).toMatchObject({ original: goal.objective, objective: updated.objective })
    expect(report?.results.find(row => row.id === integration.id)).toMatchObject({
      draftRevision: 2, evidence: 'both cases pass', verdict: 'verified',
      limitations: 'local only', userDecisions: 'skip release',
    })
    expect(report?.results).toHaveLength(4)
    expect(() => ctx.agentTeams.getGoalReport(worker)).toThrow(/Lead/)
    await expect(team.getTaskHistory(worker, integration.id)).rejects.toMatchObject({ code: 'TEAM_LEAD_REQUIRED' })
    await team.updateTask(lead, { taskId: integration.id, action: 'reopen', expectedRevision: integration.revision + 1 })
    await team.setEnabled(lead, false)
    expect(ctx.agentTeams.getGoalReport(lead)).toEqual(report)
    const history = await team.getTaskHistory(lead, integration.id)
    expect(history.rows[0]?.kind).toBe('pending')
    expect(history.rows.filter(row => row.kind === 'review').map(row => row.detail)).toEqual(['verified', 'failed\nsecond case'])
    expect(history.rows.find(row => row.kind === 'accept')?.detail).toContain('verified both criteria')
    expect(durable(lead).report).toEqual(report)
    const checkpoint = ctx.sessionProjections.checkpoint(lead.session)
    const restored = ctx.sessionProjections.restore(checkpoint, [], lead.session.seq, lead.session.header, SessionLogOffset(0))
    expect(restored.snapshot.values.agentTeam?.reportSeq).toBe(report?.seq)
    expect(JSON.stringify(restored.snapshot.values.agentTeam)).not.toContain('skip release')
    expect(teamProjectionDefinition.stateSchema.parse(restored.checkpoint.agentTeam!.val).report).toEqual(report)
    await owner.dispose()
    await reviewer.dispose()
    const next = ctx.goals.create(lead, { objective: 'ordinary chat' })
    expect(ctx.goals.complete(lead, next).phase).toBe('complete')
  })

  it('runs the owner, Lead, and assigned reviewer through one confirmed chain', async () => {
    const { ctx, lead, worker, checker, owned, finish } = await draftFixture()
    const submitted = await submit(ctx, worker, owned, 0)
    expect(submitted.confirmed).toBe(true)
    expect(submitted.draft).toMatchObject({ revision: 1, authorId: worker.id, taskRevision: owned.revision })

    const assigned = await ctx.agentTeams.assignDraftReviewerForTool(lead, {
      taskId: owned.id, expectedTaskRevision: owned.revision, expectedDraftRevision: 1, expectedAssignmentRevision: 0,
      reviewer: checker.id,
    }, SIGNAL, receipt)
    expect(assigned.confirmed).toBe(true)
    expect(assigned.assignment).toMatchObject({ revision: 1, reviewerId: checker.id, draftRevision: 1 })

    const reviewed = await ctx.agentTeams.reviewDraftForTool(checker, {
      taskId: owned.id, expectedTaskRevision: owned.revision, expectedDraftRevision: 1, expectedAssignmentRevision: 1,
      verdict: 'independent conclusion',
    }, SIGNAL, receipt)
    expect(reviewed.confirmed).toBe(true)
    expect(reviewed.review).toMatchObject({ reviewerId: checker.id, assignmentRevision: 1 })

    const view = ctx.agentTeams.getDraft(worker, owned.id)
    expect(view).toMatchObject({
      taskId: owned.id, taskRevision: owned.revision, confirmed: false,
      draft: { revision: 1, authorId: worker.id },
      assignment: { revision: 1, reviewerId: checker.id, stale: false },
      review: { reviewerId: checker.id, stale: false },
    })

    const events = lead.session.snapshotEvents().filter(event => event.type === 'team/draft')
    expect(events.map(event => event.data.fact.kind)).toEqual(['submit', 'assign', 'review'])
    expect(lead.inbox.nextStep).toHaveLength(0)
    expect(worker.inbox.nextStep).toHaveLength(0)
    await finish()
  })

  it('invalidates assignments and reviews after a new draft version or assignment replacement', async () => {
    const { ctx, lead, worker, checker, owned, finish } = await draftFixture()
    await submit(ctx, worker, owned, 0)
    await ctx.agentTeams.assignDraftReviewerForTool(lead, {
      taskId: owned.id, expectedTaskRevision: owned.revision, expectedDraftRevision: 1, expectedAssignmentRevision: 0,
      reviewer: checker.id,
    }, SIGNAL, receipt)
    await ctx.agentTeams.reviewDraftForTool(checker, {
      taskId: owned.id, expectedTaskRevision: owned.revision, expectedDraftRevision: 1, expectedAssignmentRevision: 1,
      verdict: 'first conclusion',
    }, SIGNAL, receipt)
    await submit(ctx, worker, owned, 1, 'revised result')

    const stale = ctx.agentTeams.getDraft(worker, owned.id)
    expect(stale.assignment).toMatchObject({ stale: true })
    expect(stale.review).toMatchObject({ stale: true })
    // The stale assignment cannot authorize a review of the new version.
    await expect(ctx.agentTeams.reviewDraftForTool(checker, {
      taskId: owned.id, expectedTaskRevision: owned.revision, expectedDraftRevision: 2, expectedAssignmentRevision: 1,
      verdict: 'old review on new draft',
    }, SIGNAL, receipt)).rejects.toMatchObject({ code: 'TEAM_DRAFT_STALE_REVISION' })
    // The Lead explicitly assigns the same reviewer to the new combination.
    await ctx.agentTeams.assignDraftReviewerForTool(lead, {
      taskId: owned.id, expectedTaskRevision: owned.revision, expectedDraftRevision: 2, expectedAssignmentRevision: 1,
      reviewer: checker.id,
    }, SIGNAL, receipt)
    const fresh = ctx.agentTeams.getDraft(worker, owned.id)
    expect(fresh.assignment).toMatchObject({ revision: 2, stale: false })
    expect(fresh.review).toMatchObject({ stale: true })
    await expect(ctx.agentTeams.reviewDraftForTool(checker, {
      taskId: owned.id, expectedTaskRevision: owned.revision, expectedDraftRevision: 2, expectedAssignmentRevision: 2,
      verdict: 'second conclusion',
    }, SIGNAL, receipt)).resolves.toMatchObject({ confirmed: true, review: { assignmentRevision: 2 } })
    await finish()
  })

  it('rejects draft mutations from the wrong actor with typed errors', async () => {
    const { ctx, lead, worker, checker, owned, finish } = await draftFixture()
    await submit(ctx, worker, owned, 0)
    // The Lead is not the current owner and cannot submit the owner's draft.
    await expect(ctx.agentTeams.submitDraftForTool(lead, {
      taskId: owned.id, expectedTaskRevision: owned.revision, expectedDraftRevision: 1, snapshot: 'lead takeover',
    }, SIGNAL, receipt)).rejects.toMatchObject({ code: 'TEAM_TASK_UNAUTHORIZED' })
    // Only the Lead assigns.
    await expect(ctx.agentTeams.assignDraftReviewerForTool(worker, {
      taskId: owned.id, expectedTaskRevision: owned.revision, expectedDraftRevision: 1, expectedAssignmentRevision: 0,
      reviewer: checker.id,
    }, SIGNAL, receipt)).rejects.toMatchObject({ code: 'TEAM_LEAD_REQUIRED' })
    // The author cannot be assigned to review their own draft.
    await expect(ctx.agentTeams.assignDraftReviewerForTool(lead, {
      taskId: owned.id, expectedTaskRevision: owned.revision, expectedDraftRevision: 1, expectedAssignmentRevision: 0,
      reviewer: worker.id,
    }, SIGNAL, receipt)).rejects.toMatchObject({ code: 'TEAM_DRAFT_SELF_REVIEW' })
    await ctx.agentTeams.assignDraftReviewerForTool(lead, {
      taskId: owned.id, expectedTaskRevision: owned.revision, expectedDraftRevision: 1, expectedAssignmentRevision: 0,
      reviewer: checker.id,
    }, SIGNAL, receipt)
    // The unassigned author is rejected as unauthorized; the author-assignment refusal above owns self-review.
    await expect(ctx.agentTeams.reviewDraftForTool(worker, {
      taskId: owned.id, expectedTaskRevision: owned.revision, expectedDraftRevision: 1, expectedAssignmentRevision: 1,
      verdict: 'author review',
    }, SIGNAL, receipt)).rejects.toMatchObject({ code: 'TEAM_DRAFT_UNAUTHORIZED' })
    await expect(ctx.agentTeams.reviewDraftForTool(lead, {
      taskId: owned.id, expectedTaskRevision: owned.revision, expectedDraftRevision: 1, expectedAssignmentRevision: 1,
      verdict: 'unassigned review',
    }, SIGNAL, receipt)).rejects.toMatchObject({ code: 'TEAM_DRAFT_UNAUTHORIZED' })
    // A reviewer outside the tree cannot be assigned.
    const stranger = await ctx.agentLoop.create(SessionId('draft-stranger'), { provider: 'mock', model: 'mock' })
    await ctx.agentTeams.setEnabled(stranger, true)
    await expect(ctx.agentTeams.assignDraftReviewerForTool(lead, {
      taskId: owned.id, expectedTaskRevision: owned.revision, expectedDraftRevision: 1, expectedAssignmentRevision: 1,
      reviewer: stranger.id,
    }, SIGNAL, receipt)).rejects.toMatchObject({ code: 'TEAM_MEMBER_NOT_FOUND' })
    expect(lead.session.snapshotEvents().filter(event => event.type === 'team/draft').map(event => event.data.fact.kind))
      .toEqual(['submit', 'assign'])
    await finish()
  })

  it('rejects stale revisions and oversized snapshots before appending', async () => {
    const { ctx, lead, worker, checker, owned, finish } = await draftFixture()
    await submit(ctx, worker, owned, 0)
    await expect(submit(ctx, worker, owned, 0)).rejects.toMatchObject({ code: 'TEAM_DRAFT_STALE_REVISION' })
    await expect(submit(ctx, worker, { ...owned, revision: owned.revision + 1 }, 1))
      .rejects.toMatchObject({ code: 'TEAM_TASK_STALE_REVISION' })
    await expect(ctx.agentTeams.submitDraftForTool(worker, {
      taskId: owned.id, expectedTaskRevision: owned.revision, expectedDraftRevision: 1,
      snapshot: 'x'.repeat(16_385),
    }, SIGNAL, receipt)).rejects.toMatchObject({ code: 'TEAM_INVALID_ARGUMENT' })
    // 8192 astral emoji stay inside the 16384 UTF-16 code unit limit.
    await expect(submit(ctx, worker, owned, 1, '🌱'.repeat(8_192))).resolves.toMatchObject({ confirmed: true })
    await expect(submit(ctx, worker, owned, 2, '🌱'.repeat(8_193)))
      .rejects.toMatchObject({ code: 'TEAM_INVALID_ARGUMENT' })
    await expect(ctx.agentTeams.assignDraftReviewerForTool(lead, {
      taskId: owned.id, expectedTaskRevision: owned.revision, expectedDraftRevision: 9, expectedAssignmentRevision: 0,
      reviewer: checker.id,
    }, SIGNAL, receipt)).rejects.toMatchObject({ code: 'TEAM_DRAFT_STALE_REVISION' })
    expect(lead.session.snapshotEvents().filter(event => event.type === 'team/draft')).toHaveLength(2)
    await finish()
  })

  it('serializes concurrent submissions and reports the loser as stale without a second event', async () => {
    const { ctx, worker, owned, lead, finish } = await draftFixture()
    const [first, second] = await Promise.allSettled([
      submit(ctx, worker, owned, 0, 'concurrent one'),
      submit(ctx, worker, owned, 0, 'concurrent two'),
    ])
    expect(first).toMatchObject({ status: 'fulfilled' })
    expect(second).toMatchObject({ status: 'rejected', reason: { code: 'TEAM_DRAFT_STALE_REVISION' } })
    expect(lead.session.snapshotEvents().filter(event => event.type === 'team/draft')).toHaveLength(1)
    expect(ctx.agentTeams.getDraft(worker, owned.id).draft).toMatchObject({ revision: 1 })
    await finish()
  })

  it('reports an unconfirmed draft after append without repeating the write', async () => {
    const { ctx, worker, owned, lead, finish } = await draftFixture()
    const flush = ctx.sessions.flush.bind(ctx.sessions)
    let faults = 0
    const fault = vi.spyOn(ctx.sessions, 'flush').mockImplementation(async (session) => {
      if (session === lead.session && faults === 0 && session.snapshotEvents().some(event => event.type === 'team/draft')) {
        faults++
        throw new Error('private storage failure')
      }
      return flush(session)
    })
    try {
      await expect(submit(ctx, worker, owned, 0)).rejects.toMatchObject({
        code: 'TEAM_DRAFT_PERSISTENCE_UNCONFIRMED',
        message: 'draft fact for task "task-1" is visible, but persistence was not confirmed; read the draft before retrying',
      })
    } finally {
      fault.mockRestore()
    }
    expect(faults).toBe(1)
    // The fact is visible; reads stay unconfirmed and no retry happened.
    expect(ctx.agentTeams.getDraft(worker, owned.id).draft).toMatchObject({ revision: 1 })
    expect(ctx.agentTeams.getDraft(worker, owned.id).confirmed).toBe(false)
    expect(lead.session.snapshotEvents().filter(event => event.type === 'team/draft')).toHaveLength(1)
    await finish()
  })

  it('rejects assign before any draft, on stale revisions, and with a replaced assignment', async () => {
    const { ctx, lead, worker, checker, owned, finish } = await draftFixture()
    await expect(ctx.agentTeams.assignDraftReviewerForTool(lead, {
      taskId: owned.id, expectedTaskRevision: owned.revision, expectedDraftRevision: 0, expectedAssignmentRevision: 0,
      reviewer: checker.id,
    }, SIGNAL, receipt)).rejects.toMatchObject({ code: 'TEAM_DRAFT_NOT_FOUND' })
    await expect(ctx.agentTeams.assignDraftReviewerForTool(lead, {
      taskId: owned.id, expectedTaskRevision: owned.revision + 5, expectedDraftRevision: 0, expectedAssignmentRevision: 0,
      reviewer: checker.id,
    }, SIGNAL, receipt)).rejects.toMatchObject({ code: 'TEAM_TASK_STALE_REVISION' })
    await submit(ctx, worker, owned, 0)
    await expect(ctx.agentTeams.assignDraftReviewerForTool(lead, {
      taskId: owned.id, expectedTaskRevision: owned.revision, expectedDraftRevision: 9, expectedAssignmentRevision: 0,
      reviewer: checker.id,
    }, SIGNAL, receipt)).rejects.toMatchObject({ code: 'TEAM_DRAFT_STALE_REVISION' })
    await ctx.agentTeams.assignDraftReviewerForTool(lead, {
      taskId: owned.id, expectedTaskRevision: owned.revision, expectedDraftRevision: 1, expectedAssignmentRevision: 0,
      reviewer: checker.id,
    }, SIGNAL, receipt)
    await expect(ctx.agentTeams.assignDraftReviewerForTool(lead, {
      taskId: owned.id, expectedTaskRevision: owned.revision, expectedDraftRevision: 1, expectedAssignmentRevision: 0,
      reviewer: checker.id,
    }, SIGNAL, receipt)).rejects.toMatchObject({ code: 'TEAM_DRAFT_STALE_REVISION' })
    await finish()
  })

  it('assigns an unnamed member as reviewer without a reviewer name', async () => {
    const { ctx, lead, worker, owned, finish } = await draftFixture()
    const legacy = await resident(ctx, lead, 'legacy-reviewer')
    lead.session.append('subagent/catalog', {
      version: 0, childId: legacy.id, childCreatedAt: legacy.session.header.createdAt,
      mode: 'continuable', label: 'Historical reviewer',
    })
    await submit(ctx, worker, owned, 0)
    const assigned = await ctx.agentTeams.assignDraftReviewerForTool(lead, {
      taskId: owned.id, expectedTaskRevision: owned.revision, expectedDraftRevision: 1, expectedAssignmentRevision: 0,
      reviewer: legacy.id,
    }, SIGNAL, receipt)
    expect(assigned.assignment).toMatchObject({ reviewerId: legacy.id })
    expect(assigned.assignment).not.toHaveProperty('reviewerName')
    await finish()
  })

  it('rejects reviews from the wrong reviewer, on stale revisions, and against replaced assignments', async () => {
    const { ctx, lead, worker, checker, owned, finish } = await draftFixture()
    await submit(ctx, worker, owned, 0)
    const review = (taskRevision: number, draftRevision: number, assignmentRevision: number, actor: Agent = checker) =>
      ctx.agentTeams.reviewDraftForTool(actor, {
        taskId: owned.id, expectedTaskRevision: taskRevision, expectedDraftRevision: draftRevision,
        expectedAssignmentRevision: assignmentRevision, verdict: 'independent conclusion',
      }, SIGNAL, receipt)
    await expect(review(owned.revision, 1, 1)).rejects.toMatchObject({ code: 'TEAM_DRAFT_UNAUTHORIZED' })
    await ctx.agentTeams.assignDraftReviewerForTool(lead, {
      taskId: owned.id, expectedTaskRevision: owned.revision, expectedDraftRevision: 1, expectedAssignmentRevision: 0,
      reviewer: checker.id,
    }, SIGNAL, receipt)
    await expect(review(owned.revision + 7, 1, 1)).rejects.toMatchObject({ code: 'TEAM_TASK_STALE_REVISION' })
    await submit(ctx, worker, owned, 1, 'revised result')
    await expect(review(owned.revision, 1, 1)).rejects.toMatchObject({ code: 'TEAM_DRAFT_STALE_REVISION' })
    await ctx.agentTeams.assignDraftReviewerForTool(lead, {
      taskId: owned.id, expectedTaskRevision: owned.revision, expectedDraftRevision: 2, expectedAssignmentRevision: 1,
      reviewer: checker.id,
    }, SIGNAL, receipt)
    await expect(review(owned.revision, 1, 2)).rejects.toMatchObject({ code: 'TEAM_DRAFT_STALE_REVISION' })
    await expect(review(owned.revision, 2, 9)).rejects.toMatchObject({ code: 'TEAM_DRAFT_STALE_REVISION' })
    await finish()
  })

  it('rejects decisions without drafts, on stale revisions, and against replaced combinations', async () => {
    const { ctx, lead, worker, checker, owned, finish } = await draftFixture()
    const decide = (taskRevision: number, draftRevision: number, assignmentRevision: number, decision: 'accept' | 'rework' = 'accept') =>
      ctx.agentTeams.acceptDraftForTool(lead, {
        taskId: owned.id, expectedTaskRevision: taskRevision, expectedDraftRevision: draftRevision,
        expectedAssignmentRevision: assignmentRevision, decision, summary: 'settled outcome',
      }, SIGNAL, receipt)
    await expect(decide(owned.revision, 0, 0)).rejects.toMatchObject({ code: 'TEAM_DRAFT_NOT_FOUND' })
    await expect(decide(owned.revision + 3, 0, 0)).rejects.toMatchObject({ code: 'TEAM_TASK_STALE_REVISION' })
    await submit(ctx, worker, owned, 0)
    await expect(decide(owned.revision, 1, 0)).rejects.toMatchObject({
      code: 'TEAM_DRAFT_STALE_REVISION',
      message: expect.stringContaining('binds task revision none and draft revision none') as string,
    })
    await ctx.agentTeams.assignDraftReviewerForTool(lead, {
      taskId: owned.id, expectedTaskRevision: owned.revision, expectedDraftRevision: 1, expectedAssignmentRevision: 0,
      reviewer: checker.id,
    }, SIGNAL, receipt)
    await expect(decide(owned.revision, 1, 9)).rejects.toMatchObject({ code: 'TEAM_DRAFT_STALE_REVISION' })
    await submit(ctx, worker, owned, 1, 'revised result')
    await expect(decide(owned.revision, 2, 2)).rejects.toMatchObject({ code: 'TEAM_DRAFT_STALE_REVISION' })
    await expect(decide(owned.revision, 0, 2)).rejects.toMatchObject({ code: 'TEAM_DRAFT_STALE_REVISION' })
    await finish()
  })

  it('rejects a decision whose review does not bind the current combination', async () => {
    const { ctx, lead, worker, checker, owned, finish } = await draftFixture()
    await submit(ctx, worker, owned, 0)
    await ctx.agentTeams.assignDraftReviewerForTool(lead, {
      taskId: owned.id, expectedTaskRevision: owned.revision, expectedDraftRevision: 1, expectedAssignmentRevision: 0,
      reviewer: checker.id,
    }, SIGNAL, receipt)
    await ctx.agentTeams.reviewDraftForTool(checker, {
      taskId: owned.id, expectedTaskRevision: owned.revision, expectedDraftRevision: 1, expectedAssignmentRevision: 1,
      verdict: 'review of the first version',
    }, SIGNAL, receipt)
    await submit(ctx, worker, owned, 1, 'revised result')
    await ctx.agentTeams.assignDraftReviewerForTool(lead, {
      taskId: owned.id, expectedTaskRevision: owned.revision, expectedDraftRevision: 2, expectedAssignmentRevision: 1,
      reviewer: checker.id,
    }, SIGNAL, receipt)
    await expect(ctx.agentTeams.acceptDraftForTool(lead, {
      taskId: owned.id, expectedTaskRevision: owned.revision, expectedDraftRevision: 2, expectedAssignmentRevision: 2,
      decision: 'accept', summary: 'settled outcome',
    }, SIGNAL, receipt)).rejects.toMatchObject({
      code: 'TEAM_DRAFT_STALE_REVISION',
      message: expect.stringContaining('does not bind task revision') as string,
    })
    await finish()
  })

  it('marks acceptance facts stale in the draft view after a later draft version', async () => {
    const { ctx, lead, worker, checker, owned, finish } = await draftFixture()
    await submit(ctx, worker, owned, 0)
    await ctx.agentTeams.assignDraftReviewerForTool(lead, {
      taskId: owned.id, expectedTaskRevision: owned.revision, expectedDraftRevision: 1, expectedAssignmentRevision: 0,
      reviewer: checker.id,
    }, SIGNAL, receipt)
    await ctx.agentTeams.reviewDraftForTool(checker, {
      taskId: owned.id, expectedTaskRevision: owned.revision, expectedDraftRevision: 1, expectedAssignmentRevision: 1,
      verdict: 'independent conclusion',
    }, SIGNAL, receipt)
    await ctx.agentTeams.acceptDraftForTool(lead, {
      taskId: owned.id, expectedTaskRevision: owned.revision, expectedDraftRevision: 1, expectedAssignmentRevision: 1,
      decision: 'accept', summary: 'settled outcome',
    }, SIGNAL, receipt)
    await submit(ctx, worker, owned, 1, 'revised result')
    const view = ctx.agentTeams.getDraft(worker, owned.id)
    expect(view.draft).toMatchObject({ revision: 2 })
    expect(view.acceptance).toMatchObject({ stale: true })
    expect(view.review).toMatchObject({ stale: true })
    await finish()
  })

  it('reports a deleted task to draft reads and submits an unexpected revision against no draft', async () => {
    const { ctx, lead, worker, owned, finish } = await draftFixture()
    await expect(submit(ctx, worker, { ...owned, id: TeamTaskId('task-missing') }, 3))
      .rejects.toMatchObject({ code: 'TEAM_TASK_NOT_FOUND' })
    await submit(ctx, worker, owned, 0)
    await ctx.agentTeams.updateTask(lead, {
      taskId: owned.id, expectedRevision: owned.revision, action: 'delete',
    })
    await expect(submit(ctx, worker, { ...owned, revision: owned.revision + 1 }, 1))
      .rejects.toMatchObject({ code: 'TEAM_TASK_DELETED' })
    expect(() => ctx.agentTeams.getDraft(worker, owned.id)).toThrow(/is deleted/)
    await finish()
  })

  it('reports an unexpected draft revision against a task that has no draft yet', async () => {
    const { ctx, worker, owned, finish } = await draftFixture()
    await expect(submit(ctx, worker, owned, 3)).rejects.toMatchObject({ code: 'TEAM_DRAFT_STALE_REVISION' })
    await finish()
  })

  it('rejects an assign with a wrong first-assignment revision and reviews from the Lead', async () => {
    const { ctx, lead, worker, checker, owned, finish } = await draftFixture()
    await submit(ctx, worker, owned, 0)
    await expect(ctx.agentTeams.assignDraftReviewerForTool(lead, {
      taskId: owned.id, expectedTaskRevision: owned.revision, expectedDraftRevision: 1, expectedAssignmentRevision: 5,
      reviewer: checker.id,
    }, SIGNAL, receipt)).rejects.toMatchObject({ code: 'TEAM_DRAFT_STALE_REVISION' })
    await ctx.agentTeams.assignDraftReviewerForTool(lead, {
      taskId: owned.id, expectedTaskRevision: owned.revision, expectedDraftRevision: 1, expectedAssignmentRevision: 0,
      reviewer: checker.id,
    }, SIGNAL, receipt)
    await expect(ctx.agentTeams.reviewDraftForTool(lead, {
      taskId: owned.id, expectedTaskRevision: owned.revision, expectedDraftRevision: 1, expectedAssignmentRevision: 1,
      verdict: 'the Lead cannot review',
    }, SIGNAL, receipt)).rejects.toMatchObject({ code: 'TEAM_DRAFT_UNAUTHORIZED' })
    await finish()
  })

  it('reviews by an unnamed member without a reviewer name and accepts only after a fresh review', async () => {
    const { ctx, lead, worker, owned, finish } = await draftFixture()
    const legacy = await resident(ctx, lead, 'legacy-checker')
    lead.session.append('subagent/catalog', {
      version: 0, childId: legacy.id, childCreatedAt: legacy.session.header.createdAt,
      mode: 'continuable', label: 'Historical checker',
    })
    await submit(ctx, worker, owned, 0)
    await ctx.agentTeams.assignDraftReviewerForTool(lead, {
      taskId: owned.id, expectedTaskRevision: owned.revision, expectedDraftRevision: 1, expectedAssignmentRevision: 0,
      reviewer: legacy.id,
    }, SIGNAL, receipt)
    const reviewed = await ctx.agentTeams.reviewDraftForTool(ctx.agents.get(legacy.id) as Agent, {
      taskId: owned.id, expectedTaskRevision: owned.revision, expectedDraftRevision: 1, expectedAssignmentRevision: 1,
      verdict: 'historical checker conclusion',
    }, SIGNAL, receipt)
    expect(reviewed.review).not.toHaveProperty('reviewerName')
    await finish()
  })

  it('rejects a decision before any review exists and marks acceptance stale later', async () => {
    const { ctx, lead, worker, checker, owned, finish } = await draftFixture()
    await submit(ctx, worker, owned, 0)
    await ctx.agentTeams.assignDraftReviewerForTool(lead, {
      taskId: owned.id, expectedTaskRevision: owned.revision, expectedDraftRevision: 1, expectedAssignmentRevision: 0,
      reviewer: checker.id,
    }, SIGNAL, receipt)
    await expect(ctx.agentTeams.acceptDraftForTool(lead, {
      taskId: owned.id, expectedTaskRevision: owned.revision, expectedDraftRevision: 1, expectedAssignmentRevision: 1,
      decision: 'accept', summary: 'no review yet',
    }, SIGNAL, receipt)).rejects.toMatchObject({
      code: 'TEAM_DRAFT_STALE_REVISION',
      message: expect.stringContaining('no review') as string,
    })
    await finish()
  })

  it('reports an unconfirmed draft when no flush listener participates', async () => {
    const { ctx, lead, worker, owned, finish } = await draftFixture()
    vi.spyOn(ctx.sessions, 'flush').mockResolvedValue(false)
    await expect(submit(ctx, worker, owned, 0)).rejects.toMatchObject({ code: 'TEAM_DRAFT_PERSISTENCE_UNCONFIRMED' })
    expect(ctx.agentTeams.getDraft(worker, owned.id).confirmed).toBe(false)
    expect(lead.session.snapshotEvents().filter(event => event.type === 'team/draft')).toHaveLength(1)
    await finish()
  })

  it('reports a draft that no persistence service confirmed', async () => {
    const { ctx, worker, owned, finish } = await draftFixture()
    const real = ctx.get.bind(ctx) as (key: string | symbol) => unknown
    const getStub = ((key: string | symbol) => key === 'sessionPersistence' ? undefined : real(key)) as typeof ctx.get
    vi.spyOn(ctx, 'get').mockImplementation(getStub)
    await expect(submit(ctx, worker, owned, 0)).rejects.toMatchObject({ code: 'TEAM_DRAFT_PERSISTENCE_UNCONFIRMED' })
    vi.restoreAllMocks()
    expect(ctx.agentTeams.getDraft(worker, owned.id).confirmed).toBe(false)
    await finish()
  })

  it('reports an unconfirmed draft when the writer checkpoint stays unconfirmed', async () => {
    const { ctx, worker, owned, finish } = await draftFixture()
    const persistence = ctx.get('sessionPersistence') as {
      checkpointWriter: (session: unknown) => Promise<{ kind: string; throughExclusive: number }>
    }
    vi.spyOn(persistence, 'checkpointWriter').mockResolvedValue({ kind: 'unconfirmed', throughExclusive: 0 })
    await expect(submit(ctx, worker, owned, 0)).rejects.toMatchObject({ code: 'TEAM_DRAFT_PERSISTENCE_UNCONFIRMED' })
    expect(ctx.agentTeams.getDraft(worker, owned.id).confirmed).toBe(false)
    await finish()
  })

  it('rejects draft reads and mutations while the board is disabled', async () => {
    const { ctx, lead, worker, owned, finish } = await draftFixture()
    await submit(ctx, worker, owned, 0)
    await ctx.agentTeams.setEnabled(lead, false)
    await expect(submit(ctx, worker, owned, 1)).rejects.toMatchObject({ code: 'TEAM_DISABLED' })
    expect(() => ctx.agentTeams.getDraft(worker, owned.id)).toThrow(/enable Agent Teams/)
    await ctx.agentTeams.setEnabled(lead, true)
    expect(ctx.agentTeams.getDraft(worker, owned.id)).toMatchObject({ confirmed: false, draft: { revision: 1 } })
    await finish()
  })

  it('isolates draft facts from another tree root', async () => {
    const { ctx, worker, owned, finish } = await draftFixture()
    await submit(ctx, worker, owned, 0)
    const stranger = await ctx.agentLoop.create(SessionId('draft-foreign-root'), { provider: 'mock', model: 'mock' })
    await ctx.agentTeams.setEnabled(stranger, true)
    await expect(ctx.agentTeams.submitDraftForTool(stranger, {
      taskId: owned.id, expectedTaskRevision: owned.revision, expectedDraftRevision: 1, snapshot: 'foreign submit',
    }, SIGNAL, receipt)).rejects.toMatchObject({ code: 'TEAM_TASK_NOT_FOUND' })
    expect(() => ctx.agentTeams.getDraft(stranger, owned.id)).toThrow(/team task "task-1" not found/)
    await finish()
  })
})

describe('Draft acceptance', () => {
  const receipt = { begin() {}, recordUnconfirmed: () => false }

  /** Real spawned author and reviewer plus the confirmed chain through the review. */
  async function acceptanceFixture() {
    const { ctx, lead, adapter } = await setup(['hang', 'hang'])
    const workerActivation = await spawn(ctx, lead, 'worker')
    const worker = await waitRunning(ctx, workerActivation.childId)
    const checkerActivation = await spawn(ctx, lead, 'checker')
    const checker = await waitRunning(ctx, checkerActivation.childId)
    const task = await ctx.agentTeams.createTask(lead, { subject: 'decided result', description: 'owned result' })
    const owned = await ctx.agentTeams.updateTask(worker, {
      taskId: task.id, expectedRevision: task.revision, action: 'claim',
    })
    await ctx.agentTeams.submitDraftForTool(worker, {
      taskId: owned.id, expectedTaskRevision: owned.revision, expectedDraftRevision: 0, snapshot: 'exact inputs and result',
    }, SIGNAL, receipt)
    await ctx.agentTeams.assignDraftReviewerForTool(lead, {
      taskId: owned.id, expectedTaskRevision: owned.revision, expectedDraftRevision: 1, expectedAssignmentRevision: 0,
      reviewer: checker.id,
    }, SIGNAL, receipt)
    const reviewed = await ctx.agentTeams.reviewDraftForTool(checker, {
      taskId: owned.id, expectedTaskRevision: owned.revision, expectedDraftRevision: 1, expectedAssignmentRevision: 1,
      verdict: 'independent conclusion',
    }, SIGNAL, receipt)
    expect(reviewed.confirmed).toBe(true)
    return {
      ctx, lead, adapter, worker, checker, task, owned,
      /** Dispose both hanging activations inside the test body, like the draft tests. */
      finish: async () => {
        await workerActivation.dispose()
        await checkerActivation.dispose()
      },
    }
  }

  async function decide(ctx: Context, lead: Agent, owned: { id: TeamTaskId; revision: number }, decision: 'accept' | 'rework', assignmentRevision = 1) {
    return ctx.agentTeams.acceptDraftForTool(lead, {
      taskId: owned.id, expectedTaskRevision: owned.revision, expectedDraftRevision: 1,
      expectedAssignmentRevision: assignmentRevision, decision, summary: `${decision} for this version`,
    }, SIGNAL, receipt)
  }

  it('confirms a clean accept, keeps the task open, and marks superseded decisions', async () => {
    const { ctx, lead, worker, owned, finish } = await acceptanceFixture()
    const decided = await decide(ctx, lead, owned, 'accept')
    expect(decided.confirmed).toBe(true)
    expect(decided.acceptance).toMatchObject({
      taskId: owned.id, taskRevision: owned.revision, draftRevision: 1, assignmentRevision: 1,
      decision: 'accept', acceptedBy: lead.id, summary: 'accept for this version',
    })
    const view = ctx.agentTeams.getDraft(worker, owned.id)
    expect(view).toMatchObject({
      taskId: owned.id, taskRevision: owned.revision, confirmed: false,
      acceptance: { decision: 'accept', acceptedBy: lead.id, stale: false },
    })
    // The decision changes no task field and performs no external action.
    expect(ctx.agentTeams.getTask(worker, owned.id)).toMatchObject({ status: 'in_progress', revision: owned.revision })
    expect(lead.session.snapshotEvents().filter(event => event.type === 'team/draft').map(event => event.data.fact.kind))
      .toEqual(['submit', 'assign', 'review', 'accept'])
    expect(lead.inbox.nextStep).toHaveLength(0)
    expect(worker.inbox.nextStep).toHaveLength(0)

    // Any task revision change supersedes the decision for the new version.
    await ctx.agentTeams.updateTask(lead, { taskId: owned.id, expectedRevision: owned.revision, action: 'edit', subject: 'renamed result' })
    expect(ctx.agentTeams.getDraft(worker, owned.id).acceptance).toMatchObject({ stale: true })
    // A new draft version after the decision stays a normal invariant: the decision remains history.
    await ctx.agentTeams.submitDraftForTool(worker, {
      taskId: owned.id, expectedTaskRevision: owned.revision + 1, expectedDraftRevision: 1, snapshot: 'revised result',
    }, SIGNAL, receipt)
    const after = ctx.agentTeams.getDraft(worker, owned.id)
    expect(after.acceptance).toMatchObject({ decision: 'accept', stale: true })
    expect(after.draft).toMatchObject({ revision: 2 })
    // The new combination needs a fresh assignment and review before another decision.
    await expect(decide(ctx, lead, { ...owned, revision: owned.revision + 1 }, 'accept'))
      .rejects.toMatchObject({ code: 'TEAM_DRAFT_STALE_REVISION' })
    expect(lead.session.snapshotEvents().filter(event => event.type === 'team/draft').map(event => event.data.fact.kind))
      .toEqual(['submit', 'assign', 'review', 'accept', 'submit'])
    await finish()
  })

  it('refuses the Lead accepting their own draft without appending a decision', async () => {
    const { ctx, lead } = await setup(['hang'])
    const checkerActivation = await spawn(ctx, lead, 'checker')
    const checker = await waitRunning(ctx, checkerActivation.childId)
    const task = await ctx.agentTeams.createTask(lead, { subject: 'own result', description: 'lead-owned work' })
    const owned = await ctx.agentTeams.updateTask(lead, {
      taskId: task.id, expectedRevision: task.revision, action: 'claim',
    })
    await ctx.agentTeams.submitDraftForTool(lead, {
      taskId: owned.id, expectedTaskRevision: owned.revision, expectedDraftRevision: 0, snapshot: 'lead inputs and result',
    }, SIGNAL, receipt)
    await expect(ctx.agentTeams.assignDraftReviewerForTool(lead, {
      taskId: owned.id, expectedTaskRevision: owned.revision, expectedDraftRevision: 1, expectedAssignmentRevision: 0,
      reviewer: checker.id,
    }, SIGNAL, receipt)).rejects.toMatchObject({ code: 'TEAM_DRAFT_SELF_ACCEPT' })

    // A session recorded before the assignment restriction can already have a reviewer.
    lead.session.append('team/draft', {
      version: 1, teamId: TeamId(lead.id),
      fact: { kind: 'assign', assignment: {
        revision: 1, taskId: owned.id, taskRevision: owned.revision, draftRevision: 1, reviewerId: checker.id,
      } },
    })
    await ctx.agentTeams.reviewDraftForTool(checker, {
      taskId: owned.id, expectedTaskRevision: owned.revision, expectedDraftRevision: 1, expectedAssignmentRevision: 1,
      verdict: 'independent conclusion',
    }, SIGNAL, receipt)
    await expect(ctx.agentTeams.acceptDraftForTool(lead, {
      taskId: owned.id, expectedTaskRevision: owned.revision, expectedDraftRevision: 1,
      expectedAssignmentRevision: 1, decision: 'accept', summary: 'lead accepts own work',
    }, SIGNAL, receipt)).rejects.toMatchObject({ code: 'TEAM_DRAFT_SELF_ACCEPT' })
    expect(lead.session.snapshotEvents().filter(event => event.type === 'team/draft').map(event => event.data.fact.kind))
      .toEqual(['submit', 'assign', 'review'])
    await checkerActivation.dispose()
    await waitNoAgent(ctx, checkerActivation.childId)
  })

  it('records rework with blocking findings and refuses accept while findings remain', async () => {
    const { ctx, lead, checker, worker, owned, finish } = await acceptanceFixture()
    // The reviewer records unresolved blocking findings with the review.
    const blockingReview = await ctx.agentTeams.reviewDraftForTool(checker, {
      taskId: owned.id, expectedTaskRevision: owned.revision, expectedDraftRevision: 1, expectedAssignmentRevision: 1,
      verdict: 'second conclusion', blocking: ['empty evidence section'],
    }, SIGNAL, receipt)
    expect(blockingReview.review).toMatchObject({ blocking: ['empty evidence section'] })
    expect(ctx.agentTeams.getDraft(worker, owned.id).review).toMatchObject({ blocking: ['empty evidence section'] })
    await expect(decide(ctx, lead, owned, 'accept'))
      .rejects.toMatchObject({ code: 'TEAM_DRAFT_BLOCKING_FINDINGS' })
    await expect(ctx.agentTeams.updateTask(lead, {
      taskId: owned.id, expectedRevision: owned.revision, action: 'complete',
    })).rejects.toMatchObject({ code: 'TEAM_DRAFT_BLOCKING_FINDINGS' })
    // Rework stays available with any findings.
    const decided = await decide(ctx, lead, owned, 'rework')
    expect(decided.confirmed).toBe(true)
    expect(decided.acceptance).toMatchObject({ decision: 'rework', assignmentRevision: 1 })
    expect(ctx.agentTeams.getDraft(worker, owned.id).acceptance).toMatchObject({ decision: 'rework', stale: false })
    expect(lead.session.snapshotEvents().filter(event => event.type === 'team/draft').map(event => event.data.fact.kind))
      .toEqual(['submit', 'assign', 'review', 'review', 'accept'])
    const resubmit = (snapshot: string) => ctx.agentTeams.submitDraftForTool(worker, {
      taskId: owned.id, expectedTaskRevision: owned.revision, expectedDraftRevision: 1, snapshot,
    }, SIGNAL, receipt)
    await expect(resubmit(' exact inputs and result ')).rejects.toMatchObject({
      code: 'TEAM_DRAFT_NO_PROGRESS', message: expect.stringContaining('empty evidence section') as string,
    })
    expect(ctx.agentTeams.getDraft(lead, owned.id).draft?.revision).toBe(1)
    await expect(resubmit('new evidence from the fixture')).resolves.toMatchObject({ draft: { revision: 2 } })
    await finish()
  })

  it('rejects decisions from the author, the assigned reviewer, and other non-Lead actors', async () => {
    const { ctx, worker, checker, owned, finish } = await acceptanceFixture()
    // The draft author and current task owner never decides their own result.
    await expect(ctx.agentTeams.acceptDraftForTool(worker, {
      taskId: owned.id, expectedTaskRevision: owned.revision, expectedDraftRevision: 1,
      expectedAssignmentRevision: 1, decision: 'accept', summary: 'author takeover',
    }, SIGNAL, receipt)).rejects.toMatchObject({ code: 'TEAM_LEAD_REQUIRED' })
    await expect(ctx.agentTeams.acceptDraftForTool(checker, {
      taskId: owned.id, expectedTaskRevision: owned.revision, expectedDraftRevision: 1,
      expectedAssignmentRevision: 1, decision: 'rework', summary: 'reviewer takeover',
    }, SIGNAL, receipt)).rejects.toMatchObject({ code: 'TEAM_LEAD_REQUIRED' })
    expect(ctx.agentTeams.getDraft(worker, owned.id).acceptance).toBeUndefined()
    await finish()
  })

  it('rejects decisions whose combination lacks the current assignment or review', async () => {
    const { ctx, lead, worker, checker, owned, finish } = await acceptanceFixture()
    // A stale expected assignment revision refuses before reading the review.
    await expect(decide(ctx, lead, owned, 'accept', 2))
      .rejects.toMatchObject({ code: 'TEAM_DRAFT_STALE_REVISION' })
    // A decision without any review of the current combination is a bind refusal.
    await ctx.agentTeams.submitDraftForTool(worker, {
      taskId: owned.id, expectedTaskRevision: owned.revision, expectedDraftRevision: 1, snapshot: 'second version',
    }, SIGNAL, receipt)
    await ctx.agentTeams.assignDraftReviewerForTool(lead, {
      taskId: owned.id, expectedTaskRevision: owned.revision, expectedDraftRevision: 2, expectedAssignmentRevision: 1,
      reviewer: checker.id,
    }, SIGNAL, receipt)
    await expect(ctx.agentTeams.acceptDraftForTool(lead, {
      taskId: owned.id, expectedTaskRevision: owned.revision, expectedDraftRevision: 2,
      expectedAssignmentRevision: 2, decision: 'accept', summary: 'decision without review',
    }, SIGNAL, receipt)).rejects.toMatchObject({ code: 'TEAM_DRAFT_STALE_REVISION' })
    expect(lead.session.snapshotEvents().filter(event => event.type === 'team/draft').map(event => event.data.fact.kind))
      .toEqual(['submit', 'assign', 'review', 'submit', 'assign'])
    await finish()
  })

  it('reports an unconfirmed decision after append without repeating the write', async () => {
    const { ctx, worker, owned, lead, finish } = await acceptanceFixture()
    const flush = ctx.sessions.flush.bind(ctx.sessions)
    let faults = 0
    const fault = vi.spyOn(ctx.sessions, 'flush').mockImplementation(async (session) => {
      if (session === lead.session && faults === 0 && session.snapshotEvents().some(event => event.type === 'team/draft' && event.data.fact.kind === 'accept')) {
        faults++
        throw new Error('private storage failure')
      }
      return flush(session)
    })
    try {
      await expect(decide(ctx, lead, owned, 'accept')).rejects.toMatchObject({
        code: 'TEAM_DRAFT_PERSISTENCE_UNCONFIRMED',
        message: 'draft fact for task "task-1" is visible, but persistence was not confirmed; read the draft before retrying',
      })
    } finally {
      fault.mockRestore()
    }
    expect(faults).toBe(1)
    // The decision is visible; reads stay unconfirmed and no retry happened.
    expect(ctx.agentTeams.getDraft(worker, owned.id).acceptance).toMatchObject({ decision: 'accept', stale: false })
    expect(ctx.agentTeams.getDraft(worker, owned.id).confirmed).toBe(false)
    expect(lead.session.snapshotEvents().filter(event => event.type === 'team/draft' && event.data.fact.kind === 'accept')).toHaveLength(1)
    await finish()
  })

  it('isolates decisions from another tree root', async () => {
    const { ctx, owned, finish } = await acceptanceFixture()
    const stranger = await ctx.agentLoop.create(SessionId('accept-foreign-root'), { provider: 'mock', model: 'mock' })
    await ctx.agentTeams.setEnabled(stranger, true)
    await expect(ctx.agentTeams.acceptDraftForTool(stranger, {
      taskId: owned.id, expectedTaskRevision: owned.revision, expectedDraftRevision: 1,
      expectedAssignmentRevision: 1, decision: 'accept', summary: 'foreign decision',
    }, SIGNAL, receipt)).rejects.toMatchObject({ code: 'TEAM_TASK_NOT_FOUND' })
    expect(() => ctx.agentTeams.getDraft(stranger, owned.id)).toThrow(/team task "task-1" not found/)
    await finish()
  })
})

describe('User relay', () => {
  it('relays to a continuable member, records the fact, and dedups repeats by the operation id', async () => {
    const { ctx, lead } = await setup(['hang'])
    const started = await spawn(ctx, lead, 'worker')
    const child = await waitRunning(ctx, started.childId)
    const first = await ctx.agentTeams.sendUserMessage(lead, { childId: started.childId, text: 'check the queue', delivery: 'queue' })
    expect(first.delivery.kind).toBe('accepted')
    expect(first.delivery.kind === 'accepted' ? first.delivery.messageId : undefined).toBeDefined()
    expect(durable(lead).intents).toEqual([
      expect.objectContaining({ operationId: first.operationId, childId: started.childId, text: 'check the queue' }),
    ])
    expect(lead.session.ownEvents().filter(event => event.type === 'team/user-intent')).toHaveLength(1)
    const pending = child.inbox.nextTurn
    expect(pending).toHaveLength(1)
    const relayedSource = pending[0] !== undefined && pending[0].source.kind === 'user' && 'operationId' in pending[0].source
      ? pending[0].source
      : undefined
    expect(relayedSource?.operationId).toBe(first.operationId)

    // The repeat resolves to the message the operation already produced.
    const repeat = await ctx.agentTeams.sendUserMessage(lead, {
      childId: started.childId, text: 'check the queue', delivery: 'queue', operationId: first.operationId,
    })
    expect(repeat).toEqual(first)
    expect(durable(lead).intents).toHaveLength(1)
    expect(lead.session.ownEvents().filter(event => event.type === 'team/user-intent')).toHaveLength(1)
    expect(child.inbox.nextTurn).toHaveLength(1)
    // A repeat must repeat the exact member and text.
    await expect(ctx.agentTeams.sendUserMessage(lead, {
      childId: started.childId, text: 'changed text', delivery: 'queue', operationId: first.operationId,
    })).rejects.toMatchObject({ code: 'TEAM_OPERATION_MISMATCH' })
    await started.dispose()
    await waitNoAgent(ctx, child.id)
  })

  it('refuses non-root callers, disabled mode, self targets, unknown members, and out-of-bounds text', async () => {
    const { ctx, lead } = await setup([])
    const started = await spawn(ctx, lead, 'worker')
    const child = await waitRunning(ctx, started.childId)
    await expect(ctx.agentTeams.sendUserMessage(child, { childId: started.childId, text: 'hi', delivery: 'queue' }))
      .rejects.toMatchObject({ code: 'TEAM_LEAD_REQUIRED' })
    await ctx.agentTeams.setEnabled(lead, false)
    await expect(ctx.agentTeams.sendUserMessage(lead, { childId: started.childId, text: 'hi', delivery: 'queue' }))
      .rejects.toMatchObject({ code: 'TEAM_DISABLED' })
    await ctx.agentTeams.setEnabled(lead, true)
    await expect(ctx.agentTeams.sendUserMessage(lead, { childId: lead.id, text: 'hi', delivery: 'queue' }))
      .rejects.toMatchObject({ code: 'TEAM_INVALID_ARGUMENT' })
    await expect(ctx.agentTeams.sendUserMessage(lead, { childId: SessionId('missing-child'), text: 'hi', delivery: 'queue' }))
      .rejects.toMatchObject({ code: 'TEAM_MEMBER_NOT_FOUND' })
    await expect(ctx.agentTeams.sendUserMessage(lead, { childId: started.childId, text: '   ', delivery: 'queue' }))
      .rejects.toMatchObject({ code: 'TEAM_INVALID_ARGUMENT' })
    await expect(ctx.agentTeams.sendUserMessage(lead, { childId: started.childId, text: 'x'.repeat(16_385), delivery: 'queue' }))
      .rejects.toMatchObject({ code: 'TEAM_INVALID_ARGUMENT' })
    expect(durable(lead).intents).toEqual([])
    expect(lead.session.ownEvents().filter(event => event.type === 'team/user-intent')).toEqual([])
    await started.dispose()
    await waitNoAgent(ctx, child.id)
  })

  it('keeps the intent pending on a refused delivery and re-drives it with the same operation id', async () => {
    const { ctx, lead } = await setup(['hang'])
    const started = await spawn(ctx, lead, 'worker')
    const child = await waitRunning(ctx, started.childId)
    const relay = vi.spyOn(ctx.subagents, 'relayPrompt')
    relay.mockRejectedValueOnce(new SubagentError('child is closing', 'ACTIVATION_CLOSING'))
    const refused = await ctx.agentTeams.sendUserMessage(lead, { childId: started.childId, text: 'ping', delivery: 'queue' })
    expect(refused.delivery).toEqual({ kind: 'refused', reason: 'unavailable' })
    expect(durable(lead).intents).toHaveLength(1)
    expect(child.inbox.nextTurn).toHaveLength(0)
    relay.mockRejectedValueOnce(new SubagentError('foreign tree', 'UNAUTHORIZED'))
    const unauthorized = await ctx.agentTeams.sendUserMessage(lead, {
      childId: started.childId, text: 'ping', delivery: 'queue', operationId: refused.operationId,
    })
    expect(unauthorized.delivery).toEqual({ kind: 'refused', reason: 'unauthorized' })
    // A non-delivery failure is not a refusal: it propagates.
    relay.mockRejectedValueOnce(new Error('internal relay failure'))
    await expect(ctx.agentTeams.sendUserMessage(lead, {
      childId: started.childId, text: 'ping', delivery: 'queue', operationId: refused.operationId,
    })).rejects.toThrow('internal relay failure')
    relay.mockRestore()
    const redriven = await ctx.agentTeams.sendUserMessage(lead, {
      childId: started.childId, text: 'ping', delivery: 'queue', operationId: refused.operationId,
    })
    expect(redriven.delivery.kind).toBe('accepted')
    expect(child.inbox.nextTurn).toHaveLength(1)
    expect(durable(lead).intents).toHaveLength(1)
    expect(lead.session.ownEvents().filter(event => event.type === 'team/user-intent')).toHaveLength(1)
    await started.dispose()
    await waitNoAgent(ctx, child.id)
  })

  it('answers an unconfirmed intent without delivery and re-drives the recorded operation id', async () => {
    const { ctx, lead } = await setup([])
    const started = await spawn(ctx, lead, 'worker')
    const child = await waitRunning(ctx, started.childId)
    const relay = vi.spyOn(ctx.subagents, 'relayPrompt')
    vi.spyOn(ctx.sessions, 'flush').mockRejectedValueOnce(new Error('storage unavailable'))
    const failure = await ctx.agentTeams.sendUserMessage(lead, { childId: started.childId, text: 'hold', delivery: 'queue' })
      .catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(TeamError)
    expect(relay).not.toHaveBeenCalled()
    // The fact is visible; the repeat reads its operation id before re-driving.
    const recorded = durable(lead).intents[0]!
    expect(recorded).toMatchObject({ childId: started.childId, text: 'hold' })
    expect((failure as TeamError).code).toBe('TEAM_USER_INTENT_PERSISTENCE_UNCONFIRMED')
    expect((failure as TeamError).message).toBe(`relay intent "${recorded.operationId}" is visible, but persistence was not confirmed; repeat the operation before re-driving delivery`)
    relay.mockRestore()
    const repeat = await ctx.agentTeams.sendUserMessage(lead, {
      childId: started.childId, text: 'hold', delivery: 'queue', operationId: recorded.operationId,
    })
    expect(repeat.operationId).toBe(recorded.operationId)
    expect(repeat.delivery.kind).toBe('accepted')
    expect(durable(lead).intents).toHaveLength(1)
    expect(lead.session.ownEvents().filter(event => event.type === 'team/user-intent')).toHaveLength(1)
    await started.dispose()
    await waitNoAgent(ctx, child.id)
  })

  it('reports an unconfirmed relay fact when no flush listener participates', async () => {
    const { ctx, lead } = await setup([])
    const started = await spawn(ctx, lead, 'worker')
    const child = await waitRunning(ctx, started.childId)
    vi.spyOn(ctx.sessions, 'flush').mockResolvedValue(false)
    await expect(ctx.agentTeams.sendUserMessage(lead, { childId: started.childId, text: 'hold', delivery: 'queue' }))
      .rejects.toMatchObject({ code: 'TEAM_USER_INTENT_PERSISTENCE_UNCONFIRMED' })
    expect(durable(lead).intents).toHaveLength(1)
    expect(lead.session.ownEvents().filter(event => event.type === 'team/user-intent')).toHaveLength(1)
    await started.dispose()
    await waitNoAgent(ctx, child.id)
  })

  it('reports a relay fact that no persistence service confirmed', async () => {
    const { ctx, lead } = await setup([])
    const started = await spawn(ctx, lead, 'worker')
    const child = await waitRunning(ctx, started.childId)
    const real = ctx.get.bind(ctx) as (key: string | symbol) => unknown
    const getStub = ((key: string | symbol) => key === 'sessionPersistence' ? undefined : real(key)) as typeof ctx.get
    vi.spyOn(ctx, 'get').mockImplementation(getStub)
    await expect(ctx.agentTeams.sendUserMessage(lead, { childId: started.childId, text: 'hold', delivery: 'queue' }))
      .rejects.toMatchObject({ code: 'TEAM_USER_INTENT_PERSISTENCE_UNCONFIRMED' })
    vi.restoreAllMocks()
    expect(durable(lead).intents).toHaveLength(1)
    await started.dispose()
    await waitNoAgent(ctx, child.id)
  })

  it('records an unnamed member relay without a captured child name', async () => {
    const { ctx, lead } = await setup(['hang'])
    const legacy = await resident(ctx, lead, 'legacy-worker')
    lead.session.append('subagent/catalog', {
      version: 0, childId: legacy.id, childCreatedAt: legacy.session.header.createdAt,
      mode: 'continuable', label: 'Historical worker',
    })
    const result = await ctx.agentTeams.sendUserMessage(lead, { childId: legacy.id, text: 'ping', delivery: 'queue' })
    expect(result.delivery.kind).toBe('accepted')
    const recorded = durable(lead).intents[0]!
    expect(recorded.childName).toBeUndefined()
    expect(recorded.childId).toBe(legacy.id)
    expect(lead.session.ownEvents().filter(event => event.type === 'team/user-intent')).toHaveLength(1)
  })

  it('reconstructs the relay for the coordinator exactly once and never repeats it', async () => {
    const { ctx, lead } = await setup([textResponse('worker ack'), textResponse('status answer'), textResponse('again answer')])
    const started = await spawn(ctx, lead, 'worker')
    const child = await waitRunning(ctx, started.childId)
    const relayed = await ctx.agentTeams.sendUserMessage(lead, { childId: started.childId, text: 'switch to plan B', delivery: 'queue' })
    const markersBefore = lead.session.ownEvents().filter(event => event.type === 'user/message').filter(event => event.data.source.kind === 'team-user-intent')
    expect(markersBefore).toEqual([])

    lead.followup(createUserMessage({ content: content('status?'), source: { kind: 'user' } }))
    await lead.whenIdle()
    const reconstructions = lead.session.ownEvents().filter(event => event.type === 'user/message').filter(event => event.data.source.kind === 'team-user-intent')
    expect(reconstructions).toHaveLength(1)
    expect(reconstructions[0]!.data.source).toMatchObject({
      kind: 'team-user-intent', form: 'notice', operationId: relayed.operationId, childId: started.childId,
    })
    expect(reconstructions[0]!.data.content).toEqual([
      expect.objectContaining({ type: 'text', text: expect.stringContaining('switch to plan B') as string }),
    ])
    expect(durable(lead).materializedIntents).toEqual([relayed.operationId])

    // The next turn offers no second reconstruction.
    lead.followup(createUserMessage({ content: content('again'), source: { kind: 'user' } }))
    await lead.whenIdle()
    expect(lead.session.ownEvents().filter(event => event.type === 'user/message').filter(event => event.data.source.kind === 'team-user-intent')).toHaveLength(1)
    expect(durable(lead).materializedIntents).toEqual([relayed.operationId])
    await started.dispose()
    await waitNoAgent(ctx, child.id)
  })

  it('starts a fork without inherited relay intents and keeps a re-rooted replay isolated from them', async () => {
    const { ctx, lead } = await setup([
      textResponse('worker ack'), textResponse('settlement answer'),
      textResponse('relayed answer'), textResponse('second settlement answer'),
    ])
    const started = await spawn(ctx, lead, 'worker')
    const child = await waitRunning(ctx, started.childId)
    await ctx.agentTeams.sendUserMessage(lead, { childId: started.childId, text: 'prepare handoff', delivery: 'queue' })
    const journal = lead.session.snapshotEvents()

    const fork = await ctx.agents.create({
      sessionId: SessionId('relay-fork'),
      seed: journal,
      meta: { parentSession: lead.id, isSeeded: true },
      inheritedEventCount: SessionLogOffset(lead.session.seq),
      agentOptions: { provider: 'mock', model: 'mock' },
    })
    expect(durable(fork.agent).intents).toEqual([])
    expect(durable(fork.agent).materializedIntents).toEqual([])

    const replay = await ctx.agents.create({
      sessionId: SessionId('relay-replay'),
      seed: journal,
      agentOptions: { provider: 'mock', model: 'mock' },
    })
    expect(durable(replay.agent).intents).toEqual([])
    expect(durable(replay.agent).materializedIntents).toEqual([])
    // The facts stay with the original Lead team; same-id restart recovery is covered in persistence.spec.
    expect(durable(lead).intents).toHaveLength(1)
    await Promise.all([fork.dispose(), replay.dispose()])
    await started.dispose()
    await waitNoAgent(ctx, child.id)
  })
})

describe('Team writer checkout', { timeout: 90_000 }, () => {
  class RecordingSandbox extends SandboxProvider {
    readonly policies: SandboxPolicy[] = []
    enforcement: ConfinedArgv['enforcement'] = 'full'
    workspaceOutsideTemp: boolean | undefined = true

    async confine(argv: readonly string[], policy: SandboxPolicy): Promise<ConfinedArgv> {
      this.policies.push(policy)
      return {
        argv: [...argv], enforcement: this.enforcement, denialSignatures: [], runnerFailureRules: [],
        workspaceOutsideTemp: this.workspaceOutsideTemp,
      }
    }
  }

  function git(cwd: string, ...args: string[]) {
    return execFileSync('git', [
      '-c', 'core.hooksPath=/dev/null', '-c', 'user.name=Ocean Test', '-c', 'user.email=ocean@example.invalid',
      '-c', 'commit.gpgsign=false', ...args,
    ], { cwd, encoding: 'utf8', env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' } }).trim()
  }

  async function writerFixture(mode: SandboxMode) {
    const { ctx, lead } = await setup(['hang', 'hang'])
    const repo = realpathSync(mkdtempSync(join(outsideTempWorkspaceParent(), 'ocean team repo-')))
    roots.push(repo)
    git(repo, 'init', '--quiet')
    writeFileSync(join(repo, 'note'), 'committed')
    git(repo, 'add', 'note')
    git(repo, 'commit', '--quiet', '-m', 'base')
    await ctx.workingDirectory.set(lead, repo)
    await ctx.plugin(SandboxPolicyService, { mode, workspaceRoot: repo })
    await ctx.plugin(LocalSubprocessRuntime)
    const task = await ctx.agentTeams.createTask(lead, { subject: 'edit', description: 'fix note', writeScopes: ['note'] })
    const start = () => ctx.agentTeams.startTask({
      provider: 'spawn', label: 'writer', parent: lead, signal: SIGNAL, delivery: 'parent',
      prompt: content('fix'), cwd: '/not/the/repository',
    }, task.id, task.revision, true)
    return { ctx, lead, repo, task, start }
  }

  async function writer(mode: SandboxMode = 'workspace-write') {
    const fixture = await writerFixture(mode)
    await fixture.ctx.plugin(RecordingSandbox)
    await fixture.ctx.plugin(WorkspaceGit, { timeoutMs: 30_000, outputMaxBytes: 8 * 1024 * 1024 })
    return { ...fixture, sandbox: fixture.ctx.sandbox as RecordingSandbox }
  }

  it.skipIf(process.platform !== 'darwin')('allows Seatbelt writes in the assigned checkout only', async () => {
    const { ctx, repo, start } = await writerFixture('danger-full-access')
    await ctx.plugin(LocalSandboxProvider)
    const started = await start()
    const child = await waitRunning(ctx, started.childId)
    const policy = ctx.sandboxPolicy.resolve({ session: child.session })
    if (policy.mode !== 'workspace-write') throw new Error('missing child sandbox')
    const touch = async (file: string) => {
      const command = await ctx.sandbox.confine(['/usr/bin/touch', file], { ...policy, mode: 'workspace-write' })
      return spawnSync(command.argv[0]!, command.argv.slice(1), { cwd: policy.workspaceRoot, timeout: 5000 }).status
    }
    const own = join(policy.workspaceRoot, 'own')
    const outside = join(repo, 'outside')
    expect(await touch(own)).toBe(0)
    expect(existsSync(own)).toBe(true)
    expect(await touch(outside)).toBe(1)
    expect(existsSync(outside)).toBe(false)
    await started.dispose()
  })

  it('keeps ignored files, hidden index edits and interrupted operations out of clean recovery', async () => {
    const { ctx, lead, start, task, repo } = await writer()
    await ctx.plugin(LocalFileSystem, { cwd: repo })
    writeFileSync(join(repo, '.git', 'info', 'exclude'), 'private.local\n')
    const activation = await start()
    try {
      const { path } = ctx.agentTeams.getTask(lead, task.id).worktree!
      const status = async () => (await ctx.agentTeams.getRecovery(lead)).tasks[0]!.checkout
      expect(await status()).toBe('clean')
      const ignored = join(path, 'private.local')
      writeFileSync(ignored, 'keep')
      expect(await status()).toBe('dirty')
      expect(readFileSync(ignored, 'utf8')).toBe('keep')
      rmSync(ignored)
      const marker = join(git(path, 'rev-parse', '--absolute-git-dir'), 'MERGE_HEAD')
      writeFileSync(marker, git(path, 'rev-parse', 'HEAD') + '\n')
      expect(await status()).toBe('unknown')
      rmSync(marker)
      git(path, 'update-index', '--assume-unchanged', 'note')
      writeFileSync(join(path, 'note'), 'hidden edit')
      expect(await status()).toBe('unknown')
    } finally {
      await activation.dispose()
    }
  })

  it('reports local edits without staging, detects moved refs and discards a concurrent board change', async () => {
    const { ctx, lead, start, task, repo } = await writer()
    await ctx.plugin(LocalFileSystem, { cwd: repo })
    const activation = await start()
    const checkout = ctx.agentTeams.getTask(lead, task.id).worktree!
    const file = join(checkout.path, 'not-tracked')
    writeFileSync(file, 'retained')
    expect((await ctx.agentTeams.getRecovery(lead)).tasks).toMatchObject([{ checkout: 'dirty' }])
    expect(git(checkout.path, 'diff', '--cached', '--name-only')).toBe('')
    expect(readFileSync(file, 'utf8')).toBe('retained')
    git(checkout.path, 'commit', '--allow-empty', '-qm', 'moved')
    expect((await ctx.agentTeams.getRecovery(lead)).tasks).toMatchObject([{ checkout: 'unknown', reason: 'checkout' }])
    vi.spyOn(teamGit, 'inspectTeamWorktree').mockImplementationOnce(async () => {
      await ctx.agentTeams.createTask(lead, { subject: 'Concurrent', description: 'Added during verification' })
      return 'clean'
    })
    await expect(ctx.agentTeams.getRecovery(lead)).rejects.toMatchObject({ code: 'TEAM_RECOVERY_CHANGED' })
    await activation.dispose()
  })

  it('records the verified branch and confines the child before first delivery even with a full-access Lead', async () => {
    const { ctx, lead, repo, task, start, sandbox } = await writer('danger-full-access')
    const baseSha = git(repo, 'rev-parse', 'HEAD')
    writeFileSync(join(repo, 'note'), 'uncommitted parent edits')
    const marker = join(repo, 'post-checkout-ran')
    writeFileSync(join(repo, '.git', 'hooks', 'post-checkout'), `#!/bin/sh\ntouch "${marker}"\n`, { mode: 0o755 })
    const started = await start()
    const child = await waitRunning(ctx, started.childId)
    const view = ctx.agentTeams.getTask(lead, task.id)
    const worktree = view.worktree!
    expect(worktree).toMatchObject({
      repository: repo.replaceAll('\\', '/'), baseSha, headSha: baseSha,
      ownerId: child.id, taskId: task.id, taskRevision: 2,
    })
    expect(worktree.branch).toMatch(/^codex\/team-[0-9a-f]{32}$/u)
    expect(worktree.path).not.toBe(repo)
    expect(git(worktree.path, 'symbolic-ref', '--short', 'HEAD')).toBe(worktree.branch)
    expect(readFileSync(join(worktree.path, 'note'), 'utf8')).toBe('committed')
    expect(readFileSync(join(repo, 'note'), 'utf8')).toBe('uncommitted parent edits')
    expect(existsSync(marker)).toBe(false)
    expect(child.session.header.cwd).toBe(worktree.path)
    expect(ctx.sandboxPolicy.resolve({ session: child.session })).toMatchObject({ mode: 'workspace-write', workspaceRoot: worktree.path })
    expect(sandbox.policies.length).toBeGreaterThan(1)
    for (const policy of sandbox.policies) expect(policy).toEqual({ mode: 'workspace-write', workspaceRoot: repo, sessionId: lead.id, checkTemporaryRoots: true })
    expect(durable(lead).worktrees).toEqual([worktree])
    await started.dispose()
  })

  it('requires the live writer and records the target before advancing its Git ref', async () => {
    const { ctx, lead, task, start } = await writer()
    const activation = await start()
    const author = await waitRunning(ctx, activation.childId)
    const checkout = ctx.agentTeams.getTask(lead, task.id).worktree!
    const request = { taskId: task.id, expectedRevision: 2, expectedSha: checkout.headSha, files: ['note'], message: 'fix: update note' }
    const commit = (caller: Agent, options = request) => ctx.agentTeams.commitTask(caller, options, SIGNAL)
    const sha = 'a'.repeat(40)
    const run = vi.spyOn(teamGit, 'commitTeamWorktree').mockImplementation(async (...args) => {
      await args[9](sha)
      expect(durable(lead).worktrees?.[0]).toMatchObject({ commitPendingSha: sha, taskRevision: 3, headSha: checkout.headSha })
      return { ...checkout, headSha: sha }
    })
    await expect(commit(lead)).rejects.toMatchObject({ code: 'TEAM_TASK_UNAUTHORIZED' })
    await expect(commit(author, { ...request, expectedSha: sha })).rejects.toMatchObject({ code: 'TEAM_COMMIT_STALE' })
    expect(run).not.toHaveBeenCalled()
    await expect(commit(author)).resolves.toMatchObject({ revision: 3, worktree: { headSha: sha, taskRevision: 3 } })
    expect(durable(lead).worktrees?.[0]).not.toHaveProperty('commitPendingSha')
    await expect(commit(author)).rejects.toMatchObject({ code: 'TEAM_TASK_STALE_REVISION' })
    expect(run).toHaveBeenCalledOnce()
    await activation.dispose()
  })

  it('keeps an uncertain ref update visible and blocks a second attempt', async () => {
    const { ctx, lead, task, start } = await writer()
    const activation = await start()
    const author = await waitRunning(ctx, activation.childId)
    const checkout = ctx.agentTeams.getTask(lead, task.id).worktree!
    const request = { taskId: task.id, expectedRevision: 2, expectedSha: checkout.headSha, files: ['note'], message: 'fix: update note' }
    const receipt = { begin: vi.fn(), recordUnconfirmed: vi.fn(() => true) }
    const run = vi.spyOn(teamGit, 'commitTeamWorktree').mockImplementation(async (...args) => {
      await args[9]('b'.repeat(40))
      throw new Error('lost Git reply')
    })
    await expect(ctx.agentTeams.commitTask(author, request, SIGNAL, receipt)).rejects.toMatchObject({ code: 'TEAM_COMMIT_UNCONFIRMED' })
    expect(receipt.begin).toHaveBeenCalledOnce()
    expect(receipt.recordUnconfirmed).toHaveBeenCalledOnce()
    expect(durable(lead).worktrees?.[0]?.commitPendingSha).toBe('b'.repeat(40))
    await expect(ctx.agentTeams.commitTask(author, { ...request, expectedRevision: 3 }, SIGNAL))
      .rejects.toMatchObject({ code: 'TEAM_COMMIT_UNCONFIRMED' })
    await expect(ctx.agentTeams.updateTask(lead, { taskId: task.id, expectedRevision: 3, action: 'edit', description: 'new' }))
      .rejects.toMatchObject({ code: 'TEAM_COMMIT_UNCONFIRMED' })
    const verify = vi.spyOn(teamGit, 'verifyPendingCommit').mockRejectedValueOnce(new Error('index mismatch')).mockResolvedValue(undefined)
    await expect(ctx.agentTeams.reconcileCommit(author, task.id, 3)).rejects.toMatchObject({ code: 'TEAM_LEAD_REQUIRED' })
    await expect(ctx.agentTeams.reconcileCommit(lead, task.id, 2)).rejects.toMatchObject({ code: 'TEAM_TASK_STALE_REVISION' })
    expect(verify).not.toHaveBeenCalled()
    await expect(ctx.agentTeams.reconcileCommit(lead, task.id, 3)).rejects.toThrow('index mismatch')
    expect(durable(lead).worktrees?.[0]?.commitPendingSha).toBe('b'.repeat(40))
    await ctx.agentTeams.reconcileCommit(lead, task.id, 3)
    expect(durable(lead).worktrees?.[0]).toEqual({ ...checkout, taskRevision: 3, headSha: 'b'.repeat(40) })
    await expect(ctx.agentTeams.reconcileCommit(lead, task.id, 3)).rejects.toMatchObject({ code: 'TEAM_COMMIT_UNCONFIRMED' })
    expect(verify).toHaveBeenCalledTimes(2)
    expect(run).toHaveBeenCalledOnce()
    await activation.dispose()
  })

  it('refuses paused reviews and rechecks task revision immediately before delivery', async () => {
    const { ctx, lead, task, start } = await writer()
    const author = await start()
    const assigned = ctx.agentTeams.getTask(lead, task.id)
    const verify = vi.fn()
    const review = () => ctx.agentTeams.startReview({
      provider: 'spawn', label: 'review', parent: lead, signal: SIGNAL, delivery: 'parent', prompt: content('inspect'),
      prepareInitialPrompt: async () => {
        await ctx.agentTeams.updateTask(lead, {
          taskId: task.id, expectedRevision: assigned.revision, action: 'edit', description: 'updated criteria',
        })
        return verify
      },
    }, task.id, assigned.worktree!.headSha)
    await ctx.agentTeams.setPaused(lead, { paused: true })
    await expect(review()).rejects.toMatchObject({ code: 'TEAM_PAUSED' })
    await ctx.agentTeams.setPaused(lead, { paused: false })
    await expect(review()).rejects.toMatchObject({ code: 'TEAM_REVIEW_STALE' })
    expect(verify).not.toHaveBeenCalled()
    expect(durable(lead).reviewCheckouts).toBeUndefined()
    await author.dispose()
  })

  it('starts a read-only detached review without transferring the writer assignment', async () => {
    const { ctx, lead, task, start } = await writer()
    const spec = { provider: 'spawn', label: 'review', parent: lead, signal: SIGNAL, delivery: 'parent' as const, prompt: content('inspect') }
    const review = (sha: string) => ctx.agentTeams.startReview(spec, task.id, sha)
    await expect(review('0'.repeat(40))).rejects.toMatchObject({ code: 'TEAM_REVIEW_STALE' })
    const author = await start()
    const owner = await waitRunning(ctx, author.childId)
    await expect(ctx.agentTeams.startReview({ ...spec, parent: owner }, task.id, '0'.repeat(40)))
      .rejects.toMatchObject({ code: 'TEAM_LEAD_REQUIRED' })
    const checkout = ctx.agentTeams.getTask(lead, task.id).worktree!
    writeFileSync(join(checkout.path, 'note'), 'unfinished')
    await expect(review('0'.repeat(40))).rejects.toMatchObject({ code: 'TEAM_REVIEW_STALE' })
    const activation = await review(checkout.headSha)
    const reader = await waitRunning(ctx, activation.childId)
    const path = await ctx.workingDirectory.ensure(reader, SIGNAL)
    expect(reader.session.header.cwd).toBe(path)
    expect(path).not.toBe(checkout.path)
    expect(git(path, 'rev-parse', 'HEAD')).toBe(checkout.headSha)
    expect(git(path, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('HEAD')
    expect(readFileSync(join(path, 'note'), 'utf8')).toBe('committed')
    expect(ctx.sandboxPolicy.overrideOf(reader.session)).toBe('read-only')
    expect(ctx.agentTeams.getTask(lead, task.id).ownerId).toBe(owner.id)
    await activation.dispose()
    await author.dispose()
  })

  it('reserves overlapping paths before Git starts and admits disjoint isolated writers', async () => {
    const { ctx, lead, task, repo, start } = await writer()
    const create = (path: string) => ctx.agentTeams.createTask(lead, { subject: path, description: 'write', writeScopes: [path] })
    const sibling = await create('notes')
    const child = await create('NOTE/details')
    const unisolated = await create('other')
    const launch = (id: TeamTaskId) => ctx.agentTeams.startTask({
      provider: 'spawn', label: 'writer', parent: lead, signal: SIGNAL, delivery: 'parent', prompt: content('write'),
    }, id, 1, true)
    const prepare = vi.spyOn(teamGit, 'prepareTeamWorktree')
    const first = start()
    await expect(launch(child.id)).rejects.toMatchObject({ code: 'TEAM_TASK_WRITER_BUSY' })
    await expect(ctx.agentTeams.updateTask(lead, { taskId: unisolated.id, action: 'claim', expectedRevision: 1 }))
      .rejects.toMatchObject({ code: 'TEAM_TASK_WRITER_BUSY' })
    await expect(ctx.agentTeams.updateTask(lead, { taskId: task.id, action: 'claim', expectedRevision: 1 }))
      .rejects.toMatchObject({ code: 'TEAM_TASK_START_PENDING' })
    const [left, right] = await Promise.all([first, launch(sibling.id)])
    try {
      expect(prepare).toHaveBeenCalledTimes(2)
      const a = ctx.agentTeams.getTask(lead, task.id).worktree!
      const b = ctx.agentTeams.getTask(lead, sibling.id).worktree!
      expect(a.path).not.toBe(b.path)
      expect(a.branch).not.toBe(b.branch)
      expect(a.baseSha).toBe(b.baseSha)
      writeFileSync(join(a.path, 'note'), 'left')
      writeFileSync(join(b.path, 'notes'), 'right')
      expect(readFileSync(join(b.path, 'note'), 'utf8')).toBe('committed')
      expect(existsSync(join(a.path, 'notes'))).toBe(false)
      expect(git(repo, 'status', '--porcelain')).toBe('')
      expect(ctx.agentTeams.getTask(lead, child.id).writeScopeWarnings).toEqual(['write scopes overlap with ' + task.id])
      await expect(launch(child.id)).rejects.toMatchObject({ code: 'TEAM_TASK_WRITER_BUSY' })
      expect(prepare).toHaveBeenCalledTimes(2)
      expect(durable(lead).worktrees).toHaveLength(2)
    } finally {
      await Promise.all([left.dispose(), right.dispose()])
    }
  })

  it('prevents overlapping writers and keeps the checkout until review or confirmed handoff', async () => {
    const { ctx, lead, task, start } = await writer()
    const second = await ctx.agentTeams.createTask(lead, { subject: 'other', description: 'fix', writeScopes: ['note'] })
    const pending = start()
    await expect(ctx.agentTeams.startTask({
      provider: 'spawn', label: 'writer', parent: lead, signal: SIGNAL, delivery: 'parent', prompt: content('fix'),
    }, second.id, 1, true)).rejects.toMatchObject({ code: 'TEAM_TASK_WRITER_BUSY' })
    const activation = await pending
    const checkout = ctx.agentTeams.getTask(lead, task.id).worktree!
    writeFileSync(join(checkout.path, 'note'), 'unfinished')
    writeFileSync(join(checkout.path, 'new-file'), 'untracked')
    await expect(ctx.agentTeams.startTask({
      provider: 'spawn', label: 'other', parent: lead, signal: SIGNAL, delivery: 'parent', prompt: content('fix'),
    }, second.id, 1)).rejects.toMatchObject({ code: 'TEAM_TASK_WRITER_BUSY' })
    await expect(ctx.agentTeams.updateTask(lead, { taskId: second.id, expectedRevision: 1, action: 'reassign', owner: lead.id }))
      .rejects.toMatchObject({ code: 'TEAM_TASK_WRITER_BUSY' })
    const base = { taskId: task.id, expectedRevision: 2 }
    for (const action of ['release', 'reassign', 'delete', 'edit'] as const) {
      await expect(ctx.agentTeams.updateTask(lead, { ...base, action, writeScopes: [] }))
        .rejects.toMatchObject({ code: 'TEAM_TASK_WRITER_BUSY' })
    }
    await expect(ctx.agentTeams.updateTask(lead, { ...base, action: 'complete' }))
      .rejects.toMatchObject({ code: 'TEAM_DRAFT_STALE_REVISION' })
    const blocker = await ctx.agentTeams.updateTask(lead, { ...base, action: 'set_dependencies', blockedBy: [second.id] })
    await expect(ctx.agentTeams.updateTask(lead, { ...base, expectedRevision: blocker.revision, action: 'complete' }))
      .rejects.toMatchObject({ code: 'TEAM_TASK_BLOCKED' })
    await activation.dispose()
    expect(ctx.agentTeams.getTask(lead, task.id).worktree).toEqual(checkout)
    expect(readFileSync(join(checkout.path, 'note'), 'utf8')).toBe('unfinished')
    expect(readFileSync(join(checkout.path, 'new-file'), 'utf8')).toBe('untracked')
  })

  it('rejects a read-only Lead before running Git', async () => {
    const { start, sandbox } = await writer('read-only')
    await expect(start()).rejects.toMatchObject({ code: 'TEAM_WORKTREE_READ_ONLY' })
    expect(sandbox.policies).toEqual([])
  })

  it.each([false, undefined])('does not run Git without confirmed Host workspace isolation (%s)', async (evidence) => {
    const { start, ctx, sandbox } = await writer()
    sandbox.workspaceOutsideTemp = evidence
    const spawn = vi.spyOn(ctx.subprocess, 'spawn')
    await expect(start()).rejects.toMatchObject({ code: 'TEAM_WORKTREE_TEMP' })
    expect(spawn).not.toHaveBeenCalled()
  })

  it('refuses partial confinement and leaves the task pending', async () => {
    const { start, ctx, lead, task, sandbox } = await writer()
    sandbox.enforcement = 'partial'
    await expect(start()).rejects.toMatchObject({ code: 'TEAM_WORKTREE_UNAVAILABLE' })
    expect(ctx.agentTeams.getTask(lead, task.id).status).toBe('pending')
  })

  it('does not invoke custom checkout filters or allocate a branch when they are configured', async () => {
    const { start, repo } = await writer()
    git(repo, 'config', 'filter.custom.smudge', 'false')
    await expect(start()).rejects.toMatchObject({ code: 'TEAM_WORKTREE_FILTER' })
    expect(git(repo, 'branch', '--list', 'codex/team-*')).toBe('')
  })
})

it('stops the live team, pauses its goal and preserves pending Lead input until explicit resume', async () => {
  const { ctx, lead, adapter } = await setup(['hang', 'hang', 'hang', 'hang'])
  await ctx.plugin((await import('@ocean/ocean-goal')).default)
  ctx.goals.create(lead, { objective: 'finish the work' })
  const child = await waitRunning(ctx, (await spawn(ctx, lead, 'worker')).childId)
  const leaf = await waitRunning(ctx, (await spawn(ctx, child, 'helper')).childId)
  await expect(ctx.agentTeams.stopTeam(child)).rejects.toMatchObject({ code: 'TEAM_LEAD_REQUIRED' })
  lead.followup(createUserMessage({ content: content('start'), source: { kind: 'user' } }))
  await vi.waitFor(() => { expect(adapter.requests.length).toBe(3) })
  lead.followup(createUserMessage({ content: content('queued'), source: { kind: 'user' } }))
  const stop = ctx.agentTeams.stopTeam(lead)
  expect(ctx.agentTeams.isPaused(lead)).toBe(true)
  await expect(ctx.agentTeams.setPaused(lead, { paused: false })).rejects.toMatchObject({ code: 'TEAM_STOP_UNCONFIRMED' })
  await Promise.all([stop, ctx.agentTeams.stopTeam(lead)])
  expect(ctx.goals.get(lead)?.phase).toBe('paused')
  expect(lead.status).toBe('idle')
  expect(lead.inbox.nextTurn.some(message => message.content[0]?.type === 'text' && message.content[0].text === 'queued')).toBe(true)
  expect(ctx.agents.get(child.id)).toBeUndefined()
  expect(ctx.agents.get(leaf.id)).toBeUndefined()
  expect(durable(lead)).toMatchObject({ paused: true, stopPhase: 'stopped' })
  await expect(spawn(ctx, lead, 'blocked')).rejects.toMatchObject({ code: 'TEAM_PAUSED' })
  await expect(ctx.subagents.sendMessage(lead, child.id, content('wake'), { signal: SIGNAL })).rejects.toMatchObject({ code: 'INPUT_CLOSED' })
  await ctx.agentTeams.setPaused(lead, { paused: false })
  expect(durable(lead).stopPhase).toBeUndefined()
  const next = await spawn(ctx, lead, 'next')
  await next.dispose()
})

it('reports failed team cleanup and refuses resume instead of starting another branch', async () => {
  const { ctx, lead } = await setup(['hang'])
  const child = await waitRunning(ctx, (await spawn(ctx, lead, 'worker')).childId)
  ctx.agents.recordCleanupFailure(child, new Error('unconfirmed process'))
  await expect(ctx.agentTeams.stopTeam(lead)).rejects.toMatchObject({ code: 'TEAM_STOP_UNCONFIRMED' })
  expect(durable(lead)).toMatchObject({ paused: true, stopPhase: 'stopping' })
  await expect(ctx.agentTeams.setPaused(lead, { paused: false })).rejects.toMatchObject({ code: 'TEAM_STOP_UNCONFIRMED' })
})

it('orders waiting assignments by priority without bypassing blockers or preempting an owner', async () => {
  const { ctx, lead, adapter } = await setup([])
  const board = ctx.agentTeams
  const add = (subject: string, priority: 'high' | 'normal' | 'low') =>
    board.enqueueTask(lead, { subject, priority, description: 'Check ' + subject, operationId: TeamOperationId(subject) })
  const low = await add('later', 'low')
  const active = await add('working', 'normal')
  await board.updateTask(lead, { taskId: active.id, expectedRevision: 1, action: 'claim' })
  const next = await add('next', 'normal')
  const first = await add('first', 'high')
  const blocked = await board.updateTask(lead, {
    taskId: first.id, expectedRevision: 1, action: 'set_dependencies', blockedBy: [low.id],
  })
  expect(blocked.ready).toBe(false)
  const order = () => board.listTasks(lead).map(task => task.id)
  expect(order()).toEqual([first.id, active.id, next.id, low.id])
  await expect(board.updateTask(lead, { taskId: first.id, expectedRevision: 2, action: 'claim' }))
    .rejects.toMatchObject({ code: 'TEAM_TASK_BLOCKED' })
  await expect(board.updateTask(lead, { taskId: active.id, expectedRevision: 2, action: 'edit', priority: 'low' }))
    .rejects.toMatchObject({ code: 'TEAM_TASK_INVALID_TRANSITION' })
  await board.updateTask(lead, { taskId: low.id, expectedRevision: 1, action: 'edit', priority: 'high' })
  expect(order()).toEqual([low.id, active.id, first.id, next.id])
  await expect(board.updateTask(lead, { taskId: low.id, expectedRevision: 1, action: 'edit', priority: 'low' }))
    .rejects.toMatchObject({ code: 'TEAM_TASK_STALE_REVISION' })
  expect(board.getTask(lead, active.id)).toMatchObject({ revision: 2, ownerId: lead.id })
  expect(adapter.requests).toHaveLength(0)
})

it('recovers an unconfirmed enqueue and rejects a different goal under the same operation', async () => {
  const { ctx, lead } = await setup([], { maxTasks: 1 })
  const request = { operationId: TeamOperationId('new-task'), subject: 'Goal', description: 'Verify', priority: 'high' as const }
  vi.spyOn(ctx.sessionPersistence, 'checkpointWriter').mockRejectedValueOnce(new Error('offline'))
  await expect(ctx.agentTeams.enqueueTask(lead, request)).rejects.toMatchObject({ code: 'TEAM_TASK_PERSISTENCE_UNCONFIRMED' })
  const [a, b] = await Promise.all([ctx.agentTeams.enqueueTask(lead, request), ctx.agentTeams.enqueueTask(lead, request)])
  expect(a).toEqual(b)
  expect(a).not.toHaveProperty('intakeId')
  expect(lead.session.ownEvents().filter(event => event.type === 'team/task')).toHaveLength(1)
  await expect(ctx.agentTeams.enqueueTask(lead, { ...request, subject: 'Changed' })).rejects.toMatchObject({ code: 'TEAM_OPERATION_MISMATCH' })
})

/** Record one human prompt in a Session without starting a turn. */
function human(agent: Agent, text: string): MessageId {
  const message = createUserMessage({ content: content(text), source: { kind: 'user' } })
  agent.session.append('user/message', message, { surfaceOp: 'append' })
  return message.id
}

/** One plan step with a private write scope. */
function planStep(key: string, blockedBy: string[] = []): TeamPlanStep {
  return { key, subject: 'Do ' + key, description: 'Verify ' + key, blockedBy, writeScopes: ['src/' + key + '/'] }
}

/** One publishable plan for a request text. */
function planRequest(text: string, steps: readonly TeamPlanStep[], repeat?: PublishTeamPlanRequest['repeat']): PublishTeamPlanRequest {
  return { request: text, goal: 'Ship the report', criteria: 'The owner accepts the report', steps, ...repeat && { repeat } }
}

it('publishes one plan per human message and refuses an invalid plan before any task exists', async () => {
  const { ctx, lead } = await setup([])
  const board = ctx.agentTeams
  const source = human(lead, 'Prepare   the monthly report')
  const plan = await board.publishPlan(lead, planRequest('Prepare the monthly report', [
    planStep('draft'), planStep('review', ['draft']), planStep('ship', ['draft', 'review']),
  ]))
  expect(plan).toMatchObject({ id: TeamPlanId('plan-1'), sourceMessageId: source, request: 'Prepare the monthly report', completed: 0 })
  expect(plan.tasks.map(task => [task.id, task.planId, task.ready, task.blockedBy, task.writeScopes])).toEqual([
    [TeamTaskId('task-1'), TeamPlanId('plan-1'), true, [], ['src/draft']],
    [TeamTaskId('task-2'), TeamPlanId('plan-1'), false, [TeamTaskId('task-1')], ['src/review']],
    [TeamTaskId('task-3'), TeamPlanId('plan-1'), false, [TeamTaskId('task-1'), TeamTaskId('task-2')], ['src/ship']],
  ])
  expect(board.listTasks(lead).map(task => task.planId)).toEqual([plan.id, plan.id, plan.id])
  expect((await board.getTaskHistory(lead, TeamTaskId('task-2'))).rows.map(row => row.kind)).toEqual(['pending'])
  // One human message keeps its first plan even when the Lead regenerates the steps.
  const before = lead.session.ownEvents().length
  expect(await board.publishPlan(lead, planRequest('Prepare the monthly report', [planStep('other')]))).toEqual(plan)
  expect(lead.session.ownEvents()).toHaveLength(before)
  human(lead, 'Loop')
  const refused: Array<[PublishTeamPlanRequest, string]> = [
    [planRequest('Loop', [planStep('a', ['b']), planStep('b', ['a'])]), 'TEAM_TASK_DEPENDENCY_CYCLE'],
    [planRequest('Loop', [planStep('a', ['a'])]), 'TEAM_TASK_DEPENDENCY_CYCLE'],
    [planRequest('Loop', [planStep('a', ['missing'])]), 'TEAM_INVALID_ARGUMENT'],
    [planRequest('Loop', [planStep('a'), planStep('a')]), 'TEAM_INVALID_ARGUMENT'],
    [planRequest('Loop', [{ ...planStep('a'), subject: '' }]), 'TEAM_INVALID_ARGUMENT'],
    [planRequest('Loop', []), 'TEAM_INVALID_ARGUMENT'],
    [{ ...planRequest('Loop', [planStep('a')]), goal: ' ' }, 'TEAM_INVALID_ARGUMENT'],
    [{ ...planRequest('Loop', [planStep('a')]), criteria: '' }, 'TEAM_INVALID_ARGUMENT'],
    [{ ...planRequest('Loop', [planStep('a')]), request: 'Never said' }, 'TEAM_PLAN_REQUEST_UNMATCHED'],
  ]
  for (const [request, code] of refused) await expect(board.publishPlan(lead, request)).rejects.toMatchObject({ code })
  expect(lead.session.ownEvents()).toHaveLength(before + 1)
  expect(board.listTasks(lead).map(task => task.id)).toEqual([TeamTaskId('task-1'), TeamTaskId('task-2'), TeamTaskId('task-3')])
  const state = durable(lead)
  expect(state.plans).toMatchObject([{ id: plan.id, sourceMessageId: source, taskIds: [TeamTaskId('task-1'), TeamTaskId('task-2'), TeamTaskId('task-3')] }])
  expect(teamProjectionView(state).plans?.[0]?.completed).toBe(0)
  await board.updateTask(lead, { taskId: TeamTaskId('task-1'), expectedRevision: 1, action: 'claim' })
  await board.updateTask(lead, { taskId: TeamTaskId('task-1'), expectedRevision: 2, action: 'complete' })
  expect(teamProjectionView(durable(lead)).plans?.[0]).toMatchObject({ completed: 1 })
  expect(teamProjectionView(durable(lead)).plans?.[0]?.tasks[1]?.ready).toBe(true)
})

it('asks before planning a repeated request and resolves the choice explicitly', async () => {
  const { ctx, lead } = await setup([])
  const board = ctx.agentTeams
  human(lead, 'Prepare the report')
  const original = await board.publishPlan(lead, planRequest('Prepare the report', [planStep('draft')]))
  const later = human(lead, 'Prepare the report')
  const again = planRequest('Prepare the report', [planStep('again')])
  await expect(board.publishPlan(lead, again)).rejects.toMatchObject({ code: 'TEAM_PLAN_REPEAT_REQUIRES_CHOICE' })
  expect(await board.publishPlan(lead, { ...again, repeat: 'existing' })).toEqual(original)
  const second = await board.publishPlan(lead, { ...again, repeat: 'new' })
  expect(second).toMatchObject({ id: TeamPlanId('plan-2'), sourceMessageId: later })
  await board.updateTask(lead, { taskId: original.tasks[0]!.id, expectedRevision: 1, action: 'claim' })
  await board.updateTask(lead, { taskId: original.tasks[0]!.id, expectedRevision: 2, action: 'complete' })
  expect(await board.publishPlan(lead, { ...again, repeat: 'existing' })).toEqual(second)
  await board.updateTask(lead, { taskId: second.tasks[0]!.id, expectedRevision: 1, action: 'claim' })
  await board.updateTask(lead, { taskId: second.tasks[0]!.id, expectedRevision: 2, action: 'complete' })
  // A third copy of the text finds no unfinished plan to repeat.
  human(lead, 'Prepare the report')
  await expect(board.publishPlan(lead, { ...again, repeat: 'existing' })).rejects.toMatchObject({ code: 'TEAM_PLAN_NOT_FOUND' })
  // With no unfinished plan left, the repeated request is a new assignment.
  expect(await board.publishPlan(lead, again)).toMatchObject({ id: TeamPlanId('plan-3') })
  expect(board.listTasks(lead)).toHaveLength(3)
})

it('keeps a plan with unconfirmed durability and returns it on the retry', async () => {
  const { ctx, lead } = await setup([])
  human(lead, 'Prepare the report')
  const request = planRequest('Prepare the report', [planStep('draft')])
  vi.spyOn(ctx.sessions, 'flush').mockResolvedValueOnce(false)
  await expect(ctx.agentTeams.publishPlan(lead, request)).rejects.toMatchObject({ code: 'TEAM_PLAN_PERSISTENCE_UNCONFIRMED' })
  expect(durable(lead).plans).toHaveLength(1)
  expect(await ctx.agentTeams.publishPlan(lead, request)).toMatchObject({ id: TeamPlanId('plan-1') })
  expect(lead.session.ownEvents().filter(event => event.type === 'team/plan')).toHaveLength(1)
})

it('limits a plan by the task budget and keeps it to the Lead with a readable Session', async () => {
  const { ctx, lead, queryFiber } = await setup([], { maxTasks: 2 })
  const board = ctx.agentTeams
  human(lead, 'Prepare the report')
  await expect(board.publishPlan(lead, planRequest('Prepare the report', [planStep('a'), planStep('b'), planStep('c')])))
    .rejects.toMatchObject({ code: 'TEAM_TASK_LIMIT' })
  const child = await resident(ctx, lead, 'planner')
  await expect(board.publishPlan(child, planRequest('Prepare the report', [planStep('a')]))).rejects.toMatchObject({ code: 'TEAM_LEAD_REQUIRED' })
  const receipt: TeamEffectReceipt = { begin: vi.fn(), recordUnconfirmed: vi.fn(() => false) }
  await expect(board.publishPlanForTool(child, planRequest('Prepare the report', [planStep('a')]), SIGNAL, receipt))
    .rejects.toMatchObject({ code: 'TEAM_LEAD_REQUIRED' })
  await queryFiber.dispose()
  await expect(board.publishPlan(lead, planRequest('Prepare the report', [planStep('a')]))).rejects.toMatchObject({ code: 'TEAM_RECOVERY_UNAVAILABLE' })
  expect(board.listTasks(lead)).toEqual([])
  expect(lead.session.ownEvents().filter(event => event.type.startsWith('team/')).map(event => event.type)).toEqual(['team/mode'])
})

it('publishes a plan whose steps list a dependency after its dependent', async () => {
  const { ctx, lead } = await setup([])
  human(lead, 'Prepare the report')
  const plan = await ctx.agentTeams.publishPlan(lead, planRequest('Prepare the report', [
    planStep('ship', ['review']), planStep('review', ['draft']), planStep('draft'),
  ]))
  // Ids follow dependencies: the draft the Lead listed last receives the first id.
  expect(plan.tasks.map(task => [task.subject, task.ready])).toEqual([['Do draft', true], ['Do review', false], ['Do ship', false]])
  expect(plan.tasks[2]?.blockedBy).toEqual([plan.tasks[1]?.id])
  const state = durable(lead)
  expect(state.failure).toBeUndefined()
  expect(state.tasks.map(task => task.id)).toEqual(plan.tasks.map(task => task.id))
  expect(teamProjectionView(state).plans?.[0]?.tasks[0]?.ready).toBe(true)
})

it('re-confirms durability before answering a repeated request with an unfinished plan', async () => {
  const { ctx, lead } = await setup([])
  const flush = vi.spyOn(ctx.sessions, 'flush').mockResolvedValueOnce(false).mockResolvedValueOnce(false)
  human(lead, 'Prepare the report')
  const request = planRequest('Prepare the report', [planStep('draft')])
  await expect(ctx.agentTeams.publishPlan(lead, request)).rejects.toMatchObject({ code: 'TEAM_PLAN_PERSISTENCE_UNCONFIRMED' })
  // A second message with the same text resolves to the unfinished plan only after its flush is confirmed.
  human(lead, 'Prepare the report')
  await expect(ctx.agentTeams.publishPlan(lead, { ...request, repeat: 'existing' })).rejects.toMatchObject({ code: 'TEAM_PLAN_PERSISTENCE_UNCONFIRMED' })
  expect(await ctx.agentTeams.publishPlan(lead, { ...request, repeat: 'existing' })).toMatchObject({ id: TeamPlanId('plan-1') })
  expect(flush).toHaveBeenCalledTimes(3)
  expect(lead.session.ownEvents().filter(event => event.type === 'team/plan')).toHaveLength(1)
})

it('refuses a plan when the durable numeric task id space is exhausted', async () => {
  const { ctx, lead } = await setup([])
  lead.session.append('team/task', {
    version: 2,
    teamId: TeamId(lead.id),
    task: {
      id: TeamTaskId(`task-${Number.MAX_SAFE_INTEGER}`),
      revision: 1,
      subject: 'last numeric task',
      description: 'occupies the final safe numeric task id',
      status: 'pending',
      blockedBy: [],
      writeScopes: [],
    },
  })
  human(lead, 'Prepare the report')
  await expect(ctx.agentTeams.publishPlan(lead, planRequest('Prepare the report', [planStep('draft')])))
    .rejects.toMatchObject({ code: 'TEAM_TASK_LIMIT' })
  expect(lead.session.ownEvents().filter(event => event.type === 'team/plan')).toHaveLength(0)
})

it('rejects a plan that outlives the safe task ids while a plan that fits the last ids succeeds', async () => {
  const { ctx, lead } = await setup([])
  const last = Number.MAX_SAFE_INTEGER
  lead.session.append('team/task', {
    version: 2,
    teamId: TeamId(lead.id),
    task: {
      id: TeamTaskId(`task-${last - 2}`),
      revision: 1,
      subject: 'near the end',
      description: 'leaves two safe numeric task ids',
      status: 'pending',
      blockedBy: [],
      writeScopes: [],
    },
  })
  human(lead, 'Prepare the report')
  await expect(ctx.agentTeams.publishPlan(lead, planRequest('Prepare the report', [planStep('a'), planStep('b'), planStep('c')])))
    .rejects.toMatchObject({ code: 'TEAM_TASK_LIMIT' })
  expect(lead.session.ownEvents().filter(event => event.type === 'team/plan')).toHaveLength(0)
  const plan = await ctx.agentTeams.publishPlan(lead, planRequest('Prepare the report', [planStep('a'), planStep('b')]))
  expect(plan.tasks.map(task => task.id)).toEqual([TeamTaskId(`task-${last - 1}`), TeamTaskId(`task-${last}`)])
  human(lead, 'Another report')
  await expect(ctx.agentTeams.publishPlan(lead, planRequest('Another report', [planStep('a')]))).rejects.toMatchObject({ code: 'TEAM_TASK_LIMIT' })
  expect(durable(lead).failure).toBeUndefined()
})

it('reports a new plan for a repeated request as unconfirmed while its flush refuses', async () => {
  const { ctx, lead } = await setup([])
  human(lead, 'Prepare the report')
  await ctx.agentTeams.publishPlan(lead, planRequest('Prepare the report', [planStep('draft')]))
  human(lead, 'Prepare the report')
  const flush = vi.spyOn(ctx.sessions, 'flush').mockResolvedValueOnce(false)
  await expect(ctx.agentTeams.publishPlan(lead, planRequest('Prepare the report', [planStep('again')], 'new')))
    .rejects.toMatchObject({ code: 'TEAM_PLAN_PERSISTENCE_UNCONFIRMED' })
  expect(flush).toHaveBeenCalledTimes(1)
  expect(await ctx.agentTeams.publishPlan(lead, planRequest('Prepare the report', [planStep('again')], 'new')))
    .toMatchObject({ id: TeamPlanId('plan-2') })
  expect(lead.session.ownEvents().filter(event => event.type === 'team/plan')).toHaveLength(2)
})
