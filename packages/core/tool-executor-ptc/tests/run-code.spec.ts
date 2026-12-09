import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@ocean/ocean-agent'
import { provideWorkingDirectoryFixture } from '@ocean/ocean-agent-loop-testkit'
import { brandString } from '@ocean/ocean-brand'
import { createUserMessage, ToolCallId, type ContentBlock } from '@ocean/ocean-llm'
import { PtcRuntime, type PtcOutput, type PtcRunRequest, type PtcRunResult, type PtcRunSpec } from '@ocean/ocean-ptc-runtime'
import SandboxPolicy from '@ocean/ocean-sandbox-policy'
import SessionStore, { SessionId } from '@ocean/ocean-session'
import SessionProjections from '@ocean/ocean-session-projection'
import SystemPrompt from '@ocean/ocean-system-prompt'
import { NativeToolExecutor } from '@ocean/ocean-tool-executor-native'
import ToolRuntime, { defineTool, type ToolDefinition } from '@ocean/ocean-tools'
import ApprovalService, { type ApprovalOutcome } from '@ocean/ocean-user-approval'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { createRunCodeTool, RunCodeConfig } from '../src/run-code.ts'

class ControlledRuntime extends PtcRuntime {
  readonly language = 'typescript'
  readonly isolation = 'fixture'
  override get retainsState() { return true }
  override get programFormat() { return 'repl' as const }
  override get executionInstructions() { return 'Top-level await is supported; the last expression is returned.' }
  override get timeout() { return { defaultMs: 120_000, maxMs: 600_000 } }
  behavior: (spec: PtcRunSpec) => Promise<PtcRunResult> = async () => ({ output: [] })

  resolve(request: PtcRunRequest): PtcRunSpec {
    return { ...request, cwd: request.cwd ?? process.cwd(), timeoutMs: request.timeoutMs ?? this.timeout.defaultMs }
  }

  run(spec: PtcRunSpec): Promise<PtcRunResult> { return this.behavior(spec) }
}

function privateTool(execute = vi.fn(async () => 'private result')) {
  return defineTool({
    name: 'cua', description: 'Operate the test computer.', parameters: {},
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    execute,
  })
}

async function setup(definition: ToolDefinition, limits?: Partial<RunCodeConfig>) {
  const ctx = new Context()
  const runtimeContext = new Context()
  const agentContext = new Context()
  onTestFinished(async () => {
    await ctx.fiber.dispose()
    await agentContext.fiber.dispose()
    await runtimeContext.fiber.dispose()
  })
  provideWorkingDirectoryFixture(ctx)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjections)
  ctx.tools.setExecutor(new NativeToolExecutor(ctx))
  await runtimeContext.plugin(ControlledRuntime)
  const runtime = runtimeContext.ptcRuntime as ControlledRuntime
  const session = ctx.sessions.create(SessionId('private-program'))
  session.append('turn/start', { turn: 1 })
  const agent = { ctx: agentContext, id: session.id, session } as Agent
  const fiber = await ctx.plugin(Object.assign((owner: Context) => {
    owner.tools.register(createRunCodeTool(owner, {
      name: 'cua_run_code', description: 'Run computer operations through cua.',
      runtime, tools: [definition],
      ...limits === undefined ? {} : { limits },
    }))
  }, { inject: ['tools'] }))
  const execute = async (args: Record<string, unknown> = {}, name = 'cua_run_code', signal = new AbortController().signal) => {
    const toolSet = await ctx.tools.resolve({ agent, modelSelection: { provider: 'test', model: 'test' }, signal })
    try {
      return await ctx.tools.execute({
        calls: [{ type: 'tool-call', id: ToolCallId('program'), name, arguments: JSON.stringify({ code: 'await cua.inspect()', description: 'Inspect the current computer', ...args }) }],
        agent, toolSet, signal,
      })
    } finally { toolSet.dispose() }
  }
  return { ctx, runtime, agent, agentContext, session, fiber, execute }
}

