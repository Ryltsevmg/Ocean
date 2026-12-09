import { Context } from '@deepseek-ai/cordis'
import { ToolCallId } from '@ocean/ocean-llm'
import SystemPrompt from '@ocean/ocean-system-prompt'
import * as NativeToolExecutor from '@ocean/ocean-tool-executor-native'
import { executeToolFixture } from '@ocean/ocean-tool-testkit'
import ToolRuntime, { TOOL_ABORTED_BEFORE_DISPATCH } from '@ocean/ocean-tools'
import { expect, it, vi } from 'vitest'
import type { EffectFrame } from '../src/effect-frame.ts'
import { ProgramLifetime, programLifetime } from '../src/program-invocation.ts'
import { ToolExecutionPipeline, type ScheduledToolDispatch } from '../src/pipeline.ts'
import type { ToolExecution } from '../src/contracts.ts'
import { defineEffectTool, protectedEffect } from '../src/schema.ts'

const warning = 'Outcome unknown. Check the affected state before retrying.'
const unknown = {
  isError: true,
  error: { message: warning, info: { name: 'HarnessError', code: 'TOOL_EFFECT_OUTCOME_UNKNOWN' } },
  content: [{ type: 'text' as const, text: warning }],
}

/** One protected call whose body decides through `apply` whether to mark an effect. */
function registerProbe(ctx: Context, apply: (args: { mark: boolean }, receipt: EffectFrame) => Promise<string>): {
  tool: ReturnType<typeof defineEffectTool>
  withdraw: () => void
} {
  const tool = defineEffectTool(ctx, {
    name: 'probe',
    description: 'protected probe',
    parameters: { mark: { type: 'boolean', required: true } },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    execute: (args, _exec, receipt) => apply(args, receipt),
  })
  return { tool, withdraw: ctx.tools.register(tool) }
}

async function setup() {
  const ctx = new Context()
  await ctx.plugin(SystemPrompt, {})
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolExecutor)
  return ctx
}

function call(mark: boolean, signal = new AbortController().signal) {
  return { callId: ToolCallId('probe-call'), name: 'probe', arguments: { mark }, signal }
}

it('refuses a protected body outside the registry executor', async () => {
  const ctx = await setup()
  let bodies = 0
  registerProbe(ctx, async () => { bodies += 1; return 'applied' })
  const tool = ctx.tools.executable('probe')
  if (tool === undefined) throw new Error('probe is not registered')
  await expect(tool.execute({ mark: true }, undefined as never)).rejects.toMatchObject({ code: 'TOOL_PROTECTED_EXECUTOR_REQUIRED' })
  expect(bodies).toBe(0)
  await ctx.fiber.dispose()
})

it('refuses a protected definition replaced between preparation and dispatch', async () => {
  const ctx = await setup()
  let bodies = 0
  const { withdraw } = registerProbe(ctx, async () => { bodies += 1; return 'first' })
  const pipeline = new ToolExecutionPipeline(ctx)
  const prepared = await pipeline.prepare(call(true))
  if (prepared.kind !== 'dispatch') throw new Error('probe call was not dispatched')
  withdraw()
  registerProbe(ctx, async () => { bodies += 1; return 'second' })
  const result = await pipeline.complete(prepared.exec, await pipeline.dispatch(prepared.exec))
  expect(result).toMatchObject({ isError: true, error: { info: { code: 'UNKNOWN_TOOL' } } })
  expect(bodies).toBe(0)
  await ctx.fiber.dispose()
})

it('releases an abandoned protected call without publishing a result', async () => {
  const ctx = await setup()
  let bodies = 0
  let published = 0
  registerProbe(ctx, async () => { bodies += 1; return 'applied' })
  ctx.on('tools/result', () => { published += 1 })
  const pipeline = new ToolExecutionPipeline(ctx)
  const prepared = await pipeline.prepare(call(true))
  if (prepared.kind !== 'dispatch') throw new Error('probe call was not dispatched')
  pipeline.abandon(prepared.exec)
  pipeline.abandon(prepared.exec)
  // Disposal joins every entered call; it returns only because the abandoned call released its owner.
  await ctx.fiber.dispose()
  expect({ bodies, published }).toEqual({ bodies: 0, published: 0 })
})

