/** Conditional registrations share step admission with direct and nested execution. */
import { executeModelToolFixture, executeToolFixture } from '@ocean/ocean-tool-testkit'
import * as NativeToolExecutor from '@ocean/ocean-tool-executor-native'
import { afterEach, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@ocean/ocean-agent'
import { ToolCallId } from '@ocean/ocean-llm'
import { createScope, type Scope } from '@ocean/ocean-scope'
import { SessionId } from '@ocean/ocean-session'
import SystemPrompt from '@ocean/ocean-system-prompt'
import ToolRuntime, { defineTool, TOOL_ABORTED_BEFORE_DISPATCH, ToolActivationError } from '@ocean/ocean-tools'
import type { ToolExecutionInput, ToolExecutionResult } from '@ocean/ocean-tools'

const TEST_MODEL_SELECTION = { provider: 'test', model: 'test' }
const contexts: Context[] = []
afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

async function setup() {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolExecutor)
  const agent = { id: SessionId('activation') } as Agent
  let scope!: Scope
  await ctx.plugin(Object.assign((inner: Context) => { scope = createScope(inner, agent) }, { inject: ['tools'] }))
  const controller = new AbortController()
  let calls = 0
  const tool = defineTool({
    name: 'conditional', description: 'A conditional operation.', parameters: {},
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    async execute() { calls++; return 'done' },
  })
  const input = { agent, name: tool.name, arguments: {}, callId: ToolCallId('call'), signal: controller.signal }
  const execute = (overrides: Partial<ToolExecutionInput> = {}): Promise<ToolExecutionResult> =>
    executeToolFixture(ctx, { ...input, ...overrides })
  const resolve = () => ctx.tools.resolve({ agent, modelSelection: TEST_MODEL_SELECTION, signal: controller.signal })
  return { ctx, agent, scope, controller, tool, input, execute, resolve, calls: () => calls }
}

it('activates and deactivates a registered tool without allowing historical calls', async () => {
  const h = await setup()
  let enabled = false
  h.ctx.tools.register(h.tool, { when: () => enabled })
  const unavailable = await h.resolve()
  expect(h.ctx.tools.schemas(h.agent, unavailable)).toEqual([])
  enabled = true
  expect((await h.execute({ toolSet: unavailable })).error?.info?.code).toBe('UNKNOWN_TOOL')
  expect((await h.execute()).error?.info?.code).toBe('UNKNOWN_TOOL')
  const available = await h.resolve()
  expect(h.ctx.tools.schemas(h.agent, available).map(tool => tool.name)).toEqual(['conditional'])
  expect((await h.execute({ toolSet: available })).isError).toBe(false)
  enabled = false
  const disabled = await h.resolve()
  expect((await h.execute({ toolSet: disabled })).error?.info?.code).toBe('UNKNOWN_TOOL')
  expect(h.calls()).toBe(1)
})

it('applies a batch admission to the calls its executor runs', async () => {
  const h = await setup()
  h.ctx.tools.register(h.tool, { when: () => true })
  const toolSet = await h.resolve()
  expect((await executeModelToolFixture(h.ctx, { ...h.input, toolSet })).isError).toBe(false)
  expect((await executeModelToolFixture(h.ctx, h.input)).error?.info?.code).toBe('UNKNOWN_TOOL')
  expect(h.calls()).toBe(1)
})

it('keeps admissions specific to the requesting agent', async () => {
  const h = await setup()
  h.ctx.tools.register(h.tool, { when: () => true })
  const toolSet = await h.resolve()
  const other = { id: SessionId('other') } as Agent
  expect((await h.execute({ agent: other, toolSet })).error?.info?.code).toBe('UNKNOWN_TOOL')
  expect(h.calls()).toBe(0)
})

