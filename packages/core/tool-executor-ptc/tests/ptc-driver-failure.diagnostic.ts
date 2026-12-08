import { Context } from '@deepseek-ai/cordis'
import { ToolCallId } from '@ocean/ocean-llm'
import { PtcRuntime, type PtcRunRequest, type PtcRunResult, type PtcRunSpec } from '@ocean/ocean-ptc-runtime'
import SystemPrompt from '@ocean/ocean-system-prompt'
import { NativeToolExecutor } from '@ocean/ocean-tool-executor-native'
import Tools, { defineTool, type ToolExecutionResult, type ToolRunContext } from '@ocean/ocean-tools'
import { ToolExecutionPipeline, type ScheduledToolDispatch } from '@ocean/ocean-tools/pipeline'
import { expect, it } from 'vitest'
import { PtcCalls } from '../src/ptc-calls.ts'
import { createRunCodeTransport } from '../src/ptc.ts'

class ScriptRuntime extends PtcRuntime {
  readonly language = 'typescript'
  readonly isolation = 'fixture'
  behavior: (spec: PtcRunSpec) => Promise<PtcRunResult> = async () => ({ output: [] })
  resolve(request: PtcRunRequest): PtcRunSpec { return { ...request, cwd: process.cwd(), timeoutMs: null } }
  run(spec: PtcRunSpec): Promise<PtcRunResult> { return this.behavior(spec) }
}

class FaultPipeline extends ToolExecutionPipeline {
  readonly entered = Promise.withResolvers<undefined>()
  completeCalls = 0
  abandonCalls = 0
  constructor(ctx: Context, private readonly fault: boolean) { super(ctx) }

  override async complete(exec: ToolRunContext, outcome: ScheduledToolDispatch): Promise<ToolExecutionResult> {
    if (this.fault && exec.name === 'leaf') {
      this.completeCalls++
      process.stdout.write('DRIVER_DIAGNOSTIC {"event":"complete-fault"}\n')
      throw new Error('private complete fault')
    }
    return super.complete(exec, outcome)
  }

  override abandon(exec: ToolRunContext): void {
    super.abandon(exec)
    if (this.fault && exec.name === 'leaf') {
      this.abandonCalls++
      this.entered.resolve(undefined)
      process.stdout.write('DRIVER_DIAGNOSTIC {"event":"abandon-fault"}\n')
      throw new Error('private abandon fault')
    }
  }
}

async function bounded<T>(work: Promise<T>, stage: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      work,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => { reject(new Error(`${stage} did not settle`)) }, 15000)
      }),
    ])
  } finally { if (timer !== undefined) clearTimeout(timer) }
}

async function runDiagnostic(fault: boolean): Promise<void> {
  const ctx = new Context()
  const release = Promise.withResolvers<undefined>()
  let effects = 0
  let binding: Promise<'resolved' | 'rejected'> | undefined
  let outer: Promise<ToolExecutionResult> | undefined
  try {
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(Tools)
    await ctx.plugin(ScriptRuntime)
    ctx.tools.setExecutor(new NativeToolExecutor(ctx))
    const runtime = ctx.ptcRuntime as ScriptRuntime
    const pipeline = new FaultPipeline(ctx, fault)
    const leaf = defineTool({
      name: 'leaf', description: 'Run a controlled test operation.', parameters: {},
      output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
      async execute() { effects++; process.stdout.write('DRIVER_DIAGNOSTIC {"event":"leaf-effect"}\n'); return 'leaf value' },
    })
    ctx.tools.register(leaf)
    const transport = createRunCodeTransport(ctx, pipeline, { maxSubCallsPerMinute: 100, maxParallelSubCalls: 1 }, new PtcCalls(ctx), {
      name: 'diagnostic_program', description: 'Run the diagnostic.', runtime, tools: [leaf],
    })
    ctx.tools.register(transport)
    runtime.behavior = async (spec) => {
      binding = spec.bindings[0]!.functions.leaf!({}).then(
        () => { process.stdout.write('DRIVER_DIAGNOSTIC {"event":"binding","outcome":"resolved"}\n'); return 'resolved' as const },
        () => { process.stdout.write('DRIVER_DIAGNOSTIC {"event":"binding","outcome":"rejected"}\n'); return 'rejected' as const },
      )
      if (fault) await release.promise
      else await binding
      return { output: [] }
    }
    outer = ctx.tools.execute({
      signal: new AbortController().signal,
      calls: [{ type: 'tool-call', id: ToolCallId('driver-diagnostic'), name: 'diagnostic_program',
        arguments: JSON.stringify({ code: 'fixture', description: 'Run diagnostic program.' }) }],
    }).then((batch) => {
      const result = batch.results[0]!.result
      process.stdout.write(`DRIVER_DIAGNOSTIC ${JSON.stringify({ event: 'outer', outcome: result.isError ? 'error' : 'success', code: result.error?.info?.code ?? null })}\n`)
      return result
    }, (error: unknown) => {
      process.stdout.write('DRIVER_DIAGNOSTIC {"event":"outer","outcome":"rejected"}\n')
      throw error
    })
    if (fault) {
      await bounded(pipeline.entered.promise, 'fault injection')
      expect(pipeline.completeCalls).toBe(1)
      expect(pipeline.abandonCalls).toBe(1)
      expect(effects).toBe(1)
      release.resolve(undefined)
      const result = await bounded(outer, 'outer execution')
      expect(result.error?.info?.code).toBe('PTC_DISPATCH_FAILED')
      expect(JSON.stringify(result)).not.toContain('private')
      expect(binding).toBeDefined()
      expect(await bounded(binding!, 'binding')).toBe('rejected')
    } else {
      const result = await bounded(outer, 'control execution')
      expect(effects).toBe(1)
      expect(await bounded(binding!, 'control binding')).toBe('resolved')
      expect(result.isError).toBe(false)
    }
  } finally {
    release.resolve(undefined)
    await bounded(ctx.fiber.dispose(), 'context disposal')
  }
}

it('driver diagnostic control', () => runDiagnostic(false), 60000)
it('driver diagnostic injected commit failure', () => runDiagnostic(true), 60000)