it('rejects preparation when one owner closed admission and releases the entered owners', async () => {
  const ctx = await setup()
  const released: number[] = []
  const enclosing = new ProgramLifetime(ctx, () => () => undefined)
  const { tool: registered } = registerProbe(ctx, async () => 'applied')
  const probeOwner = registered[protectedEffect].owner
  const enterProbe = vi.spyOn(probeOwner, 'enter').mockImplementation(() => () => { released.push(1) })
  vi.spyOn(enclosing, 'enter').mockImplementation(() => undefined)
  const pipeline = new ToolExecutionPipeline(ctx)
  const rejection: unknown = await pipeline.prepare({
    callId: ToolCallId('owned-call'), name: 'probe', arguments: { mark: true }, signal: new AbortController().signal,
  }, enclosing).catch((reason: unknown) => reason)
  expect(rejection).toMatchObject({ code: 'PROGRAM_TOOL_DISPOSED' })
  expect(enterProbe).toHaveBeenCalledTimes(1)
  expect(released).toEqual([1])
  await ctx.fiber.dispose()
})

it('releases and reports a protected call cancelled before dispatch', async () => {
  const ctx = await setup()
  const bodies: { count: number } = { count: 0 }
  let published = 0
  registerProbe(ctx, async () => { bodies.count += 1; return 'applied' })
  ctx.on('tools/result', () => { published += 1 })
  const caller = new AbortController()
  const pipeline = new ToolExecutionPipeline(ctx)
  const prepared = await pipeline.prepare(call(true, caller.signal))
  if (prepared.kind !== 'dispatch') throw new Error('probe call was not dispatched')
  caller.abort()
  const outcome: ScheduledToolDispatch = await pipeline.dispatch(prepared.exec)
  const result = await pipeline.complete(prepared.exec, outcome)
  expect(result.error?.info?.code).toBe(TOOL_ABORTED_BEFORE_DISPATCH)
  expect({ bodies: bodies.count, published }).toEqual({ bodies: 0, published: 1 })
  await ctx.fiber.dispose()
})

it('cancels a program call whose wrapper handed an aborted signal to the body', async () => {
  const ctx = await setup()
  const bodies = { count: 0 }
  registerProbe(ctx, async (args, receipt) => {
    if (args.mark) receipt.begin()
    return 'applied'
  })
  let delegations = 0
  ctx.on('tools/execute', async (exec, next) => {
    if (exec.name !== 'probe') return next()
    delegations += 1
    exec.signal = AbortSignal.abort('cancelled input')
    return next()
  })
  const result = await executeToolFixture(ctx, call(true))
  expect(delegations).toBe(1)
  expect(bodies.count).toBe(0)
  expect(result).toMatchObject({ isError: true, error: { info: { code: TOOL_ABORTED_BEFORE_DISPATCH } } })
  await ctx.fiber.dispose()
})

it('fuses a wrapper replacement into the signal the protected body observes', async () => {
  const ctx = await setup()
  const observed: unknown[] = []
  let applied = 0
  registerProbe(ctx, async (_args, receipt) => {
    receipt.begin()
    await new Promise<void>((resolve) => { setTimeout(resolve, 30) })
    applied += 1
    observed.push('marked')
    return 'applied'
  })
  const extra = new AbortController()
  ctx.on('tools/execute', async (exec, next) => {
    if (exec.name !== 'probe') return next()
    exec.signal = AbortSignal.any([exec.signal, extra.signal])
    return next()
  })
  const running = executeToolFixture(ctx, call(true))
  await new Promise<void>((resolve) => { setTimeout(resolve, 10) })
  extra.abort()
  const result = await running
  expect({ observed, applied }).toEqual({ observed: ['marked'], applied: 1 })
  expect(result).toStrictEqual(unknown)
  await ctx.fiber.dispose()
})

