import { Context } from '@deepseek-ai/cordis'
import { ToolCallId } from '@ocean/ocean-llm'
import SystemPrompt from '@ocean/ocean-system-prompt'
import * as NativeToolExecutor from '@ocean/ocean-tool-executor-native'
import { executeToolFixture } from '@ocean/ocean-tool-testkit'
import ToolRuntime from '@ocean/ocean-tools'
import { expect, it, onTestFinished, vi } from 'vitest'
import { ProgramLifetime, programLifetime } from '../src/program-invocation.ts'

it('does not repeat finalization or result notifications when reporting an observer failure throws', async () => {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await ctx.plugin(SystemPrompt, {})
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolExecutor)

  const seen: string[] = []
  const finalized: boolean[] = []
  let bodyCalls = 0
  let observerCalls = 0
  let exporterThrows = 0
  ctx.tools.register({
    name: 'test',
    description: 'test tool',
    parameters: { type: 'object', properties: {} },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value as string }],
    },
    execute: () => { bodyCalls += 1; return Promise.resolve('ok') },
    finalizeContent: (_exec, result) => { finalized.push(result.isError); return undefined },
  })
  ctx.on('tools/result', (_exec, result) => { seen.push(`A:${result.isError}`) })
  ctx.on('tools/result', (_exec, result) => {
    seen.push(`B:${result.isError}`)
    observerCalls += 1
    if (observerCalls === 1) throw new Error('observer failed')
  })
  ctx.on('tools/result', (_exec, result) => { seen.push(`C:${result.isError}`) })
  const fallback = vi.spyOn(console, 'error').mockImplementation(() => undefined)
  onTestFinished(() => { fallback.mockRestore() })
  const disposeExporter = ctx.logger.exporter({
    levels: { default: 1 },
    export: ({ type, args }) => {
      if (type === 'warn' && String(args[0]).includes('tools/result observer failed: observer failed') && exporterThrows === 0) {
        exporterThrows += 1
        throw new Error('exporter failed')
      }
    },
  })

  try {
    const result = await executeToolFixture(ctx, {
      signal: new AbortController().signal,
      callId: ToolCallId('observer-duplicate'),
      name: 'test',
      arguments: {},
    })

    expect({ bodyCalls, exporterThrows, firstNotifications: seen.slice(0, 2), firstFinalization: finalized[0] }).toEqual({
      bodyCalls: 1,
      exporterThrows: 1,
      firstNotifications: ['A:false', 'B:false'],
      firstFinalization: false,
    })
    expect(fallback).toHaveBeenCalledExactlyOnceWith('tools/result observer failure could not be logged')
    expect({ seen, finalized, isError: result.isError }).toEqual({
      seen: ['A:false', 'B:false', 'C:false'],
      finalized: [false],
      isError: false,
    })
  } finally {
    void disposeExporter()
  }
})

it.each([false, true])('propagates enumeration failure without repetition when release throws: %s', async (releaseThrows) => {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await ctx.plugin(SystemPrompt, {})
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolExecutor)
  let finalized = 0
  let attempts = 0
  let delivered = 0
  const lifetime = new ProgramLifetime(ctx, () => () => undefined)
  const enter = lifetime.enter.bind(lifetime)
  let released = 0
  const releaseFailure = new Error('release failed')
  vi.spyOn(lifetime, 'enter').mockImplementation(() => {
    const release = enter()
    return () => { released += 1; release?.(); if (releaseThrows) throw releaseFailure }
  })
  ctx.tools.register({
    ...{ [programLifetime]: lifetime },
    name: 'test', description: 'test tool', parameters: { type: 'object', properties: {} },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value as string }] },
    execute: () => Promise.resolve('ok'),
    finalizeContent: () => { finalized += 1; return undefined },
  })
  ctx.on('tools/result', () => { delivered += 1 })
  const failure = new Error('enumeration failed')
  ctx.on('internal/dispatch', (_mode, name) => {
    if (name === 'tools/result') { attempts += 1; throw failure }
  })

  const execution = executeToolFixture(ctx, {
    signal: new AbortController().signal, callId: ToolCallId('enumeration'), name: 'test', arguments: {},
  })
  if (releaseThrows) {
    const error: unknown = await execution.catch((reason: unknown) => reason)
    expect(error).toBeInstanceOf(AggregateError)
    expect((error as AggregateError).errors).toEqual([failure, releaseFailure])
  } else {
    await expect(execution).rejects.toBe(failure)
  }
  expect({ finalized, attempts, delivered, released }).toEqual({ finalized: 1, attempts: 1, delivered: 0, released: 1 })
})

it('releases the program and notifies once when its arguments getter throws', async () => {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await ctx.plugin(SystemPrompt, {})
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolExecutor)
  const lifetime = new ProgramLifetime(ctx, () => () => undefined)
  const enter = lifetime.enter.bind(lifetime)
  let released = 0
  vi.spyOn(lifetime, 'enter').mockImplementation(() => {
    const release = enter()
    return () => { released += 1; release?.() }
  })
  let bodyCalls = 0
  let finalizations = 0
  let notifications = 0
  let reads = 0
  ctx.tools.register({
    ...{ [programLifetime]: lifetime },
    name: 'test', description: 'test tool', parameters: { type: 'object', properties: {} },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value as string }] },
    execute: () => { bodyCalls += 1; return Promise.resolve('ok') },
    finalizeContent: () => { finalizations += 1; return undefined },
  })
  ctx.on('tools/result', () => { notifications += 1 })
  const result = await executeToolFixture(ctx, {
    callId: ToolCallId('program-arguments'), name: 'test', signal: new AbortController().signal,
    get arguments(): unknown { reads += 1; throw new Error('arguments failed') },
  })
  expect(result).toMatchObject({ isError: true, error: { message: 'arguments failed' } })
  expect({ bodyCalls, finalizations, notifications, reads, released }).toEqual({
    bodyCalls: 0, finalizations: 1, notifications: 1, reads: 1, released: 1,
  })
})

it('contains asynchronous observer failures even when both reporting channels throw', async () => {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await ctx.plugin(SystemPrompt, {})
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolExecutor)
  ctx.tools.register({
    name: 'test', description: 'test tool', parameters: { type: 'object', properties: {} },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value as string }] },
    execute: () => Promise.resolve('ok'),
  })
  const reportedFallback = Promise.withResolvers<undefined>()
  const fallback = vi.spyOn(console, 'error').mockImplementation(() => {
    reportedFallback.resolve(undefined)
    throw new Error('fallback failed')
  })
  onTestFinished(() => { fallback.mockRestore() })
  let reported = 0
  const disposeExporter = ctx.logger.exporter({
    levels: { default: 1 },
    export: ({ type, args }) => {
      if (type === 'warn' && String(args[0]).includes('async observer failed')) {
        reported += 1
        throw new Error('exporter failed')
      }
    },
  })
  ctx.on('tools/result', () => Promise.reject(new Error('async observer failed')) as never)
  try {
    const result = await executeToolFixture(ctx, {
      signal: new AbortController().signal, callId: ToolCallId('async-observer'), name: 'test', arguments: {},
    })
    await reportedFallback.promise
    expect(result.isError).toBe(false)
    expect(reported).toBe(1)
    expect(fallback).toHaveBeenCalledExactlyOnceWith('tools/result observer failure could not be logged')
  } finally {
    void disposeExporter()
  }
})
