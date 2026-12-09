import { expect, it } from 'vitest'
import { runProgramPolicy } from '../src/program-invocation.ts'

it('joins an entered continuation when middleware returns without awaiting it', async () => {
  const controller = new AbortController()
  const entered = Promise.withResolvers<undefined>()
  const release = Promise.withResolvers<undefined>()
  let finished = false
  const listener = (next: () => Promise<string>): string => {
    void next()
    return 'outer'
  }
  const result = runProgramPolicy(
    [listener], [], controller.signal,
    async () => { entered.resolve(undefined); await release.promise; finished = true; return 'inner' }, controller,
  )
  try {
    await entered.promise
    expect(controller.signal.aborted).toBe(true)
    expect(finished).toBe(false)
    release.resolve(undefined)
    expect(await result).toBe('outer')
    expect(finished).toBe(true)
  } finally {
    release.resolve(undefined)
    await Promise.allSettled([result])
  }
})

it('converts a synchronous terminal throw into a rejection for a delegating listener', async () => {
  const controller = new AbortController()
  const failure = new Error('terminal failed synchronously')
  const listener = (next: () => Promise<string>): Promise<string> => next()
  const result = runProgramPolicy([listener], [], controller.signal, () => { throw failure }, controller)
  await expect(result).rejects.toBe(failure)
  await Promise.allSettled([result])
})

it('joins a rejecting delegate and publishes its rejection', async () => {
  const controller = new AbortController()
  const failure = new Error('delegate failed')
  const listener = (next: () => Promise<string>): Promise<string> => next()
  const result = runProgramPolicy([listener], [], controller.signal, () => Promise.reject(failure), controller)
  await expect(result).rejects.toBe(failure)
  await Promise.allSettled([result])
})

it('returns the middleware outcome when a detached delegate later fails', async () => {
  const controller = new AbortController()
  const listener = (next: () => Promise<string>): string => {
    void next()
    return 'outer'
  }
  const result = runProgramPolicy([listener], [], controller.signal, () => Promise.reject(new Error('unobserved')), controller)
  expect(await result).toBe('outer')
  expect(controller.signal.aborted).toBe(true)
  await Promise.allSettled([result])
})

it('refuses enter after the owner signal aborted', async () => {
  const { Context } = await import('@deepseek-ai/cordis')
  const ctx = new Context()
  const { ProgramLifetime } = await import('../src/program-invocation.ts')
  const lifetime = new ProgramLifetime(ctx, () => () => undefined)
  await ctx.fiber.dispose()
  expect(lifetime.enter()).toBeUndefined()
})

it('rejects with the error of a listener that throws before delegating', async () => {
  const controller = new AbortController()
  const failure = new Error('listener failed synchronously')
  const result = runProgramPolicy([() => { throw failure }], [], controller.signal, async () => 'unreached', controller)
  await expect(result).rejects.toBe(failure)
  await Promise.allSettled([result])
})

it('returns the cancelled outcome for a delegation whose input signal already aborted', async () => {
  const controller = new AbortController()
  const listener = async (_exec: AbortSignal, next: () => Promise<string>): Promise<string> => await next()
  const result = runProgramPolicy(
    [listener], [controller.signal], controller.signal, async () => 'unreached', controller,
    () => AbortSignal.abort('cancelled input'), () => 'cancelled outcome',
  )
  expect(await result).toBe('cancelled outcome')
  await Promise.allSettled([result])
})
