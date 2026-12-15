import { executeModelToolFixture, executeToolFixture } from '@ocean/ocean-tool-testkit'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@ocean/ocean-agent'
import AgentLoop from '@ocean/ocean-agent-loop'
import { mountAgentLoopTestDependencies } from '@ocean/ocean-agent-loop-testkit'
import { ToolCallId, createUserMessage } from '@ocean/ocean-llm'
import { scopeOf } from '@ocean/ocean-scope'
import { SessionId, SessionLogOffset } from '@ocean/ocean-session'
import * as JsonlSessionPersistence from '@ocean/ocean-session-persistence-jsonl'
import SessionQueryEngine from '@ocean/ocean-session-query'
import SubagentService, { NO_START_CAPABILITIES, SubagentError, type SubagentActivation } from '@ocean/ocean-subagent'
import * as SubagentFork from '@ocean/ocean-subagent-fork-in-process'
import * as SubagentSpawn from '@ocean/ocean-subagent-spawn-in-process'
import { renderPrompt, renderContextSnapshot } from '@ocean/ocean-system-prompt'
import * as ToolSubagentControl from '@ocean/ocean-tool-subagent-control'
import { defineContentToolFixture } from '@ocean/ocean-tool-testkit'
import { resolveAdapterOptions } from '@ocean/ocean-llm-deepseek'
import { serialize } from '@ocean/ocean-llm-deepseek/src/serialize.ts'
import type { GenerateOptions } from '@ocean/ocean-llm'
import { MockAdapter, textResponse, toolCallResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { mountWorkingDirectoryFixture } from '../../../subagent/subagent/tests/working-directory-fixture.ts'
import { bindSubagentActivation } from '../../../subagent/subagent/tests/manager-internals.ts'
import TeamService, { TeamId } from '@ocean/ocean-agent-team'
import { TeamOperationId } from '@ocean/ocean-agent-team/types'
import * as toolTeam from '../src/index.ts'

function serializeRequest(request: GenerateOptions) {
  const connection = resolveAdapterOptions({ models: [{ id: request.model, systemPromptUpdate: 'in-history' }] })
  return serialize(request, connection, request.messages, new Map(), () => undefined)
}

function runtimeContextText(request: GenerateOptions) {
  const context = request.messages.findLast(message => message.source?.kind === 'runtime-context')
  return context?.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n')
}

const SIGNAL = new AbortController().signal
const TEAM_TOOLS = [
  'team_draft_accept',
  'team_draft_assign_reviewer',
  'team_draft_get',
  'team_draft_review',
  'team_draft_submit',
  'team_pause',
  'team_plan_publish',
  'team_task_create',
  'team_task_get',
  'team_task_list',
  'team_task_update',
]
const leadIdentity = (_agent: Agent): string => 'You are the root agent. Your name is "lead".'

const roots: string[] = []
const contexts = new Set<Context>()
let callNumber = 0

/** Session query implementation whose search faces are outside these tests. */
class TestSessionQuery extends SessionQueryEngine {
  override searchSessions(): Promise<never> {
    return Promise.reject(new Error('session search is not configured in this test'))
  }

  override searchEvents(): Promise<never> {
    return Promise.reject(new Error('event search is not configured in this test'))
  }
}

afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  for (const ctx of contexts) await ctx.fiber.dispose()
  contexts.clear()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

async function setup(script: ConstructorParameters<typeof MockAdapter>[0], enabled = true) {
  const ctx = new Context()
  contexts.add(ctx)
  await mountAgentLoopTestDependencies(ctx)
  await mountWorkingDirectoryFixture(ctx)
  const storageRoot = mkdtempSync(join(tmpdir(), 'ocean-tool-team-'))
  roots.push(storageRoot)
  await ctx.plugin(JsonlSessionPersistence, { root: storageRoot })
  await ctx.plugin(TestSessionQuery)
  await ctx.plugin(AgentLoop, { agents: [] })
  await ctx.plugin(SubagentService)
  await ctx.plugin(ToolSubagentControl)
  await ctx.plugin(SubagentSpawn, { providerName: 'spawn' })
  await ctx.plugin(SubagentFork, { providerName: 'fork' })
  await ctx.plugin(TeamService)
  const fiber = await ctx.plugin(toolTeam)
  const adapter = new MockAdapter(script)
  ctx.llm.registerAdapter(['mock'], adapter)
  const lead = await ctx.agentLoop.create(SessionId('tool-team-lead'), { provider: 'mock', model: 'mock' })
  if (enabled) await ctx.agentTeams.setEnabled(lead, true)
  return { ctx, lead, fiber, adapter }
}

async function execute(
  ctx: Context,
  agent: Agent | undefined,
  name: string,
  args: unknown,
  signal: AbortSignal = SIGNAL,
) {
  // A continuable child republishes a fresh Agent object after an idle cold resume:
  // dispatch through the exact live registry entry, never a captured one.
  const live = agent === undefined ? undefined : ctx.agents.get(agent.id) ?? agent
  const toolSet = live === undefined ? undefined : await ctx.tools.resolve({
    agent: live, modelSelection: { provider: 'mock', model: 'mock' }, signal,
  })
  try {
    return await executeToolFixture(ctx, {
      callId: ToolCallId(`team-call-${++callNumber}`),
      name,
      arguments: args,
      signal,
      ...toolSet === undefined ? {} : { toolSet },
      ...live === undefined ? {} : { agent: live },
    })
  } finally {
    toolSet?.dispose()
  }
}

function text(result: Awaited<ReturnType<typeof execute>>): string {
  return result.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('')
}

/** Observe wait subscription before committing a competing task change. */
async function startWait(ctx: Context, agent: Agent) {
  const entered = Promise.withResolvers<undefined>()
  const off = ctx.on('tools/execute', (exec, next) => {
    const result = next()
    if (exec.name === 'wait_agent' && exec.agent === agent) entered.resolve(undefined)
    return result
  })
  const result = execute(ctx, agent, 'wait_agent', { timeout_ms: 10_000 })
  await entered.promise
  off()
  return { result }
}

/** Start a continuable child of the Lead with a task description. */
async function spawn(ctx: Context, lead: Agent, description: string | undefined, prompt: string, provider = 'spawn'): Promise<SubagentActivation> {
  const started = await ctx.subagents.startActivation({
    provider,
    label: `${description ?? 'shared'} task`,
    prompt: [{ type: 'text', text: prompt }], parent: lead,
    signal: SIGNAL,
    delivery: 'parent',
  })
  return started
}

async function assembly(ctx: Context, agent: Agent) {
  const scope = scopeOf(agent.ctx)
  if (scope === undefined) throw new Error('expected Agent scope')
  const toolSet = await ctx.tools.resolve({ agent, modelSelection: { provider: 'mock', model: 'mock' }, signal: SIGNAL })
  try {
    return await ctx.systemPrompt.assemble({ scope, agent, toolSet })
  } finally {
    toolSet.dispose()
  }
}

function teamTools(assembled: Awaited<ReturnType<typeof assembly>>): string[] {
  return assembled.tools.map(schema => schema.name).filter(name => TEAM_TOOLS.includes(name)).sort()
}

function agentIdentity(name: string, parentName = 'lead'): string {
  return `You are a subagent delegated by agent ${JSON.stringify(parentName)}.\nYour name is ${JSON.stringify(name)}.\nThe root agent of your collaboration tree is "lead".`
}

async function runTurn(agent: Agent, text: string): Promise<void> {
  agent.followup(createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }))
  await agent.whenIdle()
}

async function waitRunning(ctx: Context, id: SessionId): Promise<Agent> {
  return vi.waitFor(() => {
    const child = ctx.agents.get(id)
    expect(child?.status).toBe('running')
    return child!
  }, { timeout: 5_000 })
}

async function waitNoAgent(ctx: Context, id: SessionId): Promise<void> {
  await vi.waitFor(() => { expect(ctx.agents.get(id)).toBeUndefined() }, { timeout: 5_000 })
}

/** Bar tool calls on the registry resolve exposing the tool, like waitRunning bars agent calls. */
async function waitToolResolved(ctx: Context, agent: Agent, name: string): Promise<void> {
  await vi.waitFor(async () => {
    const toolSet = await ctx.tools.resolve({ agent, modelSelection: { provider: 'mock', model: 'mock' }, signal: SIGNAL })
    try {
      expect(ctx.tools.executable(name, scopeOf(agent.ctx), toolSet)).not.toBeUndefined()
    } finally {
      toolSet.dispose()
    }
  }, { timeout: 5_000 })
}

/**
 * Bar member calls on registry identity settling: the captured object stays the exact live
 * entry across consecutive checks. A spawned child must also stay running with a resolvable
 * root; a root agent has no resident activation and stays idle.
 */
async function waitIdentitySettled(ctx: Context, agent: Agent): Promise<void> {
  const delegated = agent.session.header.origin === 'subagent'
  await vi.waitFor(async () => {
    for (let round = 0; round < 3; round += 1) {
      expect(ctx.agents.get(agent.id)).toBe(agent)
      if (delegated) {
        expect(agent.status).toBe('running')
        expect(() => ctx.subagents.rootOf(agent)).not.toThrow()
      }
      await new Promise((resolve) => { setTimeout(resolve, 20) })
    }
  }, { timeout: 30_000 })
}