it('applies live restrictions and closes step admission permanently', async () => {
  const h = await setup()
  h.ctx.tools.register(h.tool, { when: () => true })
  const toolSet = await h.resolve()
  const lift = h.scope.ctx.tools.restrict({ deny: ['conditional'] })
  expect((await h.execute({ toolSet })).error?.info?.code).toBe('UNKNOWN_TOOL')
  lift()
  expect((await h.execute({ toolSet })).isError).toBe(false)
  toolSet.dispose()
  expect(h.ctx.tools.schemas(h.agent, toolSet)).toEqual([])
  expect((await h.execute({ toolSet })).error?.info?.code).toBe('UNKNOWN_TOOL')
  expect(h.calls()).toBe(1)
})

it('settles calls of a cancelled step through cancellation with their finalizers', async () => {
  const h = await setup()
  h.ctx.tools.register({ ...h.tool, finalizeContent: () => [{ type: 'text', text: 'finalized' }] }, { when: () => true })
  const toolSet = await h.resolve()
  h.controller.abort()
  const result = await h.execute({ toolSet })
  expect(result.error?.info?.code).toBe(TOOL_ABORTED_BEFORE_DISPATCH)
  expect(result.content).toEqual([{ type: 'text', text: 'finalized' }])
  expect(h.calls()).toBe(0)
})

it('reports a wrapper result completed at cancellation as cancelled rather than unknown', async () => {
  const h = await setup()
  h.ctx.tools.register(h.tool, { when: () => true })
  const toolSet = await h.resolve()
  h.ctx.on('tools/execute', async () => {
    h.controller.abort()
    return { isError: false, value: 'wrapped', content: [{ type: 'text', text: 'wrapped' }] }
  })
  expect((await h.execute({ toolSet })).error?.info?.code).toBe(TOOL_ABORTED_BEFORE_DISPATCH)
})

it('does not substitute a same-name registration after admission', async () => {
  const h = await setup()
  const unregister = h.ctx.tools.register(h.tool, { when: () => true })
  const old = await h.resolve()
  unregister()
  h.ctx.tools.register(h.tool, { when: () => true })
  expect((await h.execute({ toolSet: old })).error?.info?.code).toBe('UNKNOWN_TOOL')
  expect((await h.execute({ toolSet: await h.resolve() })).isError).toBe(false)
  expect(h.calls()).toBe(1)
})

it('does not restore a registration removed during its asynchronous condition', async () => {
  const h = await setup()
  const condition = Promise.withResolvers<boolean>()
  const entered = Promise.withResolvers<undefined>()
  const unregister = h.ctx.tools.register(h.tool, { when: () => { entered.resolve(undefined); return condition.promise } })
  const pending = h.resolve()
  await entered.promise
  unregister()
  condition.resolve(true)
  const toolSet = await pending
  expect(h.ctx.tools.schemas(h.agent, toolSet)).toEqual([])
  expect((await h.execute({ toolSet })).error?.info?.code).toBe('UNKNOWN_TOOL')
  expect(h.calls()).toBe(0)
})

it('propagates cancellation after an asynchronous condition settles', async () => {
  const h = await setup()
  const condition = Promise.withResolvers<boolean>()
  h.ctx.tools.register(h.tool, { when: ({ agent, modelSelection, signal }) => {
    expect(agent).toBe(h.agent)
    expect(modelSelection).toBe(TEST_MODEL_SELECTION)
    expect(signal).toBe(h.controller.signal)
    return condition.promise
  } })
  const pending = h.resolve()
  const rejection = expect(pending).rejects.toMatchObject({ name: 'AbortError' })
  h.controller.abort()
  condition.resolve(true)
  await rejection
  expect(h.calls()).toBe(0)
})

it('reports condition failures without treating them as disabled tools', async () => {
  const h = await setup()
  const cause = new Error('credential storage unavailable')
  h.ctx.tools.register(h.tool, { when: () => { throw cause } })
  await expect(h.resolve()).rejects.toMatchObject({
    name: ToolActivationError.name, code: 'TOOL_ACTIVATION_FAILED', cause,
  })
  expect(h.calls()).toBe(0)
})