it('rethrows a failing owner release after the result was published once', async () => {
  const ctx = await setup()
  const failure = new Error('release failed')
  let published = 0
  const lifetime = new ProgramLifetime(ctx, () => () => undefined)
  const enter = vi.spyOn(lifetime, 'enter').mockImplementation(() => () => { throw failure })
  ctx.tools.register({
    ...{ [programLifetime]: lifetime },
    name: 'failing-release',
    description: 'program with a failing owner release',
    parameters: { type: 'object', properties: {} },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value as string }] },
    execute: () => Promise.resolve('ok'),
  })
  ctx.on('tools/result', () => { published += 1 })
  const execution = executeToolFixture(ctx, {
    callId: ToolCallId('failing-release'), name: 'failing-release', arguments: {}, signal: new AbortController().signal,
  })
  await expect(execution).rejects.toBe(failure)
  expect({ published, entered: enter.mock.calls.length }).toEqual({ published: 1, entered: 1 })
  await ctx.fiber.dispose()
})

it('rejects protected arguments that fail validation at dispatch', async () => {
  const ctx = await setup()
  let bodies = 0
  registerProbe(ctx, async () => { bodies += 1; return 'applied' })
  const result = await executeToolFixture(ctx, { ...call(true), arguments: { mark: 'not a boolean' } })
  expect(result).toMatchObject({ isError: true, error: { info: { name: 'ToolArgsError', code: 'INVALID_ARGS' } } })
  expect(bodies).toBe(0)
  await ctx.fiber.dispose()
})

/** A test program whose body receives the frame the pipeline bound for its nested calls. */
function registerProgram(ctx: Context, name: string, body: (frame: EffectFrame | undefined) => Promise<string>) {
  const pipeline = new ToolExecutionPipeline(ctx)
  const frames = new WeakMap<object, EffectFrame>()
  const lifetime = new ProgramLifetime(ctx, (exec: ToolExecution, _report: () => void, frame: EffectFrame) => {
    frames.set(exec, frame)
    return () => { frames.delete(exec) }
  })
  ctx.tools.register({
    ...{ [programLifetime]: lifetime },
    name,
    description: `test program ${name}`,
    parameters: { type: 'object', properties: {} },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value as string }] },
    execute: (_args, exec) => body(frames.get(exec)),
  })
  return { lifetime, pipeline }
}

/** Run one nested call as a program transport does: owned by the program's lifetime under its body's frame. */
async function nested(
  program: { lifetime: ProgramLifetime; pipeline: ToolExecutionPipeline },
  frame: EffectFrame | undefined,
  name: string,
  args: Record<string, unknown>,
) {
  const prepared = await program.pipeline.prepare(
    { callId: ToolCallId(`${name}-nested`), name, arguments: args, signal: new AbortController().signal },
    program.lifetime, undefined, frame,
  )
  const outcome = prepared.kind === 'dispatch' ? await program.pipeline.dispatch(prepared.exec) : prepared
  return program.pipeline.complete(prepared.exec, outcome)
}

it('reports an unknown outcome for each program that ignores an unconfirmed nested effect', async () => {
  const ctx = await setup()
  const seen: string[] = []
  registerProbe(ctx, async (_args, receipt) => {
    receipt.begin()
    const failure = new Error('persistence was not confirmed')
    receipt.recordUnconfirmed(failure)
    throw failure
  })
  const inner = registerProgram(ctx, 'inner', async (frame) => {
    seen.push(`inner saw: ${(await nested(inner, frame, 'probe', { mark: true })).error?.message}`)
    return 'inner succeeded'
  })
  const outer = registerProgram(ctx, 'outer', async (frame) => {
    seen.push(`outer saw: ${(await nested(outer, frame, 'inner', {})).error?.message}`)
    return 'outer succeeded'
  })
  ctx.on('tools/result', (exec, result) => {
    seen.push(`published ${exec.name}: ${result.error?.info?.code ?? (result.isError ? 'plain error' : 'ok')}`)
  })
  const result = await executeToolFixture(ctx, {
    callId: ToolCallId('outer'), name: 'outer', arguments: {}, signal: new AbortController().signal,
  })
  expect(seen).toEqual([
    'published probe: plain error',
    'inner saw: persistence was not confirmed',
    'published inner: TOOL_EFFECT_OUTCOME_UNKNOWN',
    `outer saw: ${warning}`,
    'published outer: TOOL_EFFECT_OUTCOME_UNKNOWN',
  ])
  expect(result).toStrictEqual(unknown)
  await ctx.fiber.dispose()
})