describe('ocean-tool-team', () => {
  it.each([true, false])('cancels reassignment without appending when discovery observes cancellation: %s', async (observesCancellation) => {
    const { ctx, lead } = await setup(['hang'])
    const childActivation = await spawn(ctx, lead, 'worker', 'stay running')
    const childId = childActivation.childId
    await waitRunning(ctx, childId)
    const task = await ctx.agentTeams.createTask(lead, { subject: 'work', description: 'assign work' })
    const entered = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    const discover = ctx.subagents.listDescendants.bind(ctx.subagents)
    const lookup = vi.spyOn(ctx.subagents, 'listDescendants').mockImplementationOnce(async (...args) => {
      entered.resolve(undefined)
      await release.promise
      return discover(args[0], observesCancellation ? args[1] : undefined)
    })
    const controller = new AbortController()
    const result = execute(ctx, lead, 'team_task_update', {
      task_id: task.id, expected_revision: task.revision, action: 'reassign', owner: childId,
    }, controller.signal)
    try {
      await entered.promise
      expect(lookup.mock.calls[0]?.[1]).toBeInstanceOf(AbortSignal)
      controller.abort(new Error('stop assignment'))
    } finally {
      release.resolve(undefined)
    }
    expect(await result).toMatchObject({ isError: true })
    expect(ctx.agentTeams.getTask(lead, task.id)).toEqual(task)
    await using stored = await ctx.sessionPersistence.open(lead.id, 'read')
    expect((await stored.read()).events.filter(event => event.type === 'team/task')).toHaveLength(1)
  })

  it('reports an unknown outcome when the native caller cancels after a Team task is saved', async () => {
    const { ctx, lead } = await setup([])
    const controller = new AbortController()
    const callId = ToolCallId('cancel-after-team-save')
    const toolSet = await ctx.tools.resolve({ agent: lead, modelSelection: { provider: 'mock', model: 'mock' }, signal: controller.signal })
    const off = ctx.on('tools/execute', async (exec, next) => {
      const result = await next()
      if (exec.callId === callId && !result.isError) controller.abort()
      return result
    })
    try {
      const subject = 'saved before cancellation'
      const result = await executeModelToolFixture(ctx, {
        callId, name: 'team_task_create', arguments: { subject, description: 'exercise native cancellation' },
        agent: lead, toolSet, signal: controller.signal,
      })
      expect(controller.signal.aborted).toBe(true)
      await using stored = await ctx.sessionPersistence.open(lead.id, 'read')
      const tasks = (await stored.read()).events.filter(event => event.type === 'team/task')
      expect(tasks).toHaveLength(1)
      expect(tasks[0]?.data.task).toMatchObject({ subject, revision: 1 })
      const message = 'Outcome unknown. Check the affected state before retrying.'
      expect(result).toStrictEqual({
        isError: true, error: { message, info: { name: 'HarnessError', code: 'TOOL_EFFECT_OUTCOME_UNKNOWN' } },
        content: [{ type: 'text', text: message }],
      })
    } finally {
      off()
      toolSet.dispose()
    }
  })

  it('reports an unknown outcome when policy hides a saved Team task', async () => {
    const { ctx, lead } = await setup([])
    const off = ctx.on('tools/post-execute', async (exec, _result, next) => exec.name === 'team_task_create'
      ? { kind: 'block', feedback: [{ type: 'text', text: 'private policy feedback' }] } : next())
    try {
      const result = await execute(ctx, lead, 'team_task_create', { subject: 'hidden task', description: 'exercise policy block' })
      await using stored = await ctx.sessionPersistence.open(lead.id, 'read')
      expect((await stored.read()).events.filter(event => event.type === 'team/task')).toHaveLength(1)
      const message = 'Outcome unknown. Check the affected state before retrying.'
      expect(result).toStrictEqual({
        isError: true, error: { message, info: { name: 'HarnessError', code: 'TOOL_EFFECT_OUTCOME_UNKNOWN' } },
        content: [{ type: 'text', text: message }],
      })
    } finally {
      off()
    }
  })

  it('joins an in-flight Team task save at plugin disposal and reports it unknown', async () => {
    const { ctx, lead, fiber } = await setup([])
    const entered = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    const flush = ctx.sessions.flush.bind(ctx.sessions)
    vi.spyOn(ctx.sessions, 'flush').mockImplementationOnce(async (session) => {
      entered.resolve(undefined)
      await release.promise
      return await flush(session)
    })
    let disposed = false
    let creating: Promise<Awaited<ReturnType<typeof execute>>> | undefined
    try {
      creating = execute(ctx, lead, 'team_task_create', { subject: 'disposed mid-save', description: 'exercise owner disposal' })
      await entered.promise
      const disposing = fiber.dispose().then(() => { disposed = true })
      await new Promise<void>((resolve) => { setTimeout(resolve, 20) })
      expect(disposed).toBe(false)
      release.resolve(undefined)
      const result = await creating
      await disposing
      const message = 'Outcome unknown. Check the affected state before retrying.'
      expect(result).toStrictEqual({
        isError: true, error: { message, info: { name: 'HarnessError', code: 'TOOL_EFFECT_OUTCOME_UNKNOWN' } },
        content: [{ type: 'text', text: message }],
      })
      await using stored = await ctx.sessionPersistence.open(lead.id, 'read')
      expect((await stored.read()).events.filter(event => event.type === 'team/task')).toHaveLength(1)
      expect(disposed).toBe(true)
    } finally {
      release.resolve(undefined)
      await Promise.allSettled([creating])
    }
  })

  it('lists queued goals with user priorities but keeps retry ids private', async () => {
    const { ctx, lead } = await setup([])
    for (const priority of ['low', 'high'] as const) {
      await ctx.agentTeams.enqueueTask(lead, {
        operationId: TeamOperationId('hidden-' + priority), subject: priority, description: 'Verify', priority,
      })
    }
    const result = text(await execute(ctx, lead, 'team_task_list', { ready: true }))
    expect(JSON.parse(result)).toMatchObject({ tasks: [
      { subject: 'high', description: 'Verify', priority: 'high' },
      { subject: 'low', description: 'Verify', priority: 'low' },
    ] })
    expect(result).not.toContain('hidden-')
  })

  it('accepts and reports task owners by agent name', async () => {
    const { ctx, lead } = await setup(['hang'])
    const childActivation = await spawn(ctx, lead, 'worker', 'stay running')
    await waitRunning(ctx, childActivation.childId)
    const task = await ctx.agentTeams.createTask(lead, { subject: 'work', description: 'assign by name' })
    const reassigned = await execute(ctx, lead, 'team_task_update', {
      task_id: task.id, expected_revision: task.revision, action: 'reassign', owner: childActivation.name,
    })
    expect(JSON.parse(text(reassigned))).toMatchObject({ owner: 'agent-1' })
    expect(JSON.parse(text(reassigned))).not.toHaveProperty('ownerId')
    expect(ctx.agentTeams.getTask(lead, task.id)).toMatchObject({ ownerId: childActivation.childId, ownerName: 'agent-1' })
    expect(JSON.parse(text(reassigned))).not.toHaveProperty('ownerName')
    expect(JSON.parse(text(await execute(ctx, lead, 'team_task_list', { owner: 'agent-1' }))))
      .toMatchObject({ tasks: [{ id: task.id, owner: 'agent-1' }] })
    expect(JSON.parse(text(await execute(ctx, lead, 'team_task_list', { owner: 'lead' })))).toEqual({ tasks: [] })
    expect(JSON.parse(text(await execute(ctx, lead, 'team_task_get', { task_id: task.id })))).toMatchObject({ owner: 'agent-1' })
    await childActivation.dispose()
    await waitNoAgent(ctx, childActivation.childId)
  })

  it('keeps Team tools local when an external activation starts and settles', async () => {
    const { ctx, lead } = await setup([])
    const externalId = SessionId('team-external-result')
    ctx.effect(() => ctx.subagents.registerProvider({
      name: 'external-team-fixture', inheritsParentContext: false, capabilities: NO_START_CAPABILITIES,
      start: async () => ({
        id: externalId,
        result: Promise.resolve({ output: [{ type: 'text', text: 'External result' }], stopReason: 'completed' }),
        dispose: async () => {},
      }),
    }))
    const activation = await ctx.subagents.startActivation({
      parent: lead, provider: 'external-team-fixture', label: 'Remote inspection',
      prompt: [{ type: 'text', text: 'Inspect remotely' }],
      delivery: 'caller', signal: SIGNAL,
    })
    try {
      expect(await activation.result).toMatchObject({ stopReason: 'completed' })
      expect(ctx.agents.get(externalId)).toBeUndefined()
      expect(await execute(ctx, lead, 'team_task_list', {})).toMatchObject({ isError: false })
    } finally {
      await activation.dispose()
    }
  })

  it('adds task tools and policy alongside shared subagent identity', async () => {
    const { ctx, lead } = await setup(['hang', 'hang'])
    const leadAssembly = await assembly(ctx, lead)
    expect(teamTools(leadAssembly)).toEqual(TEAM_TOOLS)
    const teamTool = (name: string) => ctx.tools.get(name, scopeOf(lead.ctx))
    expect(teamTool('team_task_get')?.isConcurrencySafe?.({ task_id: '1' })).toBe(true)
    expect(teamTool('team_task_list')?.isConcurrencySafe?.({})).toBe(true)
    for (const name of ['team_task_create', 'team_task_update']) {
      expect(teamTool(name)).toBeDefined()
      expect(teamTool(name)).not.toHaveProperty('isConcurrencySafe')
    }
    const leadPrompt = renderPrompt(leadAssembly)
    expect(leadPrompt).toContain('Agent Teams is available in this session')
    expect(leadPrompt).toContain('Task readiness never starts an owner')
    expect(leadPrompt).toContain('Task changes do not end wait_agent calls')
    expect(renderContextSnapshot(leadAssembly)).toContain(leadIdentity(lead))
    expect((await ctx.systemPrompt.assemble()).contexts.some(context => context.name === 'team:identity')).toBe(false)
    expect(leadAssembly.tools.map(schema => schema.name)).not.toContain('spawn_teammate')
    // Messaging, listing, and interruption stay the global subagent controls.
    for (const name of ['send_message', 'list_agents', 'interrupt_agent', 'wait_agent']) {
      expect(ctx.tools.get(name, scopeOf(lead.ctx))).toBe(ctx.tools.get(name))
    }

    const namedActivation = await spawn(ctx, lead, 'reviewer', 'stay available')
    const namedId = namedActivation.childId
    const unnamedActivation = await spawn(ctx, lead, undefined, 'stay available too')
    const unnamedId = unnamedActivation.childId
    for (const activation of [namedActivation, unnamedActivation]) {
      const child = await waitRunning(ctx, activation.childId)
      const childAssembly = await assembly(ctx, child)
      expect(teamTools(childAssembly)).toEqual(TEAM_TOOLS)
      expect(renderPrompt(childAssembly)).toBe(leadPrompt)
      expect(renderContextSnapshot(childAssembly)).toContain(agentIdentity(activation.name))
      expect(ctx.tools.get('send_message', scopeOf(child.ctx))).toBe(ctx.tools.get('send_message'))
    }
    await namedActivation.dispose()
    await unnamedActivation.dispose()
    await Promise.all([waitNoAgent(ctx, namedId), waitNoAgent(ctx, unnamedId)])
  })

  it.each([
    ['spawn', undefined], ['fork', undefined], ['fork', 'in-history'],
  ] as const)('records %s teammate identity with update mode %s and keeps the wire prefix', async (provider, systemPromptUpdate) => {
    const { ctx, lead, adapter } = await setup([textResponse('parent answer'), textResponse('child answer')])
    if (systemPromptUpdate !== undefined) adapter.systemPromptUpdate = systemPromptUpdate
    await runTurn(lead, 'Parent task')
    const parentRequest = serializeRequest(adapter.requests[0]!)
    const parentHistory = structuredClone(lead.session.deriveMessages())
    const childActivation = await spawn(ctx, lead, 'reviewer', 'Review the work', provider)
    const childId = childActivation.childId
    await waitNoAgent(ctx, childId)
    const childRequest = serializeRequest(adapter.requests[1]!)
    expect(childRequest.tools).toEqual(parentRequest.tools)
    expect(childRequest.system).toEqual(parentRequest.system)
    if (provider === 'fork') {
      expect(childRequest.messages.slice(0, parentRequest.messages.length)).toEqual(parentRequest.messages)
      expect(adapter.requests[1]!.messages.slice(0, parentHistory.length)).toEqual(parentHistory)
    } else {
      expect(JSON.stringify(childRequest.messages)).not.toContain('Parent task')
    }
    expect(runtimeContextText(adapter.requests[1]!)).toContain(agentIdentity('agent-1'))
  })

  it('reuses the inherited Lead identity in an ordinary fork', async () => {
    const { ctx, lead, adapter } = await setup([textResponse('parent answer'), textResponse('fork answer')])
    await runTurn(lead, 'Parent task')
    const seed = lead.session.snapshotEvents()
    const handle = await ctx.agents.create({
      sessionId: SessionId('ordinary-team-fork'),
      seed,
      inheritedEventCount: SessionLogOffset(seed.length),
      meta: { parentSession: lead.id, isSeeded: true },
      agentOptions: { provider: 'mock', model: 'mock' },
      signal: SIGNAL,
    })
    expect(ctx.agentTeams.isEnabled(handle.agent)).toBe(false)
    await ctx.agentTeams.setEnabled(handle.agent, true)
    await runTurn(handle.agent, 'Continue independently')
    const parentRequest = serializeRequest(adapter.requests[0]!)
    const childRequest = serializeRequest(adapter.requests[1]!)
    expect(childRequest.tools).toEqual(parentRequest.tools)
    expect(childRequest.messages.slice(0, parentRequest.messages.length)).toEqual(parentRequest.messages)
    expect(childRequest.messages.at(-1)?.content).toContainEqual({ type: 'text', text: 'Continue independently' })
    expect(runtimeContextText(adapter.requests[1]!)).toContain(leadIdentity(handle.agent))
    expect(handle.agent.session.snapshotEvents().slice(seed.length).filter(event =>
      event.type === 'user/message' && event.data.source.kind === 'runtime-context')).toHaveLength(0)
    expect(handle.agent.session.snapshotEvents().slice(0, seed.length)).toEqual(seed)
    expect(ctx.subagents.rootOf(handle.agent)).toBe(handle.agent)
    await handle.dispose()
  })

  it('identifies nested descendants with the tree root rather than their direct parent', async () => {
    const { ctx, lead } = await setup([])
    const child = await ctx.agents.create({
      sessionId: SessionId('identity-child'),
      meta: { parentSession: lead.id, origin: 'subagent' },
      setup: (_ctx, agent) => { bindSubagentActivation(ctx, agent, lead) },
    })
    const nested = await ctx.agents.create({
      sessionId: SessionId('identity-nested'),
      meta: { parentSession: child.agent.id, origin: 'subagent' },
      setup: (_ctx, agent) => { bindSubagentActivation(ctx, agent, lead, [lead.id, child.agent.id]) },
    })
    expect(renderContextSnapshot(await assembly(ctx, nested.agent))).toContain(agentIdentity(nested.agent.id, child.agent.id))
    expect(renderContextSnapshot(await assembly(ctx, nested.agent))).not.toContain(`The root agent of your collaboration tree is ${JSON.stringify(child.agent.id)}.`)
  })

  it.each([undefined, 'in-history'] as const)('appends current Lead identity to a teammate fork with update mode %s', async (systemPromptUpdate) => {
    const { ctx, lead, adapter } = await setup([textResponse('review done'), textResponse('lead notified'), textResponse('fork answer')])
    if (systemPromptUpdate !== undefined) adapter.systemPromptUpdate = systemPromptUpdate
    const teammateActivation = await spawn(ctx, lead, 'reviewer', 'Review the work')
    const teammateId = teammateActivation.childId
    await waitNoAgent(ctx, teammateId)
    await using persisted = await ctx.sessionPersistence.open(teammateId, 'read')
    const { events: seed } = await persisted.read()
    const handle = await ctx.agents.create({
      sessionId: SessionId('fork-from-teammate'),
      seed,
      inheritedEventCount: SessionLogOffset(seed.length),
      meta: { parentSession: teammateId, isSeeded: true },
      agentOptions: { provider: 'mock', model: 'mock' },
      signal: SIGNAL,
    })
    try {
      await ctx.agentTeams.setEnabled(handle.agent, true)
      const inheritedHistory = structuredClone(handle.agent.session.deriveMessages())
      await runTurn(handle.agent, 'Continue independently')
      const original = serializeRequest(adapter.requests.find(request => request.sessionId === teammateId)!)
      const forkRequest = adapter.requests.find(request => request.sessionId === handle.agent.id)!
      const fork = serializeRequest(forkRequest)
      expect(fork.tools).toEqual(original.tools)
      expect(fork.messages.slice(0, original.messages.length)).toEqual(original.messages)
      expect(forkRequest.messages.slice(0, inheritedHistory.length)).toEqual(inheritedHistory)
      expect(runtimeContextText(forkRequest)).toContain(leadIdentity(handle.agent))
      expect(handle.agent.session.snapshotEvents().slice(0, seed.length)).toEqual(seed)
    } finally {
      await handle.dispose()
    }
  })

  it('restores compacted identity and does not repeat an unchanged retained snapshot', async () => {
    const { ctx, lead, adapter } = await setup([
      toolCallResponse('first-list', 'team_task_list', {}),
      toolCallResponse('second-list', 'team_task_list', {}),
      textResponse('done'),
    ])
    ctx.on('agent/pre-step', async ({ agent, step }, next) => {
      if (step === 3) {
        const identity = agent.session.snapshotEvents().find(event => event.type === 'user/message'
          && event.data.source.kind === 'runtime-context')
        if (identity === undefined) throw new Error('expected teammate runtime context')
        agent.session.append('user/message', createUserMessage({
          content: [{ type: 'text', text: 'Compacted earlier context.' }],
          source: { kind: 'test-compaction' },
        }), {
          surfaceOp: { op: 'replace', startSeq: identity.seq, endSeq: identity.seq },
          sourceEventSeqs: [identity.seq],
        })
      }
      return next()
    })
    const childActivation = await spawn(ctx, lead, 'reviewer', 'Review the work')
    const childId = childActivation.childId
    await waitNoAgent(ctx, childId)
    for (const request of adapter.requests.filter(request => request.sessionId === childId)) {
      const snapshots = request.messages.filter(message => message.source?.kind === 'runtime-context')
      expect(snapshots).toHaveLength(1)
      expect(runtimeContextText(request)).toContain(agentIdentity('agent-1'))
    }
    await using persisted = await ctx.sessionPersistence.open(childId, 'read')
    const { events } = await persisted.read()
    expect(events.filter(event => event.type === 'user/message'
      && event.data.source.kind === 'runtime-context')).toHaveLength(2)
  })

  it('keeps required agent identities when optional runtime context is suppressed', async () => {
    const { ctx, lead, adapter } = await setup([textResponse('worker done')])
    ctx.systemPrompt.suppressRuntimeContext()
    const childActivation = await spawn(ctx, lead, 'reviewer', 'Review the work')
    const childId = childActivation.childId
    await waitNoAgent(ctx, childId)
    expect(renderContextSnapshot(await assembly(ctx, lead))).toContain(leadIdentity(lead))
    expect(runtimeContextText(adapter.requests[0]!)).toContain(agentIdentity('agent-1'))
  })

  it('keeps ordinary inbox waiting when the task plugin unloads', async () => {
    const { ctx, lead, fiber } = await setup([])
    await fiber.dispose()
    lead.inject(createUserMessage({ content: [{ type: 'text', text: 'pending input' }], source: { kind: 'user' } }))
    const result = await execute(ctx, lead, 'wait_agent', {})
    expect(result.isError).toBe(false)
    expect(JSON.parse(text(result))).toEqual({ timedOut: false })
    expect(lead.inbox.nextStep).toHaveLength(1)
  })

  it('publishes a plan through the Lead tool and keeps the message identity on the Host', async () => {
    const { ctx, lead } = await setup(['hang'])
    const message = createUserMessage({ content: [{ type: 'text', text: 'Prepare the report' }], source: { kind: 'user' } })
    lead.session.append('user/message', message, { surfaceOp: 'append' })
    const child = await waitRunning(ctx, (await spawn(ctx, lead, 'plan-worker', 'wait')).childId)
    const request = {
      request: 'Prepare the report', goal: 'Ship the report', criteria: 'The owner accepts the report',
      steps: [
        { key: 'draft', subject: 'Draft the report', description: 'The draft is reviewed' },
        { key: 'ship', subject: 'Ship the report', description: 'The owner accepted the report', depends_on: ['draft'], write_scopes: ['src/report'] },
      ],
    }
    expect(await execute(ctx, child, 'team_plan_publish', request)).toMatchObject({
      isError: true, error: { info: { code: 'TEAM_LEAD_REQUIRED' } },
    })
    const published = JSON.parse(text(await execute(ctx, lead, 'team_plan_publish', request))) as {
      id: string
      request: string
      completed: number
      tasks: Array<{ id: string; planId: string; blockedBy: string[]; ready: boolean; writeScopes: string[] }>
    }
    expect(published).toMatchObject({ id: 'plan-1', request: 'Prepare the report', completed: 0 })
    expect(published).not.toHaveProperty('sourceMessageId')
    expect(published.tasks.map((task: { id: string; planId: string; blockedBy: string[]; ready: boolean; writeScopes: string[] }) =>
      [task.id, task.planId, task.blockedBy, task.ready, task.writeScopes])).toEqual([
      ['task-1', 'plan-1', [], true, []], ['task-2', 'plan-1', ['task-1'], false, ['src/report']],
    ])
    expect(ctx.agentTeams.listTasks(lead).map(task => task.id)).toEqual(published.tasks.map(task => task.id))
    // The repeat returns the first plan and appends no second event.
    expect(JSON.parse(text(await execute(ctx, lead, 'team_plan_publish', { ...request, steps: [request.steps[0]] })))).toEqual(published)
    expect(JSON.parse(text(await execute(ctx, lead, 'team_plan_publish', {
      ...request, repeat: 'existing', steps: [request.steps[0]],
    })))).toEqual(published)
    expect(lead.session.ownEvents().filter(event => event.type === 'team/plan')).toHaveLength(1)
  })

  it('adapts task CAS operations and waits to canonical JSON', async () => {
    const { ctx, lead } = await setup(['hang'])
    const childActivation = await spawn(ctx, lead, 'json-worker', 'wait')
    const childId = childActivation.childId
    const child = await waitRunning(ctx, childId)

    const created = await execute(ctx, lead, 'team_task_create', {
      subject: 'tool task',
      description: 'created through tool',
      blocked_by: [],
      write_scopes: ['src/team'],
    })
    // Every Team result reaches the model as compact JSON: indentation would
    // spend tokens on every task and wait result without adding meaning.
    expect(text(created)).toBe(JSON.stringify(JSON.parse(text(created))))
    const task = JSON.parse(text(created)) as { id: string; revision: number }
    const listed = await execute(ctx, child, 'team_task_list', { ready: true, limit: 1 })
    expect(JSON.parse(text(listed))).toMatchObject({ tasks: [{ id: task.id, ready: true }] })
    const read = await execute(ctx, child, 'team_task_get', { task_id: task.id })
    expect(JSON.parse(text(read))).toMatchObject({ id: task.id, revision: 1 })
    const claimed = await execute(ctx, child, 'team_task_update', {
      task_id: task.id,
      expected_revision: task.revision,
      action: 'claim',
    })
    expect(JSON.parse(text(claimed))).toMatchObject({ status: 'in_progress', owner: 'agent-1' })
    const stale = await execute(ctx, lead, 'team_task_update', {
      task_id: task.id,
      expected_revision: task.revision,
      action: 'delete',
    })
    expect(stale.isError).toBe(true)
    expect(text(stale)).toContain('stale team task')

    lead.inbox.clear()
    const { result: wait } = await startWait(ctx, lead)
    let returned = false
    void wait.then(() => { returned = true })
    const completed = await execute(ctx, child, 'team_task_update', {
      task_id: task.id, expected_revision: 2, action: 'complete',
    })
    expect(completed.isError).toBe(false)
    expect(returned).toBe(false)
    expect(lead.inbox.nextStep).toHaveLength(0)
    lead.inject(createUserMessage({ content: [{ type: 'text', text: 'task is ready' }], source: { kind: 'user' } }))
    expect(JSON.parse(text(await wait))).toEqual({ timedOut: false })

    await childActivation.dispose()
    await waitNoAgent(ctx, childId)
  })

  it('adapts optional task filters, mutations, pagination, and default waiting', async () => {
    const { ctx, lead } = await setup(['hang'])
    const childActivation = await spawn(ctx, lead, 'fork-worker', 'stay active', 'fork')
    const childId = childActivation.childId
    await waitRunning(ctx, childId)

    const firstResult = await execute(ctx, lead, 'team_task_create', {
      subject: 'first', description: 'first task',
    })
    const secondResult = await execute(ctx, lead, 'team_task_create', {
      subject: 'second', description: 'second task',
    })
    const first = JSON.parse(text(firstResult)) as { id: string; revision: number }
    const second = JSON.parse(text(secondResult)) as { id: string; revision: number }
    const claimed = await execute(ctx, lead, 'team_task_update', {
      task_id: first.id, expected_revision: first.revision, action: 'claim',
    })
    const claim = JSON.parse(text(claimed)) as { revision: number }

    expect(JSON.parse(text(await execute(ctx, lead, 'team_task_list', {
      status: 'in_progress', owner: lead.id, cursor: 0, limit: 1,
    })))).toMatchObject({ tasks: [{ id: first.id }] })
    expect(JSON.parse(text(await execute(ctx, lead, 'team_task_list', {
      unowned: true, limit: 1,
    })))).toMatchObject({ tasks: [{ id: second.id }] })
    expect(JSON.parse(text(await execute(ctx, lead, 'team_task_list', {
      cursor: 0, limit: 1,
    })))).toMatchObject({ nextCursor: 1 })
    expect(JSON.parse(text(await execute(ctx, lead, 'team_task_list', {
      cursor: 1,
    })))).not.toHaveProperty('nextCursor')
    expect((await execute(ctx, lead, 'team_task_list', { cursor: -1 })).isError).toBe(true)
    expect((await execute(ctx, lead, 'team_task_list', { limit: 101 })).isError).toBe(true)

    const edited = await execute(ctx, lead, 'team_task_update', {
      task_id: first.id,
      expected_revision: claim.revision,
      action: 'edit',
      subject: 'edited',
      description: 'edited description',
      write_scopes: ['src/team'],
    })
    const edit = JSON.parse(text(edited)) as { revision: number }
    const dependencies = await execute(ctx, lead, 'team_task_update', {
      task_id: first.id,
      expected_revision: edit.revision,
      action: 'set_dependencies',
      blocked_by: [second.id],
    })
    expect(dependencies.isError).toBe(false)
    const dependency = JSON.parse(text(dependencies)) as { revision: number }
    expect((await execute(ctx, lead, 'team_task_update', {
      task_id: first.id,
      expected_revision: dependency.revision,
      action: 'reassign',
      owner: childId,
    })).isError).toBe(true)

    const child = ctx.agents.get(childId)!
    child.inbox.clear()
    const { result: wait } = await startWait(ctx, child)
    let returned = false
    void wait.then(() => { returned = true })
    const created = await execute(ctx, lead, 'team_task_create', { subject: 'queued work', description: 'await explicit assignment' })
    expect(created.isError).toBe(false)
    expect(returned).toBe(false)
    expect(child.inbox.nextStep).toHaveLength(0)
    child.inject(createUserMessage({ content: [{ type: 'text', text: 'read the task board' }], source: { kind: 'user' } }))
    expect(JSON.parse(text(await wait))).toEqual({ timedOut: false })

    await childActivation.dispose()
    await waitNoAgent(ctx, childId)
  })

  it('distinguishes an agent named unowned from tasks without an owner', async () => {
    const { ctx, lead } = await setup(['hang'])
    const child = await ctx.subagents.startActivation({
      provider: 'spawn', name: 'unowned', label: 'Worker', parent: lead,
      prompt: [{ type: 'text', text: 'wait' }], signal: SIGNAL, delivery: 'caller',
    })
    await waitRunning(ctx, child.childId)
    const assigned = await ctx.agentTeams.createTask(lead, { subject: 'Assigned', description: 'Owned work' })
    const pending = await ctx.agentTeams.createTask(lead, { subject: 'Pending', description: 'Unowned work' })
    const result = await execute(ctx, lead, 'team_task_update', {
      task_id: assigned.id, expected_revision: assigned.revision, action: 'reassign', owner: 'unowned',
    })
    expect(result.isError, text(result)).toBe(false)
    expect(JSON.parse(text(await execute(ctx, lead, 'team_task_list', { owner: 'unowned' })))).toMatchObject({ tasks: [{ id: assigned.id }] })
    expect(JSON.parse(text(await execute(ctx, lead, 'team_task_list', { unowned: true })))).toMatchObject({ tasks: [{ id: pending.id }] })
    expect(JSON.parse(text(await execute(ctx, lead, 'team_task_list', { unowned: false })))).toMatchObject({ tasks: [{ id: assigned.id }] })
    expect((await execute(ctx, lead, 'team_task_list', { owner: 'unowned', unowned: true })).isError).toBe(true)
    await child.dispose()
  })

  it('offers a protected local commit only to the assigned engineer with a verified checkout', async () => {
    const { ctx, lead } = await setup([])
    const { agent } = await ctx.agents.create({
      sessionId: SessionId('private-writer'),
      meta: { parentSession: lead.id, origin: 'subagent', agentPreset: 'teamwork-engineer' },
      setup: (_ctx, child) => { bindSubagentActivation(ctx, child, lead) },
    })
    const names = async (caller = agent) => (await assembly(ctx, caller)).tools.map(tool => tool.name)
    const initial = await names()
    expect(initial).not.toContain('team_task_commit')
    const created = await ctx.agentTeams.createTask(lead, { subject: 'Edit', description: 'Fix', writeScopes: ['src'] })
    const { ready: _ready, writeScopeWarnings: _warnings, ...saved } = created
    lead.session.append('team/task', {
      version: 2, teamId: TeamId(lead.id),
      task: { ...saved, revision: 2, status: 'in_progress', ownerId: agent.id, ownerName: 'engineer' },
    })
    expect(await names()).toEqual(initial)
    const baseSha = 'a'.repeat(40)
    const headSha = 'b'.repeat(40)
    const worktree = {
      taskId: created.id, taskRevision: 2, ownerId: agent.id, repository: '/private-repo', path: '/private-repo/.git/checkout',
      baseSha, headSha: baseSha, branch: 'codex/team-' + 'b'.repeat(32),
    }
    lead.session.append('team/worktree', { version: 1, teamId: TeamId(lead.id), worktree })
    expect((await names()).sort()).toEqual([...initial, 'team_task_commit'].sort())
    expect(await names(lead)).not.toContain('team_task_commit')
    const current = ctx.agentTeams.getTask(lead, created.id)
    const commit = vi.spyOn(ctx.agentTeams, 'commitTask').mockResolvedValue({
      ...current, revision: 3, worktree: { ...worktree, taskRevision: 3, headSha },
      pull: { taskId: created.id, taskRevision: 3, headSha, repository: 'owner/private-repo', base: 'main', phase: 'creating' },
    })
    const args = { task_id: created.id, expected_revision: 2, expected_sha: baseSha, files: ['src/index.ts'], message: 'fix: parser' }
    expect(await execute(ctx, lead, 'team_task_commit', args)).toMatchObject({ isError: true })
    expect(commit).not.toHaveBeenCalled()
    const result = await execute(ctx, agent, 'team_task_commit', args)
    expect(commit).toHaveBeenCalledWith(agent, {
      taskId: created.id, expectedRevision: 2, expectedSha: baseSha, files: args.files, message: args.message,
    }, expect.any(AbortSignal), expect.anything())
    expect(JSON.parse(text(result))).toMatchObject({ revision: 3, headSha, owner: 'engineer' })
    expect(text(result)).not.toMatch(/worktree|private-repo|private-writer/u)
    vi.spyOn(ctx.agentTeams, 'listTasks').mockReturnValue([{ ...current, worktree: { ...worktree, commitPendingSha: headSha } }])
    expect(await names()).toEqual(initial)
    expect(text(await execute(ctx, agent, 'team_task_list', {}))).toContain(headSha)
  })

  it('keeps Host checkout paths and writer identifiers out of shared task results', async () => {
    const { ctx, lead } = await setup([])
    const created = await ctx.agentTeams.createTask(lead, { subject: 'Edit', description: 'Fix', writeScopes: ['src'] })
    const { ready: _ready, writeScopeWarnings: _warnings, ...saved } = created
    const ownerId = SessionId('private-writer')
    lead.session.append('team/task', {
      version: 2, teamId: TeamId(lead.id),
      task: { ...saved, revision: 2, status: 'in_progress', ownerId, ownerName: 'engineer' },
    })
    lead.session.append('team/worktree', {
      version: 1, teamId: TeamId(lead.id),
      worktree: {
        taskId: created.id, taskRevision: 2, ownerId, repository: '/private-repo', path: '/private-repo/.git/checkout',
        baseSha: 'a'.repeat(40), headSha: 'a'.repeat(40), branch: 'codex/team-' + 'b'.repeat(32),
      },
    })
    expect(ctx.agentTeams.getTask(lead, created.id).worktree?.ownerId).toBe(ownerId)
    for (const result of [
      await execute(ctx, lead, 'team_task_get', { task_id: created.id }),
      await execute(ctx, lead, 'team_task_list', {}),
      await execute(ctx, lead, 'team_task_update', { task_id: created.id, expected_revision: 2, action: 'edit', subject: 'New' }),
    ]) {
      expect(text(result)).toContain('engineer')
      expect(text(result)).toContain('a'.repeat(40))
      expect(text(result)).not.toMatch(/worktree|private-repo|private-writer/u)
    }
  })

  it('reads and edits saved owner names without traversing descendant Sessions', async () => {
    const { ctx, lead } = await setup([])
    const created = await ctx.agentTeams.createTask(lead, { subject: 'Review', description: 'Saved ownership' })
    const { ready: _ready, writeScopeWarnings: _warnings, ...saved } = created
    lead.session.append('team/task', {
      version: 2, teamId: TeamId(lead.id),
      task: { ...saved, revision: 2, ownerId: SessionId('cold-worker'), ownerName: 'reviewer/checker' },
    })
    const lookup = vi.spyOn(ctx.subagents, 'listDescendants').mockRejectedValue(new Error('catalog unavailable'))
    expect(JSON.parse(text(await execute(ctx, lead, 'team_task_get', { task_id: created.id })))).toMatchObject({ owner: 'reviewer/checker' })
    expect(JSON.parse(text(await execute(ctx, lead, 'team_task_list', {})))).toMatchObject({ tasks: [{ owner: 'reviewer/checker' }] })
    const edited = await execute(ctx, lead, 'team_task_update', {
      task_id: created.id, expected_revision: 2, action: 'edit', subject: 'Edited',
    })
    expect(edited.isError, text(edited)).toBe(false)
    expect(JSON.parse(text(edited))).toMatchObject({ subject: 'Edited', owner: 'reviewer/checker' })
    expect(lookup).not.toHaveBeenCalled()
  })

  it('names a historical task owner by its Session id', async () => {
    const { ctx, lead } = await setup([])
    const task = await ctx.agentTeams.createTask(lead, { subject: 'Review', description: 'Read old ownership' })
    const { ready: _ready, writeScopeWarnings: _warnings, ...saved } = task
    lead.session.append('team/task', {
      version: 2, teamId: TeamId(lead.id),
      task: { ...saved, revision: 2, ownerId: SessionId('missing-worker') },
    })
    expect(JSON.parse(text(await execute(ctx, lead, 'team_task_get', { task_id: task.id }))))
      .toMatchObject({ owner: 'missing-worker' })
  })

  it('edits a task whose historical owner is outside the readable catalogs', async () => {
    const { ctx, lead } = await setup([])
    const created = await ctx.agentTeams.createTask(lead, { subject: 'Review', description: 'Read old ownership' })
    const { ready: _ready, writeScopeWarnings: _warnings, ...saved } = created
    lead.session.append('team/task', {
      version: 2, teamId: TeamId(lead.id),
      task: { ...saved, revision: 2, ownerId: SessionId('unobserved-worker') },
    })
    lead.session.append('subagent/catalog', {
      version: 0, childId: SessionId('unreadable-branch'), childCreatedAt: 1,
      mode: 'continuable', label: 'Historical branch',
    })
    const task = ctx.agentTeams.getTask(lead, created.id)
    const result = await execute(ctx, lead, 'team_task_update', {
      task_id: task.id, expected_revision: task.revision, action: 'edit', subject: 'Edited',
    })
    expect(result.isError).toBe(false)
    expect(JSON.parse(text(result))).toMatchObject({ subject: 'Edited', owner: 'unobserved-worker' })
    expect(ctx.agentTeams.getTask(lead, task.id)).toMatchObject({ subject: 'Edited', revision: task.revision + 1 })
    expect(lead.session.ownEvents().filter(event => event.type === 'team/task')).toHaveLength(3)
  })

  it.each([false, true])('rejects historical roster assignments without a readable continuable target (cataloged: %s)', async (cataloged) => {
    const { ctx, lead } = await setup([])
    const id = SessionId('historical-worker')
    for (const phase of ['provisioning', 'active'] as const) lead.session.append('team/member', {
      version: 2, teamId: TeamId(lead.id),
      member: { id, name: 'old-name', description: 'historical member', provider: 'spawn', context: 'fresh', phase },
    })
    if (cataloged) lead.session.append('subagent/catalog', { version: 0, childId: id, childCreatedAt: 1, mode: 'continuable', label: 'Old child' })
    const created = await ctx.agentTeams.createTask(lead, { subject: 'Review', description: 'Review history' })
    expect((await execute(ctx, lead, 'team_task_update', {
      task_id: created.id, expected_revision: created.revision, action: 'reassign',
      owner: id,
    })).isError).toBe(true)
    expect((await execute(ctx, lead, 'send_message', { agent: id, message: 'hello' })).isError).toBe(true)
    expect((await execute(ctx, lead, 'team_task_update', {
      task_id: created.id, expected_revision: 2, action: 'reassign', owner: 'missing',
    })).isError).toBe(true)
  })

  it('removes and reinstalls every Team registration across plugin HMR without stopping the child', async () => {
    const { ctx, lead, fiber } = await setup(['hang'])
    const childActivation = await spawn(ctx, lead, 'hmr-worker', 'wait')
    const childId = childActivation.childId
    const child = await waitRunning(ctx, childId)

    await fiber.dispose()
    for (const agent of [lead, child]) {
      const assembled = await assembly(ctx, agent)
      expect(teamTools(assembled)).toEqual([])
      expect(assembled.contexts.some(context => context.name === 'team:identity')).toBe(false)
    }
    expect(ctx.agents.get(childId)).toBe(child)

    const replacement = await ctx.plugin(toolTeam)
    for (const agent of [lead, child]) {
      const assembled = await assembly(ctx, agent)
      expect(teamTools(assembled)).toEqual(TEAM_TOOLS)
      expect(assembled.contexts.filter(context => context.name === 'subagent:identity')).toHaveLength(1)
      expect(renderContextSnapshot(assembled)).toContain(agent === lead ? leadIdentity(lead) : agentIdentity('agent-1'))
    }
    expect(child.status).toBe('running')
    await childActivation.dispose()
    await waitNoAgent(ctx, childId)
    await replacement.dispose()
  })

  it('installs tools once when the plugin activates as Agent creation dispatch begins', async () => {
    const { ctx, lead, fiber } = await setup([])
    await fiber.dispose()
    const id = SessionId('install-during-publication')
    const stop = ctx.on('internal/dispatch', (_type, name) => {
      if (name === 'agent/created' && ctx.agents.get(id) !== undefined) toolTeam.apply(ctx)
    })
    try {
      const child = await ctx.agents.create({
        sessionId: id, agentOptions: { provider: 'mock', model: 'mock' },
        meta: { origin: 'subagent', parentSession: lead.id },
        setup: (_ctx, agent) => { bindSubagentActivation(ctx, agent, lead) },
      })
      expect(teamTools(await assembly(ctx, child.agent))).toEqual(TEAM_TOOLS)
      const created = await execute(ctx, child.agent, 'team_task_create', {
        subject: 'installed once', description: 'created during the publication overlap',
      })
      expect(created.isError).toBe(false)
      expect(JSON.parse(text(created))).toMatchObject({ id: 'task-1', revision: 1 })
      await child.dispose()
    } finally {
      stop()
    }
  })

  it('leaves all current waits pending when tasks change', async () => {
    const { ctx, lead, adapter } = await setup([])
    const child = await ctx.agents.create({
      sessionId: SessionId('waiting-child'), agentOptions: { provider: 'mock', model: 'mock' },
      meta: { origin: 'subagent', parentSession: lead.id },
      setup: (_ctx, agent) => { bindSubagentActivation(ctx, agent, lead) },
    })
    const unrelated = await ctx.agents.create({
      sessionId: SessionId('unrelated-root'), agentOptions: { provider: 'mock', model: 'mock' },
    })
    vi.useFakeTimers()
    const first = await startWait(ctx, lead)
    const second = await startWait(ctx, lead)
    const descendant = await startWait(ctx, child.agent)
    const separate = await startWait(ctx, unrelated.agent)
    const committed = await execute(ctx, lead, 'team_task_create', { subject: 'committed', description: 'persist shared work' })
    expect(committed.isError).toBe(false)
    expect(vi.getTimerCount()).toBe(4)
    for (const agent of [lead, child.agent, unrelated.agent]) {
      expect(agent.inbox.nextStep).toHaveLength(0)
      expect(agent.inbox.nextTurn).toHaveLength(0)
      expect(agent.status).toBe('idle')
    }
    expect(adapter.requests).toHaveLength(0)
    const later = await startWait(ctx, lead)
    await vi.advanceTimersByTimeAsync(10_000)
    for (const result of await Promise.all([first.result, second.result, descendant.result, separate.result, later.result])) {
      expect(result).toMatchObject({ isError: false, value: { timedOut: true } })
    }
    expect(vi.getTimerCount()).toBe(0)
  })

  it('keeps waiting across Team mode changes until its own inbox receives input', async () => {
    const { ctx, lead, adapter } = await setup([])
    vi.useFakeTimers()
    const waiting = await startWait(ctx, lead)
    let returned = false
    void waiting.result.then(() => { returned = true })
    for (const enabled of [false, true]) {
      await ctx.agentTeams.setEnabled(lead, enabled)
      expect(lead.inbox.nextStep).toHaveLength(0)
      expect(lead.inbox.nextTurn).toHaveLength(0)
      expect(lead.status).toBe('idle')
      expect(returned).toBe(false)
    }
    expect(adapter.requests).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(9_999)
    expect(returned).toBe(false)
    lead.inject(createUserMessage({ content: [{ type: 'text', text: 'read the task board' }], source: { kind: 'user' } }))
    expect(await waiting.result).toMatchObject({ isError: false, value: { timedOut: false } })
  })

  it('keeps waiting across successful and failed task flushes', async () => {
    const { ctx, lead } = await setup([])
    vi.useFakeTimers()
    const flush = ctx.sessions.flush.bind(ctx.sessions)
    const entered = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    vi.spyOn(ctx.sessions, 'flush').mockImplementationOnce(async (session) => {
      entered.resolve(undefined)
      await release.promise
      return await flush(session)
    })
    const waiting = await startWait(ctx, lead)
    let returned = false
    void waiting.result.then(() => { returned = true })
    const creating = execute(ctx, lead, 'team_task_create', { subject: 'committed', description: 'wait for flush' })
    try {
      await entered.promise
      await vi.advanceTimersByTimeAsync(9_999)
      expect(returned).toBe(false)
    } finally {
      release.resolve(undefined)
      expect((await creating).isError).toBe(false)
    }
    await vi.advanceTimersByTimeAsync(1)
    expect(await waiting.result).toMatchObject({ isError: false, value: { timedOut: true } })
    const afterCommit = await startWait(ctx, lead)
    vi.spyOn(ctx.sessions, 'flush').mockRejectedValueOnce(new Error('storage unavailable'))
    const failed = await execute(ctx, lead, 'team_task_create', { subject: 'failed', description: 'flush fails' })
    expect(failed.isError).toBe(true)
    expect(text(failed)).toContain('task "task-2" revision 1 is visible, but persistence was not confirmed')
    expect(text(failed)).toContain('read the task before retrying')
    expect(ctx.agentTeams.listTasks(lead).map(task => task.subject)).toEqual(['committed', 'failed'])
    await vi.advanceTimersByTimeAsync(10_000)
    expect(await afterCommit.result).toMatchObject({ isError: false, value: { timedOut: true } })
  })

  it('rolls back plugin registrations after a global tool collision', async () => {
    const { ctx, lead, fiber } = await setup([])
    await fiber.dispose()
    ctx.tools.register(defineContentToolFixture({
      name: 'team_task_create',
      description: 'intentional collision',
      parameters: {},
      async execute() { return [{ type: 'text', text: 'collision' }] },
    }))

    await expect(ctx.plugin(toolTeam)).rejects.toThrow(/already registered/u)
    const assembled = await assembly(ctx, lead)
    expect(teamTools(assembled)).toEqual(['team_task_create'])
    expect(assembled.contexts.some(context => context.name === 'team:identity')).toBe(false)
  })

  it('applies directly without configuration and rejects removed configuration keys', async () => {
    const { ctx, lead, fiber } = await setup([])
    await fiber.dispose()
    for (const key of ['interrupt', 'freshProvider', 'forkProvider']) {
      expect(() => { toolTeam.apply(ctx, { [key]: 'x' }) }).toThrow(`${key} is no longer supported`)
    }
    toolTeam.apply(ctx)
    expect(teamTools(await assembly(ctx, lead))).toEqual(TEAM_TOOLS)
  })

  it('switches tools and guidance for one tree while preserving tasks and ordinary subagents', async () => {
    const { ctx, lead } = await setup(['hang'], false)
    const other = await ctx.agents.create({ sessionId: SessionId('other-root'), agentOptions: { provider: 'mock', model: 'mock' } })
    const child = await waitRunning(ctx, (await spawn(ctx, lead, 'ordinary-child', 'work')).childId)
    for (const agent of [lead, child, other.agent]) expect(teamTools(await assembly(ctx, agent))).toEqual([])
    await ctx.agentTeams.setEnabled(lead, true)
    for (const agent of [lead, child]) expect(teamTools(await assembly(ctx, agent))).toEqual(TEAM_TOOLS)
    expect(teamTools(await assembly(ctx, other.agent))).toEqual([])
    const task = await ctx.agentTeams.createTask(child, { subject: 'shared', description: 'retained' })
    await ctx.agentTeams.setEnabled(lead, false)
    for (const agent of [lead, child]) {
      const built = await assembly(ctx, agent)
      expect(teamTools(built)).toEqual([])
      expect(renderPrompt(built)).not.toContain('Agent Teams is available')
    }
    expect(ctx.agents.get(child.id)).toBe(child)
    expect(() => ctx.agentTeams.listTasks(child)).toThrow('enable Agent Teams')
    await ctx.agentTeams.setEnabled(lead, true)
    expect(ctx.agentTeams.listTasks(lead)).toEqual([task])
    ctx.subagents.interruptByUser(child.id)
    await waitNoAgent(ctx, child.id)
    await other.dispose()
  })

  it('updates model requests when Team is switched on and off within a turn', async () => {
    const { ctx, lead, adapter } = await setup([
      toolCallResponse('before-team', 'list_agents', {}),
      toolCallResponse('with-team', 'list_agents', {}),
      textResponse('ordinary work continues'),
    ], false)
    ctx.on('tools/execute', async (exec, next) => {
      const result = await next()
      await ctx.agentTeams.setEnabled(lead, exec.callId === 'before-team')
      return result
    })

    await runTurn(lead, 'Inspect agents while switching Team on and off.')

    expect(adapter.requests).toHaveLength(3)
    const ordinaryTools = adapter.requests[0]!.tools
    for (const [index, request] of adapter.requests.entries()) {
      const enabled = index === 1
      const tools = request.tools ?? []
      expect(tools.filter(tool => TEAM_TOOLS.includes(tool.name)).map(tool => tool.name).sort())
        .toEqual(enabled ? TEAM_TOOLS : [])
      expect(tools.filter(tool => !TEAM_TOOLS.includes(tool.name))).toEqual(ordinaryTools)
      const system = request.messages.find(message => message.role === 'system')
      const prompt = system?.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n')
      expect(prompt?.includes('Agent Teams is available')).toBe(enabled)
      expect(prompt?.includes('record expected write scopes on shared tasks')).toBe(enabled)
      expect(runtimeContextText(request)).toContain(leadIdentity(lead))
      const contexts = request.messages.findLast(message => message.source?.kind === 'runtime-context')?.source
      const initial = adapter.requests[0]!.messages.findLast(message => message.source?.kind === 'runtime-context')?.source
      expect(contexts).toEqual(initial)
    }
  })

  it('keeps tools consistent with an appended selection if flushing fails, and permits retry', async () => {
    const { ctx, lead } = await setup([], false)
    const failure = new Error('storage unavailable')
    vi.spyOn(ctx.sessions, 'flush').mockRejectedValueOnce(failure)
    await expect(ctx.agentTeams.setEnabled(lead, true)).rejects.toBe(failure)
    expect(teamTools(await assembly(ctx, lead))).toEqual(TEAM_TOOLS)
    await ctx.agentTeams.setEnabled(lead, true)
    expect(lead.session.ownEvents().filter(event => event.type === 'team/mode')).toHaveLength(1)
  })

  it('finishes an admitted task mutation after Team is disabled', async () => {
    const { ctx, lead } = await setup([])
    const entered = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    const flush = ctx.sessions.flush.bind(ctx.sessions)
    vi.spyOn(ctx.sessions, 'flush').mockImplementationOnce(async (session) => {
      entered.resolve(undefined)
      await release.promise
      return await flush(session)
    })
    const creating = execute(ctx, lead, 'team_task_create', { subject: 'started', description: 'finishes after off' })
    await entered.promise
    const disabling = ctx.agentTeams.setEnabled(lead, false)
    try {
      expect(ctx.agentTeams.isEnabled(lead)).toBe(false)
      await disabling
      const built = await assembly(ctx, lead)
      expect(teamTools(built)).toEqual([])
      expect(renderPrompt(built)).not.toContain('Agent Teams is available')
      expect(renderContextSnapshot(built)).toContain(leadIdentity(lead))
    } finally {
      release.resolve(undefined)
      await Promise.allSettled([creating, disabling])
    }
    const result = await creating
    expect(result.isError).toBe(false)
    expect(JSON.parse(text(result))).toMatchObject({ subject: 'started' })
    await ctx.agentTeams.setEnabled(lead, true)
    expect(ctx.agentTeams.listTasks(lead)).toEqual([expect.objectContaining({ subject: 'started' })])
  })

  it('reads Team mode for prompts independently of tool restrictions', async () => {
    const { ctx, lead } = await setup([])
    lead.ctx.tools.restrict({ deny: TEAM_TOOLS })
    const built = await assembly(ctx, lead)
    expect(teamTools(built)).toEqual([])
    expect(renderPrompt(built)).toContain('Agent Teams is available')
    expect(renderContextSnapshot(built)).toContain(leadIdentity(lead))
    await ctx.agentTeams.setEnabled(lead, false)
    const disabled = await assembly(ctx, lead)
    expect(renderPrompt(disabled)).not.toContain('Agent Teams is available')
    expect(renderContextSnapshot(disabled)).toContain(leadIdentity(lead))
  })

  it('keeps step admission stable while task operations enforce the current mode', async () => {
    const { ctx, lead } = await setup([], false)
    const resolve = () => ctx.tools.resolve({ agent: lead, modelSelection: { provider: 'mock', model: 'mock' }, signal: SIGNAL })
    const disabled = await resolve()
    await ctx.agentTeams.setEnabled(lead, true)
    const enabled = await resolve()
    const input = {
      agent: lead, name: 'team_task_list', arguments: {}, signal: SIGNAL,
      callId: ToolCallId('admitted-before-mode-change'),
    }
    try {
      expect((await executeToolFixture(ctx, { ...input, toolSet: disabled })).error?.info?.code).toBe('UNKNOWN_TOOL')
      expect((await executeToolFixture(ctx, { ...input, toolSet: enabled })).isError).toBe(false)
      await ctx.agentTeams.setEnabled(lead, false)
      expect(ctx.tools.schemas(lead, enabled).map(tool => tool.name)).toEqual(expect.arrayContaining(TEAM_TOOLS))
      expect((await executeToolFixture(ctx, { ...input, toolSet: enabled })).error?.info?.code).toBe('TEAM_DISABLED')
      expect((await execute(ctx, lead, 'team_task_list', {})).error?.info?.code).toBe('UNKNOWN_TOOL')
    } finally {
      disabled.dispose()
      enabled.dispose()
    }
  })

  it('installs Team scope before a cold-resumed teammate request', async () => {
    const { ctx, lead, adapter } = await setup([textResponse('first'), textResponse('lead received settlement'), 'hang'])
    const childActivation = await spawn(ctx, lead, 'cold-worker', 'finish once')
    const childId = childActivation.childId
    await waitNoAgent(ctx, childId)
    await vi.waitFor(() => {
      expect(adapter.requests.filter(request => request.sessionId === lead.id)).toHaveLength(1)
    })
    await lead.whenIdle()

    await ctx.subagents.sendMessage(lead, childId, [{ type: 'text', text: 'resume with Team scope' }], { signal: SIGNAL })
    const resumed = await waitRunning(ctx, childId)
    expect(teamTools(await assembly(ctx, resumed))).toEqual(TEAM_TOOLS)
    expect(renderContextSnapshot(await assembly(ctx, resumed))).toContain(agentIdentity('agent-1'))
    const childRequests = () => adapter.requests.filter(request => request.sessionId === childId)
    await vi.waitFor(() => { expect(childRequests()).toHaveLength(2) })
    const firstMessages = childRequests()[0]!.messages
    expect(childRequests()[1]!.messages.slice(0, firstMessages.length)).toEqual(firstMessages)
    await ctx.subagents.drainDescendants([lead])
    await waitNoAgent(ctx, childId)
  })

  it('keeps Team tools absent while an orphaned subagent continues ordinary work', async () => {
    const { ctx, lead, adapter } = await setup([
      textResponse('child done'), textResponse('parent received settlement'), textResponse('independent work done'),
    ])
    const parent = await ctx.agents.create({
      sessionId: SessionId('temporary-parent'),
      agentOptions: { provider: 'mock', model: 'mock' },
    })
    const childActivation = await spawn(ctx, parent.agent, 'orphan', 'finish')
    const childId = childActivation.childId
    await waitNoAgent(ctx, childId)
    await vi.waitFor(() => { expect(adapter.requests.filter(request => request.sessionId === parent.agent.id)).toHaveLength(1) })
    await parent.agent.whenIdle()
    await parent.dispose()
    const orphan = await ctx.agents.resume({
      resumeSessionId: childId,
      agentOptions: { provider: 'mock', model: 'mock' },
    })
    const result = await execute(ctx, orphan.agent, 'team_task_list', {})
    expect(result.isError).toBe(true)
    expect(text(result)).toContain('unknown tool')
    await runTurn(orphan.agent, 'continue ordinary work')
    const request = adapter.requests.findLast(request => request.sessionId === childId)!
    expect(teamTools(await assembly(ctx, orphan.agent))).toEqual([])
    expect(runtimeContextText(request)).not.toContain('You are a teammate in the Team')
    const source = request.messages.findLast(message => message.source?.kind === 'runtime-context')?.source
    if (source?.kind !== 'runtime-context' || source.form !== 'snapshot') throw new Error('expected runtime context snapshot')
    const identity = source.sections.find(section => section.name === 'subagent:identity')?.text
    expect(identity).toContain(`Your agent id is ${JSON.stringify(childId)}.`)
    expect(identity).toContain('Your subagent tree root is unavailable. Continue independent work;')
    expect(runtimeContextText(request)).not.toContain('To message other agents')
    expect(orphan.agent.session.ownEvents().some(event => event.type === 'assistant/message'
      && event.data.message.content.some(block => block.type === 'text' && block.text === 'independent work done'))).toBe(true)
    await ctx.agentTeams.setEnabled(lead, false)
    expect(teamTools(await assembly(ctx, orphan.agent))).toEqual([])
    await orphan.dispose()
  })

  it('renders unnamed draft participants by session id and omits an absent draft on reads', async () => {
    const { ctx, lead } = await setup(['hang', 'hang'])
    const legacyWorker = (await ctx.agents.create({
      sessionId: SessionId('tool-legacy-worker'), agentOptions: { provider: 'mock', model: 'mock' },
      meta: { origin: 'subagent', parentSession: lead.id },
      setup: (_ctx, agent) => { bindSubagentActivation(ctx, agent, lead) },
    })).agent
    lead.session.append('subagent/catalog', {
      version: 0, childId: legacyWorker.id, childCreatedAt: legacyWorker.session.header.createdAt,
      mode: 'continuable', label: 'Historical worker',
    })
    const legacyChecker = (await ctx.agents.create({
      sessionId: SessionId('tool-legacy-checker'), agentOptions: { provider: 'mock', model: 'mock' },
      meta: { origin: 'subagent', parentSession: lead.id },
      setup: (_ctx, agent) => { bindSubagentActivation(ctx, agent, lead) },
    })).agent
    lead.session.append('subagent/catalog', {
      version: 0, childId: legacyChecker.id, childCreatedAt: legacyChecker.session.header.createdAt,
      mode: 'continuable', label: 'Historical checker',
    })
    await ctx.agentTeams.setEnabled(lead, true)
    await waitToolResolved(ctx, legacyWorker, 'team_task_update')

    const task = await ctx.agentTeams.createTask(lead, { subject: 'unnamed chain', description: 'draft chain' })
    const noDraft = await execute(ctx, legacyWorker, 'team_draft_get', { task_id: task.id })
    expect(noDraft.isError).toBe(false)
    expect(JSON.parse(text(noDraft))).toStrictEqual({ taskId: task.id, taskRevision: task.revision, confirmed: false })

    await execute(ctx, legacyWorker, 'team_task_update', {
      task_id: task.id, expected_revision: task.revision, action: 'claim',
    })
    const submitted = await execute(ctx, legacyWorker, 'team_draft_submit', {
      task_id: task.id, expected_task_revision: task.revision + 1, expected_draft_revision: 0,
      snapshot: 'unnamed snapshot',
    })
    expect(submitted.isError).toBe(false)
    expect(JSON.parse(text(submitted))).toStrictEqual({
      confirmed: true,
      draft: { revision: 1, taskId: task.id, taskRevision: task.revision + 1, author: legacyWorker.id, snapshot: 'unnamed snapshot' },
    })

    const assigned = await execute(ctx, lead, 'team_draft_assign_reviewer', {
      task_id: task.id, expected_task_revision: task.revision + 1, expected_draft_revision: 1,
      expected_assignment_revision: 0, reviewer: legacyChecker.id,
    })
    expect(assigned.isError).toBe(false)
    expect(JSON.parse(text(assigned))).toStrictEqual({
      confirmed: true,
      assignment: { revision: 1, taskId: task.id, taskRevision: task.revision + 1, draftRevision: 1, reviewer: legacyChecker.id },
    })

    const reviewed = await execute(ctx, legacyChecker, 'team_draft_review', {
      task_id: task.id, expected_task_revision: task.revision + 1, expected_draft_revision: 1,
      expected_assignment_revision: 1, verdict: 'unnamed conclusion',
    })
    expect(reviewed.isError).toBe(false)
    expect(JSON.parse(text(reviewed))).toStrictEqual({
      confirmed: true,
      review: {
        taskId: task.id, taskRevision: task.revision + 1, draftRevision: 1, assignmentRevision: 1,
        reviewer: legacyChecker.id, verdict: 'unnamed conclusion',
      },
    })
  })

  it('omits a decision name that duplicates the root id and renders the acceptance by id', async () => {
    const { ctx } = await setup(['hang', 'hang'])
    // A root whose Session id equals its fixed root name makes the deciding
    // name duplicate `acceptedBy`; the acceptance then omits the redundant name.
    const root = (await ctx.agents.create({
      sessionId: SessionId('lead'), agentOptions: { provider: 'mock', model: 'mock' },
    })).agent
    const legacyWorker = (await ctx.agents.create({
      sessionId: SessionId('lead-worker'), agentOptions: { provider: 'mock', model: 'mock' },
      meta: { origin: 'subagent', parentSession: root.id },
      setup: (_ctx, agent) => { bindSubagentActivation(ctx, agent, root) },
    })).agent
    const legacyChecker = (await ctx.agents.create({
      sessionId: SessionId('lead-checker'), agentOptions: { provider: 'mock', model: 'mock' },
      meta: { origin: 'subagent', parentSession: root.id },
      setup: (_ctx, agent) => { bindSubagentActivation(ctx, agent, root) },
    })).agent
    root.session.append('subagent/catalog', {
      version: 0, childId: legacyWorker.id, childCreatedAt: legacyWorker.session.header.createdAt,
      mode: 'continuable', label: 'Lead worker',
    })
    root.session.append('subagent/catalog', {
      version: 0, childId: legacyChecker.id, childCreatedAt: legacyChecker.session.header.createdAt,
      mode: 'continuable', label: 'Lead checker',
    })
    await ctx.agentTeams.setEnabled(root, true)
    await waitToolResolved(ctx, legacyWorker, 'team_task_update')

    const task = await ctx.agentTeams.createTask(root, { subject: 'root-named chain', description: 'draft chain' })
    await execute(ctx, legacyWorker, 'team_task_update', {
      task_id: task.id, expected_revision: task.revision, action: 'claim',
    })
    await execute(ctx, legacyWorker, 'team_draft_submit', {
      task_id: task.id, expected_task_revision: task.revision + 1, expected_draft_revision: 0,
      snapshot: 'root-named snapshot',
    })
    await execute(ctx, root, 'team_draft_assign_reviewer', {
      task_id: task.id, expected_task_revision: task.revision + 1, expected_draft_revision: 1,
      expected_assignment_revision: 0, reviewer: legacyChecker.id,
    })
    await execute(ctx, legacyChecker, 'team_draft_review', {
      task_id: task.id, expected_task_revision: task.revision + 1, expected_draft_revision: 1,
      expected_assignment_revision: 1, verdict: 'root conclusion',
    })
    const accepted = await execute(ctx, root, 'team_draft_accept', {
      task_id: task.id, expected_task_revision: task.revision + 1, expected_draft_revision: 1,
      expected_assignment_revision: 1, decision: 'accept', summary: 'root decision',
    })
    expect(accepted.isError).toBe(false)
    expect(JSON.parse(text(accepted))).toStrictEqual({
      confirmed: true,
      acceptance: {
        taskId: task.id, taskRevision: task.revision + 1, draftRevision: 1, assignmentRevision: 1,
        decision: 'accept', acceptedBy: root.id, summary: 'root decision',
      },
    })
    const read = await execute(ctx, legacyWorker, 'team_draft_get', { task_id: task.id })
    const view = JSON.parse(text(read)) as { acceptance: Record<string, unknown> }
    expect(view.acceptance).toStrictEqual({
      taskId: task.id, taskRevision: task.revision + 1, draftRevision: 1, assignmentRevision: 1,
      decision: 'accept', acceptedBy: root.id, stale: false, summary: 'root decision',
    })
  })

  it('runs the draft chain through native tools and keeps reads unconfirmed', async () => {
    const { ctx, lead } = await setup(['hang', 'hang'])
    const workerActivation = await spawn(ctx, lead, 'worker', 'stay running')
    const worker = await waitRunning(ctx, workerActivation.childId)
    const checkerActivation = await spawn(ctx, lead, 'checker', 'stay running')
    const checker = await waitRunning(ctx, checkerActivation.childId)
    await waitIdentitySettled(ctx, worker)
    await waitIdentitySettled(ctx, lead)
    await waitIdentitySettled(ctx, checker)
    await waitToolResolved(ctx, worker, 'team_task_update')
    await waitToolResolved(ctx, worker, 'team_draft_submit')
    await waitToolResolved(ctx, lead, 'team_draft_assign_reviewer')
    await waitToolResolved(ctx, checker, 'team_draft_review')
    await waitToolResolved(ctx, worker, 'team_draft_get')
    const task = await ctx.agentTeams.createTask(lead, { subject: 'result work', description: 'draft chain' })
    const claimed = await execute(ctx, worker, 'team_task_update', {
      task_id: task.id, expected_revision: task.revision, action: 'claim',
    })
    expect(claimed.isError).toBe(false)

    const submitted = await execute(ctx, worker, 'team_draft_submit', {
      task_id: task.id, expected_task_revision: task.revision + 1, expected_draft_revision: 0,
      snapshot: 'exact inputs, result, and evidence',
    })
    expect(submitted.isError).toBe(false)
    expect(JSON.parse(text(submitted))).toStrictEqual({
      confirmed: true,
      draft: {
        revision: 1, taskId: task.id, taskRevision: task.revision + 1,
        author: workerActivation.name, snapshot: 'exact inputs, result, and evidence',
      },
    })

    const assigned = await execute(ctx, lead, 'team_draft_assign_reviewer', {
      task_id: task.id, expected_task_revision: task.revision + 1, expected_draft_revision: 1,
      expected_assignment_revision: 0, reviewer: checkerActivation.name,
    })
    expect(assigned.isError).toBe(false)
    // The mutation result carries the committed fact without staleness marks; team_draft_get owns those.
    expect(JSON.parse(text(assigned))).toStrictEqual({
      confirmed: true,
      assignment: { revision: 1, taskId: task.id, taskRevision: task.revision + 1, draftRevision: 1, reviewer: checkerActivation.name },
    })

    const reviewed = await execute(ctx, checker, 'team_draft_review', {
      task_id: task.id, expected_task_revision: task.revision + 1, expected_draft_revision: 1,
      expected_assignment_revision: 1, verdict: 'independent conclusion',
    })
    expect(reviewed.isError).toBe(false)
    expect(JSON.parse(text(reviewed))).toStrictEqual({
      confirmed: true,
      review: {
        taskId: task.id, taskRevision: task.revision + 1, draftRevision: 1, assignmentRevision: 1,
        reviewer: checkerActivation.name, verdict: 'independent conclusion',
      },
    })

    const read = await execute(ctx, worker, 'team_draft_get', { task_id: task.id })
    expect(read.isError).toBe(false)
    expect(JSON.parse(text(read))).toStrictEqual({
      taskId: task.id,
      taskRevision: task.revision + 1,
      draft: { revision: 1, taskId: task.id, taskRevision: task.revision + 1, author: workerActivation.name, snapshot: 'exact inputs, result, and evidence' },
      assignment: {
        revision: 1, taskId: task.id, taskRevision: task.revision + 1, draftRevision: 1,
        reviewer: checkerActivation.name, stale: false,
      },
      review: {
        taskId: task.id, taskRevision: task.revision + 1, draftRevision: 1, assignmentRevision: 1,
        reviewer: checkerActivation.name, verdict: 'independent conclusion', stale: false,
      },
      confirmed: false,
    })
    // The read appended nothing: exactly the three mutation facts are stored.
    await using stored = await ctx.sessionPersistence.open(lead.id, 'read')
    const facts = (await stored.read()).events.filter(event => event.type === 'team/draft')
    expect(facts.map(event => event.data.fact.kind)).toEqual(['submit', 'assign', 'review'])
    await Promise.all([workerActivation.dispose(), checkerActivation.dispose()])
    await Promise.all([waitNoAgent(ctx, workerActivation.childId), waitNoAgent(ctx, checkerActivation.childId)])
  })

  it('binds completion to the latest reviewer verdict and preserves the accepted result', async () => {
    const { ctx, lead } = await setup(['hang', 'hang'])
    const workerActivation = await spawn(ctx, lead, 'worker', 'stay running')
    const worker = await waitRunning(ctx, workerActivation.childId)
    const checkerActivation = await spawn(ctx, lead, 'checker', 'stay running')
    const checker = await waitRunning(ctx, checkerActivation.childId)
    await waitIdentitySettled(ctx, worker)
    await waitIdentitySettled(ctx, lead)
    await waitIdentitySettled(ctx, checker)
    await waitToolResolved(ctx, worker, 'team_task_update')
    await waitToolResolved(ctx, worker, 'team_draft_submit')
    await waitToolResolved(ctx, lead, 'team_draft_assign_reviewer')
    await waitToolResolved(ctx, checker, 'team_draft_review')
    await waitToolResolved(ctx, lead, 'team_draft_accept')
    await waitToolResolved(ctx, worker, 'team_draft_get')
    const task = await ctx.agentTeams.createTask(lead, { subject: 'decided work', description: 'draft chain' })
    const claimed = await execute(ctx, worker, 'team_task_update', {
      task_id: task.id, expected_revision: task.revision, action: 'claim',
    })
    expect(claimed.isError).toBe(false)
    const submitted = await execute(ctx, worker, 'team_draft_submit', {
      task_id: task.id, expected_task_revision: task.revision + 1, expected_draft_revision: 0,
      snapshot: 'exact inputs, result, and evidence',
    })
    expect(submitted.isError).toBe(false)
    const assigned = await execute(ctx, lead, 'team_draft_assign_reviewer', {
      task_id: task.id, expected_task_revision: task.revision + 1, expected_draft_revision: 1,
      expected_assignment_revision: 0, reviewer: checkerActivation.name,
    })
    expect(assigned.isError).toBe(false)
    const reviewed = await execute(ctx, checker, 'team_draft_review', {
      task_id: task.id, expected_task_revision: task.revision + 1, expected_draft_revision: 1,
      expected_assignment_revision: 1, verdict: 'independent conclusion',
    })
    expect(reviewed.isError).toBe(false)

    const decided = await execute(ctx, lead, 'team_draft_accept', {
      task_id: task.id, expected_task_revision: task.revision + 1, expected_draft_revision: 1,
      expected_assignment_revision: 1, decision: 'accept', summary: 'accepted for this version',
      limitations: 'Stock unknown', user_decisions: 'Do not buy',
    })
    expect(decided.isError).toBe(false)
    expect(JSON.parse(text(decided))).toStrictEqual({
      confirmed: true,
      acceptance: {
        taskId: task.id, taskRevision: task.revision + 1, draftRevision: 1, assignmentRevision: 1,
        decision: 'accept', acceptedBy: 'lead', summary: 'accepted for this version',
        limitations: 'Stock unknown', userDecisions: 'Do not buy',
      },
    })

    const read = await execute(ctx, worker, 'team_draft_get', { task_id: task.id })
    expect(read.isError).toBe(false)
    expect(JSON.parse(text(read))).toMatchObject({
      taskId: task.id,
      taskRevision: task.revision + 1,
      acceptance: { decision: 'accept', acceptedBy: 'lead', stale: false },
      confirmed: false,
    })
    // The decision changed no task field and the read appended nothing.
    expect(ctx.agentTeams.getTask(worker, task.id)).toMatchObject({ status: 'in_progress', revision: task.revision + 1 })
    await using stored = await ctx.sessionPersistence.open(lead.id, 'read')
    const facts = (await stored.read()).events.filter(event => event.type === 'team/draft')
    expect(facts.map(event => event.data.fact.kind)).toEqual(['submit', 'assign', 'review', 'accept'])

    const versions = {
      task_id: task.id, expected_task_revision: task.revision + 1, expected_draft_revision: 1,
      expected_assignment_revision: 1,
    }
    const complete = () => execute(ctx, worker, 'team_task_update', {
      task_id: task.id, expected_revision: task.revision + 1, action: 'complete',
    })
    expect((await execute(ctx, checker, 'team_draft_review', {
      ...versions, verdict: 'missing evidence', blocking: ['missing test'],
    })).isError).toBe(false)
    expect(JSON.parse(text(await execute(ctx, worker, 'team_draft_get', { task_id: task.id })))).toMatchObject({
      review: { stale: false, blocking: ['missing test'] },
      acceptance: { stale: true, decision: 'accept' },
    })
    expect((await complete()).isError).toBe(true)
    expect((await execute(ctx, checker, 'team_draft_review', {
      ...versions, verdict: 'independent conclusion',
    })).isError).toBe(false)
    expect((await complete()).isError).toBe(true)
    expect((await execute(ctx, lead, 'team_draft_accept', {
      ...versions, decision: 'accept', summary: 'latest decision',
    })).isError).toBe(false)
    expect((await complete()).isError).toBe(false)
    expect(JSON.parse(text(await execute(ctx, worker, 'team_draft_get', { task_id: task.id })))).toMatchObject({
      acceptance: { stale: false, summary: 'latest decision' },
    })
    expect((await execute(ctx, worker, 'team_draft_submit', {
      task_id: task.id, expected_task_revision: task.revision + 2, expected_draft_revision: 1, snapshot: 'late result',
    })).isError).toBe(true)
    await Promise.all([workerActivation.dispose(), checkerActivation.dispose()])
    await Promise.all([waitNoAgent(ctx, workerActivation.childId), waitNoAgent(ctx, checkerActivation.childId)])
  })

  it('refuses a native accept over blocking findings before append without marking an effect', { timeout: 30_000 }, async () => {
    const { ctx, lead } = await setup(['hang', 'hang'])
    const workerActivation = await spawn(ctx, lead, 'worker', 'stay running')
    const worker = await waitRunning(ctx, workerActivation.childId)
    const checkerActivation = await spawn(ctx, lead, 'checker', 'stay running')
    const checker = await waitRunning(ctx, checkerActivation.childId)
    // Wide-run parallelism observed a call overtaking the registry publication:
    // bar every participant's first execute on its tools being resolvable.
    await waitIdentitySettled(ctx, worker)
    await waitIdentitySettled(ctx, lead)
    await waitIdentitySettled(ctx, checker)
    await waitToolResolved(ctx, worker, 'team_task_update')
    await waitToolResolved(ctx, worker, 'team_draft_submit')
    await waitToolResolved(ctx, lead, 'team_draft_assign_reviewer')
    await waitToolResolved(ctx, checker, 'team_draft_review')
    await waitToolResolved(ctx, lead, 'team_draft_accept')
    const task = await ctx.agentTeams.createTask(lead, { subject: 'blocked work', description: 'blocking findings' })
    const claimed = await execute(ctx, worker, 'team_task_update', { task_id: task.id, expected_revision: task.revision, action: 'claim' })
    expect(claimed.isError).toBe(false)
    const submitted = await execute(ctx, worker, 'team_draft_submit', {
      task_id: task.id, expected_task_revision: task.revision + 1, expected_draft_revision: 0, snapshot: 'first version',
    })
    expect(submitted.isError).toBe(false)
    const assigned = await execute(ctx, lead, 'team_draft_assign_reviewer', {
      task_id: task.id, expected_task_revision: task.revision + 1, expected_draft_revision: 1,
      expected_assignment_revision: 0, reviewer: checkerActivation.name,
    })
    expect(assigned.isError).toBe(false)
    const reviewed = await execute(ctx, checker, 'team_draft_review', {
      task_id: task.id, expected_task_revision: task.revision + 1, expected_draft_revision: 1,
      expected_assignment_revision: 1, verdict: 'findings remain', blocking: ['empty evidence section'],
    })
    const reviewValue = {
      taskId: task.id, taskRevision: task.revision + 1, draftRevision: 1, assignmentRevision: 1,
      reviewer: checkerActivation.name, verdict: 'findings remain', blocking: ['empty evidence section'],
    }
    if (reviewed.isError) {
      // Under wide-run load the durability confirmation can honestly report unconfirmed;
      // the appended fact is already visible, so read it instead of repeating the write.
      expect(reviewed.error).toMatchObject({ info: { name: 'TeamError', code: 'TEAM_DRAFT_PERSISTENCE_UNCONFIRMED' } })
      expect(text(reviewed)).toContain('persistence was not confirmed; read the draft before retrying')
      expect(JSON.stringify(reviewed)).not.toContain('Outcome unknown')
      expect(JSON.parse(text(await execute(ctx, checker, 'team_draft_get', { task_id: task.id })))).toMatchObject({
        confirmed: false,
        review: { ...reviewValue, stale: false },
      })
    } else {
      expect(JSON.parse(text(reviewed))).toStrictEqual({ confirmed: true, review: reviewValue })
    }

    const refused = await execute(ctx, lead, 'team_draft_accept', {
      task_id: task.id, expected_task_revision: task.revision + 1, expected_draft_revision: 1,
      expected_assignment_revision: 1, decision: 'accept', summary: 'premature accept',
    })
    expect(refused.isError).toBe(true)
    expect(refused.error).toMatchObject({ info: { name: 'TeamError', code: 'TEAM_DRAFT_BLOCKING_FINDINGS' } })
    expect(text(refused)).toContain('unresolved blocking findings')
    // A pre-append refusal leaves no effect marker: the result keeps its exact failure.
    expect(JSON.stringify(refused)).not.toContain('Outcome unknown')
    await using stored = await ctx.sessionPersistence.open(lead.id, 'read')
    const facts = (await stored.read()).events.filter(event => event.type === 'team/draft')
    expect(facts.map(event => event.data.fact.kind)).toEqual(['submit', 'assign', 'review'])
    await Promise.all([workerActivation.dispose(), checkerActivation.dispose()])
    await Promise.all([waitNoAgent(ctx, workerActivation.childId), waitNoAgent(ctx, checkerActivation.childId)])
  })

  it('keeps a native accept visible and unconfirmed after a failed flush', { timeout: 30_000 }, async () => {
    const { ctx, lead } = await setup(['hang', 'hang'])
    const workerActivation = await spawn(ctx, lead, 'worker', 'stay running')
    const worker = await waitRunning(ctx, workerActivation.childId)
    const checkerActivation = await spawn(ctx, lead, 'checker', 'stay running')
    const checker = await waitRunning(ctx, checkerActivation.childId)
    await waitIdentitySettled(ctx, worker)
    await waitIdentitySettled(ctx, lead)
    await waitIdentitySettled(ctx, checker)
    await waitToolResolved(ctx, worker, 'team_task_update')
    await waitToolResolved(ctx, worker, 'team_draft_submit')
    await waitToolResolved(ctx, lead, 'team_draft_assign_reviewer')
    await waitToolResolved(ctx, checker, 'team_draft_review')
    await waitToolResolved(ctx, lead, 'team_draft_accept')
    const task = await ctx.agentTeams.createTask(lead, { subject: 'unconfirmed decision', description: 'draft chain' })
    const claimed = await execute(ctx, worker, 'team_task_update', { task_id: task.id, expected_revision: task.revision, action: 'claim' })
    expect(claimed.isError).toBe(false)
    const submitted = await execute(ctx, worker, 'team_draft_submit', {
      task_id: task.id, expected_task_revision: task.revision + 1, expected_draft_revision: 0, snapshot: 'exact inputs',
    })
    expect(submitted.isError).toBe(false)
    const assigned = await execute(ctx, lead, 'team_draft_assign_reviewer', {
      task_id: task.id, expected_task_revision: task.revision + 1, expected_draft_revision: 1,
      expected_assignment_revision: 0, reviewer: checkerActivation.name,
    })
    expect(assigned.isError).toBe(false)
    const reviewed = await execute(ctx, checker, 'team_draft_review', {
      task_id: task.id, expected_task_revision: task.revision + 1, expected_draft_revision: 1,
      expected_assignment_revision: 1, verdict: 'independent conclusion',
    })
    if (reviewed.isError) {
      // Under load the review's durability confirmation can honestly report unconfirmed;
      // this test targets the accept step, so read the visible fact instead of rewriting
      // the review — a repeat would append a duplicate review fact.
      expect(reviewed.error).toMatchObject({ info: { name: 'TeamError', code: 'TEAM_DRAFT_PERSISTENCE_UNCONFIRMED' } })
      expect(text(reviewed)).toContain('persistence was not confirmed; read the draft before retrying')
      expect(JSON.stringify(reviewed)).not.toContain('Outcome unknown')
      expect(JSON.parse(text(await execute(ctx, checker, 'team_draft_get', { task_id: task.id })))).toMatchObject({
        confirmed: false,
        review: { reviewer: checkerActivation.name, verdict: 'independent conclusion', stale: false },
      })
    } else {
      expect(JSON.parse(text(reviewed))).toStrictEqual({
        confirmed: true,
        review: {
          taskId: task.id, taskRevision: task.revision + 1, draftRevision: 1, assignmentRevision: 1,
          reviewer: checkerActivation.name, verdict: 'independent conclusion',
        },
      })
    }
    const flush = ctx.sessions.flush.bind(ctx.sessions)
    let faults = 0
    const fault = vi.spyOn(ctx.sessions, 'flush').mockImplementation(async (session) => {
      if (session === lead.session && faults === 0 && session.snapshotEvents().some(event => event.type === 'team/draft' && event.data.fact.kind === 'accept')) {
        faults++
        throw new Error('private storage failure')
      }
      return flush(session)
    })
    let result: Awaited<ReturnType<typeof execute>>
    try {
      result = await execute(ctx, lead, 'team_draft_accept', {
        task_id: task.id, expected_task_revision: task.revision + 1, expected_draft_revision: 1,
        expected_assignment_revision: 1, decision: 'accept', summary: 'unconfirmed decision',
      })
    } finally {
      fault.mockRestore()
    }
    expect(faults).toBe(1)
    expect(result.isError).toBe(true)
    expect(result.error).toMatchObject({
      message: `draft fact for task "${task.id}" is visible, but persistence was not confirmed; read the draft before retrying`,
      info: { name: 'TeamError', code: 'TEAM_DRAFT_PERSISTENCE_UNCONFIRMED' },
    })
    expect(JSON.stringify(result)).not.toContain('private storage failure')
    expect(JSON.stringify(result)).not.toContain('Outcome unknown')
    // The decision is visible in the in-memory projection and the read stays unconfirmed.
    expect(ctx.agentTeams.getDraft(worker, task.id)).toMatchObject({
      acceptance: { decision: 'accept', stale: false }, confirmed: false,
    })
    await flush(lead.session)
    await using stored = await ctx.sessionPersistence.open(lead.id, 'read')
    const facts = (await stored.read()).events.filter(event => event.type === 'team/draft')
    expect(facts.map(event => event.data.fact.kind)).toEqual(['submit', 'assign', 'review', 'accept'])
    expect(facts[3]?.data.fact).toMatchObject({ kind: 'accept', acceptance: { decision: 'accept', draftRevision: 1 } })
    await Promise.all([workerActivation.dispose(), checkerActivation.dispose()])
    await Promise.all([waitNoAgent(ctx, workerActivation.childId), waitNoAgent(ctx, checkerActivation.childId)])
  })

  it('rejects a draft mutation before append without marking an effect', async () => {
    const { ctx, lead } = await setup(['hang'])
    const workerActivation = await spawn(ctx, lead, 'worker', 'stay running')
    const worker = await waitRunning(ctx, workerActivation.childId)
    const task = await ctx.agentTeams.createTask(lead, { subject: 'stale draft', description: 'reject before append' })
    await execute(ctx, worker, 'team_task_update', {
      task_id: task.id, expected_revision: task.revision, action: 'claim',
    })
    await execute(ctx, worker, 'team_draft_submit', {
      task_id: task.id, expected_task_revision: task.revision + 1, expected_draft_revision: 0, snapshot: 'first version',
    })
    const stale = await execute(ctx, worker, 'team_draft_submit', {
      task_id: task.id, expected_task_revision: task.revision + 1, expected_draft_revision: 0, snapshot: 'second version',
    })
    expect(stale.isError).toBe(true)
    expect(stale.error).toMatchObject({ info: { name: 'TeamError', code: 'TEAM_DRAFT_STALE_REVISION' } })
    expect(text(stale)).toContain('stale team draft')
    // A pre-append refusal leaves no effect marker: the result keeps its exact failure.
    expect(JSON.stringify(stale)).not.toContain('Outcome unknown')
    await using stored = await ctx.sessionPersistence.open(lead.id, 'read')
    const facts = (await stored.read()).events.filter(event => event.type === 'team/draft')
    expect(facts.map(event => event.data.fact.kind === 'submit' ? event.data.fact.draft.snapshot : undefined)).toEqual(['first version'])
    await workerActivation.dispose()
    await waitNoAgent(ctx, workerActivation.childId)
  })

  it('keeps a native draft submission visible and unconfirmed after a failed flush', async () => {
    const { ctx, lead } = await setup([])
    const task = await ctx.agentTeams.createTask(lead, { subject: 'unconfirmed draft', description: 'owned result' })
    await ctx.agentTeams.updateTask(lead, { taskId: task.id, expectedRevision: task.revision, action: 'claim' })
    const flush = ctx.sessions.flush.bind(ctx.sessions)
    let faults = 0
    const fault = vi.spyOn(ctx.sessions, 'flush').mockImplementation(async (session) => {
      if (session === lead.session && faults === 0 && session.snapshotEvents().some(event => event.type === 'team/draft')) {
        faults++
        throw new Error('private storage failure')
      }
      return flush(session)
    })
    let result: Awaited<ReturnType<typeof execute>>
    try {
      result = await execute(ctx, lead, 'team_draft_submit', {
        task_id: task.id, expected_task_revision: task.revision + 1, expected_draft_revision: 0, snapshot: 'unconfirmed result',
      })
    } finally {
      fault.mockRestore()
    }
    expect(faults).toBe(1)
    expect(result.isError).toBe(true)
    expect(result.error).toMatchObject({
      message: `draft fact for task "${task.id}" is visible, but persistence was not confirmed; read the draft before retrying`,
      info: { name: 'TeamError', code: 'TEAM_DRAFT_PERSISTENCE_UNCONFIRMED' },
    })
    expect(JSON.stringify(result)).not.toContain('private storage failure')
    expect(JSON.stringify(result)).not.toContain('Outcome unknown')
    // The fact is visible in the in-memory projection and the read stays unconfirmed.
    expect(ctx.agentTeams.getDraft(lead, task.id)).toMatchObject({
      draft: { revision: 1, snapshot: 'unconfirmed result' }, confirmed: false,
    })
    await flush(lead.session)
    await using stored = await ctx.sessionPersistence.open(lead.id, 'read')
    const facts = (await stored.read()).events.filter(event => event.type === 'team/draft')
    expect(facts).toHaveLength(1)
    expect(facts[0]?.data.fact).toMatchObject({ kind: 'submit', draft: { revision: 1 } })
  })

  it('sets and clears the Team pause through the native tool', async () => {
    const { ctx, lead } = await setup(['hang'])
    const childActivation = await spawn(ctx, lead, 'worker', 'stay running')
    const child = await waitRunning(ctx, childActivation.childId)
    await waitIdentitySettled(ctx, child)
    await waitIdentitySettled(ctx, lead)
    await waitToolResolved(ctx, child, 'team_pause')
    await waitToolResolved(ctx, lead, 'team_pause')
    // Only the root changes the pause, and a refused call appends nothing.
    const denied = await execute(ctx, child, 'team_pause', { paused: true })
    expect(denied.isError).toBe(true)
    expect(denied.error).toMatchObject({ info: { name: 'TeamError', code: 'TEAM_LEAD_REQUIRED' } })
    expect(JSON.stringify(denied)).not.toContain('Outcome unknown')
    const invalid = await execute(ctx, lead, 'team_pause', { paused: true, note: '  ' })
    expect(invalid.isError).toBe(true)
    expect(invalid.error).toMatchObject({ info: { name: 'TeamError', code: 'TEAM_INVALID_ARGUMENT' } })
    expect(JSON.stringify(invalid)).not.toContain('Outcome unknown')

    const paused = await execute(ctx, lead, 'team_pause', { paused: true, note: 'holding assignments' })
    expect(paused.isError, text(paused)).toBe(false)
    expect(JSON.parse(text(paused))).toEqual({ paused: true, note: 'holding assignments' })
    expect(text(paused)).toBe(JSON.stringify(JSON.parse(text(paused))))
    expect(ctx.agentTeams.isPaused(child)).toBe(true)
    // A repeat of the stored value succeeds without a second event.
    const repeat = await execute(ctx, lead, 'team_pause', { paused: true, note: 'holding assignments' })
    expect(JSON.parse(text(repeat))).toEqual({ paused: true, note: 'holding assignments' })
    // Resuming needs an explicit false.
    const resumed = await execute(ctx, lead, 'team_pause', { paused: false })
    expect(JSON.parse(text(resumed))).toEqual({ paused: false })
    expect(ctx.agentTeams.isPaused(child)).toBe(false)
    await using stored = await ctx.sessionPersistence.open(lead.id, 'read')
    const pauses = (await stored.read()).events.filter(event => event.type === 'team/pause')
    expect(pauses.map(event => event.data)).toEqual([
      { version: 1, paused: true, note: 'holding assignments' },
      { version: 1, paused: false },
    ])
    // The pause fact carries no ignorable marker: older readers refuse the journal.
    expect(pauses.every(event => event.ignorable === undefined)).toBe(true)
    await childActivation.dispose()
    await waitNoAgent(ctx, childActivation.childId)
  })

  it('keeps a native pause visible and unconfirmed after a failed flush', async () => {
    const { ctx, lead } = await setup([])
    await waitIdentitySettled(ctx, lead)
    await waitToolResolved(ctx, lead, 'team_pause')
    const flush = ctx.sessions.flush.bind(ctx.sessions)
    let faults = 0
    const fault = vi.spyOn(ctx.sessions, 'flush').mockImplementation(async (session) => {
      if (session === lead.session && faults === 0 && session.snapshotEvents().some(event => event.type === 'team/pause')) {
        faults++
        throw new Error('private storage failure')
      }
      return flush(session)
    })
    let result: Awaited<ReturnType<typeof execute>>
    try {
      result = await execute(ctx, lead, 'team_pause', { paused: true, note: 'unconfirmed hold' })
    } finally {
      fault.mockRestore()
    }
    expect(faults).toBe(1)
    expect(result.isError).toBe(true)
    expect(result.error).toMatchObject({
      message: 'the Team pause is visible, but persistence was not confirmed; read it before retrying',
      info: { name: 'TeamError', code: 'TEAM_PAUSE_PERSISTENCE_UNCONFIRMED' },
    })
    expect(JSON.stringify(result)).not.toContain('private storage failure')
    expect(JSON.stringify(result)).not.toContain('Outcome unknown')
    // The pause acts in the in-memory projection even while unconfirmed.
    expect(ctx.agentTeams.isPaused(lead)).toBe(true)
    await flush(lead.session)
    // The repeat of the stored value flushes without appending a duplicate event.
    const retry = await execute(ctx, lead, 'team_pause', { paused: true, note: 'unconfirmed hold' })
    expect(retry.isError).toBe(false)
    await using stored = await ctx.sessionPersistence.open(lead.id, 'read')
    expect((await stored.read()).events.filter(event => event.type === 'team/pause')).toHaveLength(1)
  })

  it.each([
    new Error('root lookup failed'),
    new SubagentError('root lookup failed', 'INTERNAL_FAILURE'),
  ])('propagates unexpected identity lookup failures: %s', async (failure) => {
    const { ctx, lead } = await setup([])
    vi.spyOn(ctx.subagents, 'rootOf').mockImplementation(() => { throw failure })
    await expect(assembly(ctx, lead)).rejects.toMatchObject({ code: 'TOOL_ACTIVATION_FAILED', cause: failure })
    await expect(ctx.systemPrompt.assemble({ scope: lead, agent: lead })).rejects.toBe(failure)
  })

  it('omits Team guidance when its root is unavailable', async () => {
    const { ctx, lead } = await setup([])
    const unavailable = (): never => { throw new SubagentError('Team root is unavailable', 'UNAUTHORIZED') }
    vi.spyOn(ctx.subagents, 'rootOf').mockImplementation(unavailable)
    vi.spyOn(ctx.subagents, 'namesOf').mockImplementation(unavailable)
    const context = renderContextSnapshot(await assembly(ctx, lead))
    expect(context).toContain('Your subagent tree root is unavailable. Continue independent work;')
    expect(context).not.toContain('You are a teammate in the Team')
  })

  it('fails safely without a calling Agent and has the function-plugin export shape', async () => {
    const { ctx } = await setup([])
    const result = await execute(ctx, undefined, 'team_task_list', {})
    expect(result.isError).toBe(true)
    expect(text(result)).toContain('unknown tool "team_task_list"')
    expect('default' in toolTeam).toBe(false)
    expect(toolTeam.name).toBe('tool-agent-team')
    expect(toolTeam.inject).toEqual(['agentTeams', 'subagents', 'tools', 'systemPrompt'])
  })
})