it('guides plugin selection by intent using only the tools admitted to this agent', async () => {
  const h = await setup()
  const register = (name: string, when = () => true) => h.ctx.tools.register({ ...h.tool, name }, { when })
  const remove = register('mcp__github__list_issues')
  register('mcp__github__get_issue')
  register('mcp__calendar__events')
  register('mcp__hidden__secret', () => false)
  register('plugin_manager')
  register('codex_delegate')
  const set = await h.resolve()
  const context = { scope: h.agent, agent: h.agent, toolSet: set }
  const assembly = await h.ctx.systemPrompt.assemble(context)
  const read = () => h.ctx.systemPrompt.refreshContext(assembly, context).contexts.find(c => c.name === 'tool-discovery')?.text
  expect(read()).toContain('without waiting for a plugin name')
  expect(read()).toContain('calendar (1), github (2)')
  expect(read()).toContain('Skip unrelated integrations even when their names or topics are similar.')
  expect(read()).toContain('Other available tools: codex_delegate, plugin_manager')
  expect(read()).toContain('list_bundles')
  expect(read()).not.toContain('hidden')
  remove()
  expect(read()).toContain('github (1)')
  h.scope.ctx.tools.restrict({ deny: ['mcp__github__get_issue', 'plugin_manager'] })
  expect(read()).not.toContain('github')
  expect(read()).not.toContain('list_bundles')
  expect(read()).toContain('codex_delegate')
  expect(read()).not.toContain('plugin_manager')
  set.dispose()
  expect(read()).toBe('')
})

it('omits tool names that are neither MCP server tools nor plain identifiers from discovery guidance', async () => {
  const h = await setup()
  h.ctx.tools.register({ ...h.tool, name: 'custom.tool' })
  h.ctx.tools.register({ ...h.tool, name: 'plugin_manager' })
  const set = await h.resolve()
  const context = { scope: h.agent, agent: h.agent, toolSet: set }
  const assembly = await h.ctx.systemPrompt.assemble(context)
  const text = assembly.contexts.find(entry => entry.name === 'tool-discovery')?.text
  expect(text).toContain('Other available tools: plugin_manager')
  expect(text).not.toContain('custom.tool')
  set.dispose()
})

it('keeps MCP server namespaces distinct when server and tool names contain delimiters', async () => {
  const h = await setup()
  for (const mcpServerName of ['work', 'work_', 'work__team']) {
    h.ctx.tools.register({ ...h.tool, name: `mcp__${mcpServerName}__list__items`, mcpServerName })
  }
  const toolSet = await h.resolve()
  const context = { scope: h.agent, agent: h.agent, toolSet }
  const assembly = await h.ctx.systemPrompt.assemble(context)
  expect(assembly.contexts.find(entry => entry.name === 'tool-discovery')?.text)
    .toContain('work (1), work_ (1), work__team (1)')
  expect(assembly.tools).toHaveLength(3)
  for (const schema of assembly.tools) expect(schema).not.toHaveProperty('mcpServerName')
  toolSet.dispose()
})

it('excludes late integrations hidden by the specialist executor, including on context refresh', async () => {
  const h = await setup()
  class Specialist extends NativeToolExecutor.NativeToolExecutor {
    override describe(tools: Parameters<NativeToolExecutor.NativeToolExecutor['describe']>[0]) {
      return super.describe(tools.filter(tool => tool.name === 'calendar'))
    }
  }
  h.scope.ctx.tools.setExecutor(new Specialist(h.ctx))
  for (const name of ['calendar', 'mcp__private__read', 'plugin_manager']) h.ctx.tools.register({ ...h.tool, name })
  const toolSet = await h.resolve()
  const context = { scope: h.agent, agent: h.agent, toolSet }
  const assembly = await h.ctx.systemPrompt.assemble(context)
  for (const prompt of [assembly, h.ctx.systemPrompt.refreshContext(assembly, context)]) {
    const text = prompt.contexts.find(entry => entry.name === 'tool-discovery')?.text
    expect(text).toContain('calendar')
    expect(text).not.toContain('private')
    expect(text).not.toContain('plugin_manager')
  }
  toolSet.dispose()
})
