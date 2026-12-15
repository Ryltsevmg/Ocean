/** Teamwork preset capabilities: coordinator knowledge, specialist restriction, and shell access. */
import { expect, it, vi } from 'vitest'
import { defineTool, type ToolDefinition } from '@ocean/ocean-tools'
import { apply } from '../src/teamwork.ts'

const baseNames = ['team_task_list', 'team_task_get', 'team_draft_get', 'team_draft_submit', 'team_draft_review']
const shellName = process.platform === 'win32' ? 'pwsh' : 'bash'

function definition(name: string): ToolDefinition {
  return defineTool({
    name,
    description: `${name} description`,
    parameters: {},
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    execute: () => Promise.resolve(''),
  })
}

function nonCoordinatorFake(options: {
  role: 'specialist' | 'code' | 'writer'
  definitions?: readonly ToolDefinition[]
  onlyTools?: boolean
  shellAvailable?: boolean
  extraDefinitions?: readonly ToolDefinition[]
}) {
  const tools = new Map<string, ToolDefinition>()
  for (const name of [...baseNames, ...(options.role === 'writer' ? ['team_task_commit'] : [])]) {
    tools.set(name, definition(name))
  }
  const shellTool = definition(shellName)
  const definitionsList = [
    ...(options.onlyTools === true ? [...tools.values()] : options.definitions ?? [...tools.values()]),
    ...(options.extraDefinitions ?? []),
  ]
  let shellLookup: ToolDefinition | undefined = options.shellAvailable === false ? undefined : shellTool
  const contextualTools = new Map<string, ToolDefinition>()
  const contexts: unknown[] = []
  const sections: Array<{ text: (context: { scope?: unknown }) => string }> = []
  const restrictions: unknown[] = []
  const listeners = new Map<string, Array<(...args: unknown[]) => unknown>>()
  let executor: { describe(definitions: readonly ToolDefinition[]): { schemas: Array<{ name: string }> } } | undefined
  let guard: ((exec: unknown) => unknown) | undefined
  const ctx = {
    tools: {
      get: vi.fn((name: string, scope?: unknown) => {
        if (name === shellName && scope === undefined) return shellLookup
        return contextualTools.has(name) ? contextualTools.get(name) : tools.get(name)
      }),
      definitions: vi.fn(() => definitionsList),
      restrict: vi.fn((filter: unknown) => { restrictions.push(filter); return () => {} }),
      setExecutor: vi.fn((next: typeof executor) => { executor = next; return () => {} }),
      guard: vi.fn((next: typeof guard) => { guard = next; return () => {} }),
      executable: vi.fn((_name: string) => undefined as ToolDefinition | undefined),
    },
    systemPrompt: {
      context: vi.fn((input: unknown) => { contexts.push(input) }),
      section: vi.fn((input: { text: (context: { scope?: unknown }) => string }) => { sections.push(input) }),
      getContextOrder: vi.fn(() => 1),
      getSectionOrder: vi.fn(() => 2),
    },
    on: vi.fn((name: string, callback: (...args: unknown[]) => unknown) => {
      const entries = listeners.get(name) ?? []
      entries.push(callback)
      listeners.set(name, entries)
      return () => {}
    }),
    get: vi.fn(() => undefined),
    agentTeams: { initializeBoard: vi.fn(async () => undefined) },
  }
  apply(ctx as never, { role: options.role })
  return {
    ctx, tools, contexts, sections, restrictions, executor, guard, shellTool,
    setShellLookup: (next: ToolDefinition | undefined) => { shellLookup = next },
    setContextTool: (name: string, tool: ToolDefinition | undefined) => {
      contextualTools.set(name, tool as ToolDefinition)
    },
    callGuard: (exec: unknown) => guard?.(exec),
    describe: (definitions: readonly ToolDefinition[]) => executor!.describe(definitions),
  }
}

it('initializes coordinator boards and exposes project knowledge only for confirmed notes', async () => {
  const contexts: Array<{ name: string; text: (context: { agent?: unknown }) => string }> = []
  const listeners = new Map<string, (...args: unknown[]) => unknown>()
  const initializeBoard = vi.fn(async () => undefined)
  let knowledge: string[] | undefined = undefined
  let registry: { chatKnowledge: (id: unknown, cwd: string) => unknown } | undefined = {
    chatKnowledge: () => knowledge,
  }
  const ctx = {
    systemPrompt: {
      context: vi.fn((input: unknown) => { contexts.push(input as never) }),
      getContextOrder: vi.fn(() => 7),
    },
    on: vi.fn((name: string, callback: (...args: unknown[]) => unknown) => {
      listeners.set(name, callback)
      return () => {}
    }),
    get: vi.fn((name: string) => name === 'workspaceRegistry' ? registry : undefined),
    agentTeams: { initializeBoard },
  }
  apply(ctx as never, { role: 'coordinator' })
  expect(contexts[0]).toMatchObject({ name: 'teamwork:project-knowledge', order: 7, interpolate: false })
  const text = contexts[0]!.text
  expect(text({})).toBe('')
  expect(text({ agent: { session: { header: {} } } })).toBe('')
  const agent = { id: 'agent-1', session: { header: { cwd: '/workspace' } } }
  expect(text({ agent })).toBe('')
  registry = { chatKnowledge: () => undefined }
  expect(text({ agent })).toBe('')
  registry = { chatKnowledge: () => knowledge }
  expect(text({ agent })).toBe('')
  knowledge = ['remember this']
  expect(text({ agent })).toContain(JSON.stringify(knowledge))
  registry = undefined
  expect(text({ agent })).toBe('')

  const created = listeners.get('agent/created')!
  const signal = new AbortController().signal
  await created({ agent, source: 'startup', signal })
  expect(initializeBoard).toHaveBeenCalledWith(agent, signal)
  initializeBoard.mockClear()
  await created({ agent, source: 'resume', signal })
  expect(initializeBoard).not.toHaveBeenCalled()
  await listeners.get('agent-preset/initialize')!(agent)
  expect(initializeBoard).toHaveBeenCalledWith(agent)
})