describe('registered program tool factory', () => {
  it('closes a retained middleware continuation before it can enter the program', async () => {
    const { ctx, runtime, execute } = await setup(privateTool())
    const program = vi.spyOn(runtime, 'run')
    const inner = vi.fn()
    let resume!: () => Promise<unknown>
    ctx.on('tools/execute', async (_exec, next) => {
      resume = next
      return { isError: false, value: { logs: [] }, content: [] }
    })
    ctx.on('tools/execute', (_exec, next) => { inner(); return next() })
    await execute()
    await expect(resume()).rejects.toThrow()
    expect(inner).not.toHaveBeenCalled()
    expect(program).not.toHaveBeenCalled()
  })

  it.each([false, true])('does not admit a re-registration into the prepared model step (same object: %s)', async (same) => {
    const { ctx, runtime, execute } = await setup(privateTool())
    const make = () => createRunCodeTool(ctx, { name: 'reload_program', description: 'Fixture', runtime, tools: [] })
    const original = make(), remove = ctx.tools.register(original)
    const entered = Promise.withResolvers<undefined>(), release = Promise.withResolvers<undefined>()
    const body = vi.spyOn(runtime, 'run')
    ctx.on('tools/pre-execute', async (_exec, next) => { entered.resolve(undefined); await release.promise; return next() })
    const pending = execute({}, 'reload_program')
    try {
      await entered.promise
      remove(); ctx.tools.register(same ? original : make())
    } finally { release.resolve(undefined); await pending }
    expect((await pending).results[0]?.result.error?.info?.code).toBe('UNKNOWN_TOOL')
    expect(body).not.toHaveBeenCalled()
  })

  it('keeps the root owner pending until both admitted programs finish cleanup', async () => {
    const { ctx, runtime } = await setup(privateTool())
    const entered = [Promise.withResolvers<undefined>(), Promise.withResolvers<undefined>()] as const
    const aborted = [Promise.withResolvers<undefined>(), Promise.withResolvers<undefined>()] as const
    const release = [Promise.withResolvers<undefined>(), Promise.withResolvers<undefined>()] as const
    let count = 0
    runtime.behavior = async (spec) => {
      const index = count++
      spec.signal!.addEventListener('abort', () => { aborted[index]!.resolve(undefined) }, { once: true })
      entered[index]!.resolve(undefined); await release[index]!.promise
      return { output: [] }
    }
    const run = () => ctx.tools.execute({ calls: [{ type: 'tool-call', id: ToolCallId('same'), name: 'cua_run_code', arguments: JSON.stringify({ code: 'x', description: 'fixture' }) }], signal: new AbortController().signal })
    const calls = [run(), run()] as const
    let disposed = false
    let unloading: Promise<void> | undefined
    try {
      await Promise.all(entered.map(item => item.promise))
      unloading = ctx.fiber.dispose().then(() => { disposed = true })
      await Promise.all(aborted.map(item => item.promise))
      release[0].resolve(undefined); await Promise.race(calls)
      expect(disposed).toBe(false)
    } finally {
      for (const item of release) item.resolve(undefined)
      await Promise.allSettled(calls); await unloading
    }
    expect(disposed).toBe(true)
  })

  it('keeps caller cancellation before the body when an awaited pre-policy delegates', async () => {
    const { ctx, runtime, execute } = await setup(privateTool())
    const entered = Promise.withResolvers<undefined>(), release = Promise.withResolvers<undefined>()
    const caller = new AbortController(), body = vi.spyOn(runtime, 'run')
    ctx.on('tools/pre-execute', async (_exec, next) => { entered.resolve(undefined); await release.promise; return next() })
    const running = execute({}, 'cua_run_code', caller.signal)
    try { await entered.promise; caller.abort() } finally { release.resolve(undefined); await running }
    expect((await running).results[0]?.result.error?.info?.code).toBe('ABORTED_BEFORE_DISPATCH')
    expect(body).not.toHaveBeenCalled()
  })

  it('runs later post-policy after a detached around listener cancels the body', async () => {
    const { ctx, runtime, execute } = await setup(privateTool())
    const entered = Promise.withResolvers<undefined>()
    runtime.behavior = async (spec) => {
      const aborted = Promise.withResolvers<undefined>()
      spec.signal!.addEventListener('abort', () => { aborted.resolve(undefined) }, { once: true })
      entered.resolve(undefined); await aborted.promise
      return { output: [] }
    }
    ctx.on('tools/execute', async (_exec, next) => { void next(); await entered.promise; return { isError: false, value: { logs: [] }, content: [] } })
    ctx.on('tools/post-execute', (_exec, _result, next) => next())
    ctx.on('tools/post-execute', async (_exec, result) => {
      expect(result.error?.info?.code).toBe('ABORTED')
      return { kind: 'block', feedback: [], info: { name: 'Policy', code: 'AFTER_CANCEL' } }
    })
    expect((await execute()).results[0]?.result.error?.info?.code).toBe('AFTER_CANCEL')
  })

  it('aborts a detached delegate waiting on a replaced signal and joins its cleanup', async () => {
    const { ctx, runtime, execute } = await setup(privateTool())
    const program = vi.spyOn(runtime, 'run')
    const replacement = new AbortController()
    const cancelled = Promise.withResolvers<undefined>()
    const cleanup = Promise.withResolvers<undefined>()
    let delegated: object | undefined
    let finished = false
    ctx.on('tools/execute', async (exec, next) => {
      delegated = exec
      exec.signal = replacement.signal
      return await next()
    })
    ctx.on('tools/execute', async (_exec, next) => {
      void next()
      return { isError: false, value: { logs: [] }, content: [] }
    })
    ctx.on('tools/execute', async (exec) => {
      expect(exec).toBe(delegated)
      expect(exec.signal).not.toBe(replacement.signal)
      exec.signal.addEventListener('abort', () => { cancelled.resolve(undefined) }, { once: true })
      await cleanup.promise
      return { isError: false, value: { logs: [] }, content: [] }
    })
    const running = execute().then(() => { finished = true })
    try {
      await cancelled.promise
      expect(finished).toBe(false)
      expect(replacement.signal.aborted).toBe(false)
    } finally { cleanup.resolve(undefined); await running }
    expect(program).not.toHaveBeenCalled()
  })

  it('waits for a detached nested middleware cleanup before settling its program', async () => {
    const { ctx, runtime, execute } = await setup(privateTool())
    const entered = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    const order: string[] = []
    ctx.on('tools/execute', async (exec, next) => {
      if (exec.name !== 'cua') return next()
      void next()
      await entered.promise
      return { isError: false, value: 'wrapped', content: [] }
    })
    ctx.on('tools/execute', async (exec, next) => {
      const result = await next()
      if (exec.name === 'cua') {
        entered.resolve(undefined)
        await release.promise
        order.push('cleanup')
      }
      return result
    })
    runtime.behavior = async (request) => {
      try { await request.bindings[0]!.functions.cua!({}) } finally { order.push('binding') }
      return { output: [] }
    }
    const running = execute()
    try { await entered.promise } finally { release.resolve(undefined); await running }
    expect(order).toEqual(['cleanup', 'binding'])
  })

  it('uses the explicit runtime and binds only private definitions under native execution', async () => {
    const body = vi.fn(async () => 'private result')
    const definition = privateTool(body)
    const { ctx, runtime, agent, execute } = await setup(definition)
    const unrelated = vi.fn(async () => 'unrelated')
    ctx.tools.register({ ...privateTool(unrelated), name: 'other' })
    expect(ctx.get('ptcRuntime')).toBeUndefined()
    expect(ctx.tools.get('cua')).toBeUndefined()
    expect((await execute({}, 'cua')).results[0]?.result).toMatchObject({ isError: true, error: { info: { code: 'UNKNOWN_TOOL' } } })
    const schema = ctx.tools.schemas().find(tool => tool.name === 'cua_run_code')!
    expect(schema.description).toContain('Run computer operations through cua.')
    expect(schema.description).toContain(runtime.executionInstructions)
    expect(JSON.stringify(schema.parameters)).toContain('Default 120000; capped at 600000')
    runtime.behavior = async (request) => {
      expect(request.program).toBe('await cua.inspect()')
      expect(request.stateOwner).toBe(agent)
      expect(Object.keys(request.bindings[0]!.functions)).toEqual(['cua'])
      expect(request.discardCompletion).toBe(true)
      expect(await request.bindings[0]!.functions.cua!({})).toBe('private result')
      return { output: [{ type: 'text', text: 'private result' }] }
    }
    expect((await execute()).results[0]?.result).toMatchObject({ isError: false, value: { logs: ['private result'] } })
    expect(body).toHaveBeenCalledOnce()
    expect(unrelated).not.toHaveBeenCalled()
    expect(Object.isFrozen(definition.parameters)).toBe(false)
  })

  it('preserves approval rejection and guard identity for unregistered nested tools', async () => {
    const body = vi.fn(async () => 'private result')
    const { ctx, runtime, session, execute } = await setup(privateTool(body))
    await ctx.plugin(ApprovalService, { policy: 'ask' })
    let approval: ApprovalOutcome = 'rejected'
    let guarded = false
    ctx.on('approval/request', () => Promise.resolve(approval))
    ctx.on('tools/pre-execute', (exec, next) => exec.name === 'cua'
      ? Promise.resolve({ kind: 'ask', reason: 'Confirm computer operation' }) : next())
    ctx.tools.guard(exec => exec.name === 'cua' && guarded
      ? { reason: 'Computer operation blocked', info: { name: 'ComputerGuardError', code: 'COMPUTER_BLOCKED' } } : undefined)
    runtime.behavior = async (request) => {
      await expect(request.bindings[0]!.functions.cua!({})).rejects.toThrow()
      return { output: [] }
    }
    expect((await execute()).results[0]?.result.isError).toBe(false)
    approval = 'allowed-once'
    guarded = true
    expect((await execute()).results[0]?.result.isError).toBe(false)
    expect(body).not.toHaveBeenCalled()
    expect(session.snapshotEvents().filter(event => event.type === 'tool/ptc-dispatch').map(event => event.data.error))
      .toEqual([{ name: 'ApprovalError', code: 'APPROVAL_REJECTED' }, { name: 'ComputerGuardError', code: 'COMPUTER_BLOCKED' }])
  })

  it('uses its own name for escalation and omits the retained owner', async () => {
    const { ctx, runtime, execute } = await setup(privateTool())
    await ctx.plugin(SandboxPolicy, { mode: 'read-only', workspaceRoot: process.cwd() })
    await ctx.plugin(ApprovalService, { policy: 'ask' })
    vi.spyOn(runtime, 'sandboxMode', 'get').mockReturnValue('read-only')
    const requested: string[] = []
    ctx.on('approval/request', (request) => {
      requested.push(request.toolName)
      return Promise.resolve<ApprovalOutcome>('allowed-once')
    })
    runtime.behavior = async (request) => {
      expect(request.stateOwner).toBeUndefined()
      expect(request.sandboxPolicy?.mode).toBe('workspace-write')
      return { output: [], sandbox: { mode: 'workspace-write', denied: true } }
    }
    const result = (await execute({ sandbox_permissions: 'workspace-write', justification: 'Write computer output' })).results[0]!.result
    expect(result.isError).toBe(false)
    expect(requested).toEqual(['cua_run_code'])
    expect(JSON.stringify(result.content)).toContain('Nested tools retain their own policies and approvals')
  })

  it('projects image output with the registered runtime escalation guidance', async () => {
    type Attachment = Extract<ContentBlock, { type: 'image' }>['attachment']
    const image: Extract<PtcOutput, { type: 'image' }> = { type: 'image', attachment: {
      attachmentId: brandString<Attachment['attachmentId']>('sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'),
      mediaType: 'image/png', width: 1, height: 1, bytes: 1,
    } }
    const { ctx, runtime, execute } = await setup(privateTool())
    await ctx.plugin(SandboxPolicy, { mode: 'read-only', workspaceRoot: process.cwd() })
    vi.spyOn(runtime, 'sandboxMode', 'get').mockReturnValue('read-only')
    runtime.behavior = async () => ({ output: [image], sandbox: { mode: 'read-only', denied: true } })

    const result = (await execute()).results[0]!.result

    expect(result.isError).toBe(false)
    // The guidance comes from the registered runtime, not a registry lookup:
    // this context has no visible ptcRuntime service.
    expect(ctx.get('ptcRuntime')).toBeUndefined()
    expect(result.content).toEqual([image, { type: 'text', text: 'The read-only file sandbox denied an operation.'
      + ' A sandbox escalation approves this complete program for one execution only.'
      + ' Nested tools retain their own policies and approvals.'
      + ' Request wider access only after evidence of a denial.'
      + ' Earlier effects may already have completed: inspect them before explicitly retrying.'
      + ' Programs are never replayed automatically.' }])
  })

  it('records nested results while forwarding images and deferred context from private tools', async () => {
    type Attachment = Extract<ContentBlock, { type: 'image' }>['attachment']
    const image: ContentBlock = { type: 'image', attachment: {
      attachmentId: brandString<Attachment['attachmentId']>('sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'),
      mediaType: 'image/png', width: 1, height: 1, bytes: 1,
    } }
    const definition = defineTool({
      name: 'capture', description: 'Capture the test computer.', parameters: {},
      output: {
        schema: { type: 'string' }, render: () => [image], presentationMeta: () => ({ screen: 1 }),
      },
      execute: async (_args, exec) => {
        exec.deferContext(createUserMessage({ source: { kind: 'ptc-mode' }, content: [{ type: 'text', text: 'capture context' }] }))
        exec.concludeTurn()
        return 'raw snapshot'
      },
    })
    const { ctx, runtime, session, execute } = await setup(definition)
    ctx.on('tools/ptc-dispatch-log', async () => [{ type: 'text', text: 'durable screenshot preview' }])
    runtime.behavior = async (request) => {
      expect(await request.bindings[0]!.functions.capture!({})).toBe('raw snapshot')
      return { output: [{ type: 'text', text: 'inspection complete' }] }
    }
    const batch = await execute()
    expect(batch.results[0]?.result.content).toEqual([{ type: 'text', text: 'inspection complete' }])
    expect(batch.concluded).toBe(true)
    expect(batch.additionalContexts.map(context => context.content)).toEqual([[image], [{ type: 'text', text: 'capture context' }]])
    const events = session.snapshotEvents().filter(event => event.type === 'tool/ptc-dispatch-start' || event.type === 'tool/ptc-dispatch')
    expect(events.map(event => event.type)).toEqual(['tool/ptc-dispatch-start', 'tool/ptc-dispatch'])
    expect(events[1]?.data).toMatchObject({
      rootCallId: 'program', parentCallId: 'program', subCallId: 'program:ptc:1', name: 'capture', arguments: {},
      isError: false, content: [{ type: 'text', text: 'durable screenshot preview' }], meta: { screen: 1 },
    })
  })

  it('cancels on owner disposal and awaits nested cleanup before releasing the factory', async () => {
    const entered = Promise.withResolvers<undefined>()
    const aborted = Promise.withResolvers<undefined>()
    const cleanup = Promise.withResolvers<undefined>()
    const definition = defineTool({
      name: 'cua', description: 'Wait for computer cleanup.', parameters: {},
      output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
      execute: async (_args, exec) => {
        exec.signal.addEventListener('abort', () => { aborted.resolve(undefined) }, { once: true })
        entered.resolve(undefined)
        await cleanup.promise
        return 'cleaned'
      },
    })
    const { ctx, runtime, agent, agentContext, session, fiber, execute } = await setup(definition)
    const release = vi.spyOn(runtime, 'release')
    runtime.behavior = async (request) => {
      void request.bindings[0]!.functions.cua!({}).catch(() => undefined)
      await new Promise<void>((resolve) => {
        request.signal?.addEventListener('abort', () => { resolve() }, { once: true })
      })
      return { output: [], error: { kind: 'abort', message: 'runtime cancelled' } }
    }
    const running = execute()
    let disposing: Promise<void> | undefined
    try {
      await entered.promise
      let disposed = false
      disposing = fiber.dispose().then(() => { disposed = true })
      await aborted.promise
      expect(disposed).toBe(false)
      expect(session.snapshotEvents().filter(event => event.type === 'tool/ptc-dispatch')).toHaveLength(0)
      cleanup.resolve(undefined)
      expect((await running).results[0]?.result).toMatchObject({ isError: true, error: { info: { code: 'CODE_RUN_FAILED' } } })
      await disposing
      expect(ctx.tools.get('cua_run_code')).toBeUndefined()
      expect(session.snapshotEvents().filter(event => event.type === 'tool/ptc-dispatch')).toMatchObject([
        { data: { isError: true, error: { name: 'AbortError', code: 'ABORTED' } } },
      ])
      await agentContext.fiber.dispose()
      expect(release).toHaveBeenCalledExactlyOnceWith(agent)
    } finally {
      cleanup.resolve(undefined)
      await running
      await disposing
    }
  })

  it('applies configurable call allowances using the registered tool name', async () => {
    const body = vi.fn(async () => 'private result')
    const { runtime, session, execute } = await setup(privateTool(body), { maxSubCallsPerMinute: 60, maxParallelSubCalls: 1 })
    runtime.behavior = async (request) => {
      await request.bindings[0]!.functions.cua!({})
      await expect(request.bindings[0]!.functions.cua!({})).rejects.toThrow('cua_run_code exceeded its limit of 1 tool calls')
      return { output: [], error: { kind: 'abort', message: 'allowance exhausted' } }
    }
    const result = (await execute({ timeoutMs: 1000 })).results[0]!.result
    expect(result).toMatchObject({ isError: true, error: { info: { code: 'CODE_RUN_FAILED' } } })
    expect(JSON.stringify(result.content)).toContain('smaller cua_run_code calls')
    expect(body).toHaveBeenCalledOnce()
    expect(session.snapshotEvents().filter(event => event.type === 'tool/ptc-dispatch-start')).toHaveLength(1)
  })

  it('rejects duplicate private bindings and invalid limits before registering effects', async () => {
    const definition = privateTool()
    const { ctx, runtime } = await setup(definition)
    const options = { name: 'duplicate_program', description: 'Duplicate bindings.', runtime, tools: [definition, definition] }
    expect(() => createRunCodeTool(ctx, options)).toThrow('duplicate binding cua')
    expect(() => createRunCodeTool(ctx, { ...options, tools: [definition], limits: { maxParallelSubCalls: 0 } })).toThrow()
    expect(RunCodeConfig({})).toEqual({ maxSubCallsPerMinute: 1024, maxParallelSubCalls: 10 })
    expect(ctx.tools.get('duplicate_program')).toBeUndefined()
  })
})
