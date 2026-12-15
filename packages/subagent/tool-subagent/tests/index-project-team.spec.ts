/** Project-team wiring of the subagent tool: replacement, assessment, and specialist launch. */
import { expect, it, vi } from 'vitest'
import { SessionId } from '@ocean/ocean-session'
import type { SubagentActivation } from '@ocean/ocean-subagent'
import { ToolArgsError, ToolContextUnavailableError, type ToolDefinition } from '@ocean/ocean-tools'
import * as tool from '../src/index.ts'
import type { Config } from '../src/index.ts'

const PARENT = SessionId('parent')
const SIGNAL = new AbortController().signal

function activation(name = 'child'): SubagentActivation {
  return {
    name,
    childId: SessionId(name),
    result: Promise.resolve({ output: [], stopReason: 'completed' }),
    dispose: () => Promise.resolve(),
  }
}

async function mountFake(options: {
  readonly config?: Partial<Config>
  readonly workspaceList?: readonly { id: string; sessionIds: SessionId[] }[]
  readonly settings?: unknown
  readonly team?: Record<string, unknown>
} = {}) {
  const definitions = new Map<string, ToolDefinition>()
  const listeners = new Map<string, Array<(...args: unknown[]) => unknown>>()
  const team = options.team ?? {
    isEnabled: vi.fn(() => true),
    getTask: vi.fn(() => ({ ownerId: SessionId('owner') })),
    startTask: vi.fn(async () => activation('writer')),
    startReview: vi.fn(async () => activation('reader')),
  }
  const provider = {
    name: 'spawn',
    inheritsParentContext: false,
    capabilities: { depthLimit: true, agentPreset: true, agentOptions: true },
    prepareContinuable: vi.fn(() => Promise.resolve()),
  }
  const workspaceRegistry = {
    list: () => options.workspaceList ?? [],
    getTeamSettings: () => options.settings,
  }
  const llm = { resolveCallConfig: vi.fn(async () => undefined) }
  const ctx = {
    root: {},
    get: (name: string) => name === 'agentTeams' ? team
      : name === 'workspaceRegistry' ? workspaceRegistry
        : name === 'llm' ? llm
          : name === 'agentPresets' ? {}
            : undefined,
    subagents: {
      getProvider: (name: string) => name === 'spawn' ? provider : undefined,
      resolveMaxDepth: (value: unknown) => value === 'provider-managed' ? undefined : value,
      rootOf: (agent: unknown) => agent,
      startActivation: vi.fn(async () => activation()),
    },
    tools: {
      register: (definition: ToolDefinition) => {
        definitions.set(definition.name, definition)
        return () => { definitions.delete(definition.name) }
      },
      get: (name: string) => definitions.get(name),
      executable: (name: string) => definitions.get(name),
    },
    sessionProjections: { register: vi.fn(async () => ({ stateOf: () => null })) },
    systemPrompt: {
      section: vi.fn(),
      context: vi.fn(),
      getSectionOrder: () => 0,
      getContextOrder: () => 0,
    },
    on: (name: string, callback: (...args: unknown[]) => unknown) => {
      const entries = listeners.get(name) ?? []
      entries.push(callback)
      listeners.set(name, entries)
      return () => {}
    },
    effect: (execute: () => () => void) => execute(),
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  }
  const config = tool.Config({
    provider: 'spawn',
    teamTask: true,
    projectTeam: true,
    allowedAgentPresets: ['writer', 'reviewer', 'qa'],
    writerPresets: ['writer'],
    readerPresets: ['reviewer'],
    ...options.config,
  })
  await tool.apply(ctx as never, config)
  return {
    ctx, definitions, team, llm, provider,
    definition: definitions.get(config.toolName ?? 'subagent')!,
    handler: (listeners.get('agent-team/specialist') ?? [])[0] as
      | ((parent: unknown, action: 'handoff' | 'review') => ((signal: AbortSignal, replacing: SessionId | undefined,
        start: (spec: unknown) => Promise<SubagentActivation>) => Promise<SubagentActivation>) | undefined)
      | undefined,
  }
}

function parent() {
  return {
    id: PARENT,
    options: { provider: 'alpha', model: 'child' },
    session: { requestHeader: () => undefined },
  }
}

function executeArgs(args: Record<string, unknown>) {
  return { agent: parent(), toolSet: {}, signal: SIGNAL, ...args }
}