it('fails loud when a scoped teammate is missing an assigned Team tool', () => {
  const ctx = {
    tools: { get: vi.fn(() => undefined) },
    systemPrompt: { getSectionOrder: vi.fn(), section: vi.fn() },
    on: vi.fn(),
  }
  expect(() => { apply(ctx as never, { role: 'specialist' }) }).toThrow('Missing Team tool: team_task_list')
})

it('restricts a specialist to the assigned Team tools and advises it without tools when necessary', () => {
  const fake = nonCoordinatorFake({ role: 'specialist' })
  expect(fake.restrictions).toEqual([{ allow: baseNames }])
  expect(fake.ctx.tools.definitions).not.toHaveBeenCalled()
  expect(fake.sections).toHaveLength(1)
  fake.setContextTool('team_task_get', undefined)
  expect(fake.sections[0]!.text({})).toContain('Assess the supplied material independently')
  fake.setContextTool('team_task_get', definition('team_task_get'))
  expect(fake.sections[0]!.text({})).toContain('Read the assigned task and current revisions')

  const allowed = fake.tools.get('team_task_list')!
  const foreign = definition('foreign')
  expect(fake.describe([allowed, foreign]).schemas.map(schema => schema.name)).toEqual(['team_task_list'])

  fake.ctx.tools.executable.mockReturnValue(allowed)
  expect(fake.callGuard({ agent: fake.tools.get('team_task_list'), name: 'team_task_list' })).toBeUndefined()
  fake.ctx.tools.executable.mockReturnValue(undefined)
  expect(fake.callGuard({ agent: fake.tools.get('team_task_list'), name: 'team_task_list' }))
    .toBe('This tool is unavailable to the selected teammate.')
  expect(fake.callGuard({ agent: undefined, name: 'team_task_list' }))
    .toBe('This tool is unavailable to the selected teammate.')
  fake.ctx.tools.executable.mockReturnValue(foreign)
  expect(fake.callGuard({ agent: fake.tools.get('team_task_list'), name: 'foreign' }))
    .toBe('This tool is unavailable to the selected teammate.')
})

it('grants code and writer specialists their preset shell while denying unrelated tools', () => {
  const fake = nonCoordinatorFake({
    role: 'code',
    extraDefinitions: [definition('foreign')],
  })
  expect(fake.restrictions).toHaveLength(1)
  const deny = (fake.restrictions[0] as { deny: string[] }).deny
  expect(deny).toContain('foreign')
  expect(fake.ctx.tools.definitions).toHaveBeenCalled()
  expect(fake.describe([fake.tools.get('team_task_list')!, fake.shellTool, definition('foreign')])
    .schemas.map(schema => schema.name)).toEqual(['team_task_list', shellName])

  fake.setShellLookup(undefined)
  expect(fake.describe([fake.shellTool]).schemas).toEqual([])
  fake.setShellLookup(fake.shellTool)

  fake.ctx.tools.executable.mockReturnValue(fake.shellTool)
  expect(fake.callGuard({ agent: fake.tools.get('team_task_list'), name: shellName })).toBeUndefined()
  const foreignTool = definition('foreign')
  fake.ctx.tools.executable.mockReturnValue(foreignTool)
  expect(fake.callGuard({ agent: fake.tools.get('team_task_list'), name: 'foreign' }))
    .toBe('This tool is unavailable to the selected teammate.')

  const writer = nonCoordinatorFake({ role: 'writer' })
  expect(writer.tools.has('team_task_commit')).toBe(true)
  expect(writer.ctx.tools.definitions).toHaveBeenCalled()
})

it('selects pwsh as the preset shell on Windows', () => {
  const descriptor = Object.getOwnPropertyDescriptor(process, 'platform')
  Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
  try {
    const fake = nonCoordinatorFake({ role: 'specialist' })
    expect(fake.restrictions).toEqual([{ allow: baseNames }])
  } finally {
    if (descriptor !== undefined) Object.defineProperty(process, 'platform', descriptor)
  }
})

it('does not install a deny restriction when code specialists see only their allowed tools', () => {
  const fake = nonCoordinatorFake({ role: 'code', onlyTools: true, shellAvailable: false })
  expect(fake.restrictions).toEqual([])
  expect(fake.ctx.tools.definitions).toHaveBeenCalled()
})