it('covers writer replacement validation and project admission', async () => {
  const h = await mountFake({ workspaceList: [] })
  const definition = h.definition

  await expect(definition.execute(
    { description: 'd', prompt: 'p', agent_preset: 'reviewer', replace_writer: true },
    executeArgs({}) as never,
  )).rejects.toBeInstanceOf(ToolArgsError)

  await expect(definition.execute(
    { description: 'd', prompt: 'p', agent_preset: 'writer', task_id: 'task', expected_revision: 1, replace_writer: 'yes' },
    executeArgs({}) as never,
  )).rejects.toBeInstanceOf(ToolArgsError)

  const ordinary = await definition.execute(
    { description: 'd', prompt: 'p', agent_preset: 'writer', task_id: 'task', expected_revision: 2, write_scopes: ['a'] },
    executeArgs({}) as never,
  )
  expect(ordinary).toEqual({ kind: 'activation', name: 'writer' })

  const replaced = await definition.execute(
    { description: 'd', prompt: 'p', agent_preset: 'writer', task_id: 'task', expected_revision: 3, replace_writer: true },
    executeArgs({}) as never,
  )
  expect(replaced).toEqual({ kind: 'activation', name: 'writer' })
  expect(h.team.getTask).toHaveBeenCalled()
  expect(h.team.startTask).toHaveBeenLastCalledWith(
    expect.objectContaining({ provider: 'spawn', agentPreset: 'writer', delivery: 'parent' }),
    'task', 3, true, true,
  )
})

it('registers assessment and delegates handoff and review through project specialists', async () => {
  const h = await mountFake({ config: { maxDepth: 2, agentOptions: { provider: 'alpha', model: 'child' } } })
  expect(h.definitions.get('teamwork_assess')).toBeDefined()
  expect(h.handler).toBeDefined()
  const definition = h.definition
  const agent = parent()
  const start = vi.fn(async () => activation('specialist'))

  const handoff = h.handler!(agent, 'handoff')
  if (handoff === undefined) throw new Error('handoff launch was not registered')
  const handed = await handoff(SIGNAL, undefined, start)
  expect(handed.name).toBe('specialist')
  expect(start).toHaveBeenLastCalledWith(expect.objectContaining({
    provider: 'spawn',
    parent: agent,
    agentPreset: 'writer',
    label: 'writer',
    delivery: 'parent',
    agentOptions: { provider: 'alpha', model: 'child' },
    maxDepth: 2,
    prompt: [{ type: 'text', text: expect.stringContaining('Continue the assigned task') as string }],
  }))
  expect(h.llm.resolveCallConfig).toHaveBeenCalled()

  const review = h.handler!(agent, 'review')
  if (review === undefined) throw new Error('review launch was not registered')
  await review(SIGNAL, undefined, start)
  expect(start).toHaveBeenLastCalledWith(expect.objectContaining({
    agentPreset: 'reviewer',
    prompt: [{ type: 'text', text: expect.stringContaining('Verify the exact commit independently') as string }],
  }))

  const original = h.ctx.tools.executable
  let calls = 0
  h.ctx.tools.executable = vi.fn(() => ++calls === 1 ? definition : undefined)
  const changed = h.handler!(agent, 'handoff')
  if (changed === undefined) throw new Error('changed launch was not registered')
  await expect(changed(SIGNAL, undefined, start)).rejects.toBeInstanceOf(ToolContextUnavailableError)
  h.ctx.tools.executable = original

  h.ctx.tools.executable = vi.fn(() => undefined)
  expect(h.handler!(agent, 'handoff')).toBeUndefined()
  h.ctx.tools.executable = original
})

it('omits specialist route options and depth when the project policy provides neither', async () => {
  const workspace = { id: 'workspace', sessionIds: [PARENT] }
  const h = await mountFake({
    config: { maxDepth: 'provider-managed', readerPresets: undefined },
    workspaceList: [workspace],
    settings: { revision: 'rev', maxParallel: 2, roles: [{ preset: 'writer' }, { preset: 'reviewer' }] },
  })
  expect(h.handler!(parent(), 'review')).toBeUndefined()
  expect(h.handler!(parent(), 'handoff')).toBeDefined()

  const start = vi.fn(async (_spec: unknown) => activation('specialist'))
  const launch = h.handler!(parent(), 'handoff')!
  await launch(SIGNAL, undefined, start)
  const spec = start.mock.calls[0]?.[0] as Record<string, unknown>
  expect(spec).toMatchObject({ agentPreset: 'writer', label: 'writer', delivery: 'parent' })
  expect(spec).not.toHaveProperty('agentOptions')
  expect(spec).not.toHaveProperty('maxDepth')
})

it('returns no specialist handler when no writer presets are configured', async () => {
  const h = await mountFake({ config: { writerPresets: undefined, readerPresets: undefined } })
  expect(h.handler!(parent(), 'handoff')).toBeUndefined()
  expect(h.handler!(parent(), 'review')).toBeUndefined()
})
