import { expect, it, vi } from 'vitest'
import { startSessionNotificationStream } from '../src/session-notification-stream.ts'

it('projects a baseline silently before publishing a new interaction', async () => {
  const frames = [
    { type: 'baseline', entries: [{ id: 'old', sessionId: 's', kind: 'approval' }] },
    { type: 'added', entry: { id: 'new', sessionId: 's', kind: 'question' } },
  ]
  const consumer = { accept: vi.fn(), reset: vi.fn(), dispose: vi.fn() }
  const mux = { start: vi.fn(), close: vi.fn(async () => {}), open: vi.fn(async function* () { yield* frames }) }
  const stream = startSessionNotificationStream({ mux, consumer })
  await vi.waitFor(() => { expect(consumer.accept).toHaveBeenCalledTimes(2) })
  expect(mux.open).toHaveBeenCalledWith('pendingInteractions/observe', { args: {} }, expect.any(AbortSignal))
  expect(consumer.accept.mock.calls).toEqual([
    [{ type: 'baseline', items: [{ id: 'old', kind: 'approval' }] }],
    [{ type: 'added', item: { id: 'new', kind: 'question' } }],
  ])
  await stream.stop()
  expect(mux.close).toHaveBeenCalledOnce()
})

it('aborts the read and awaits iterator cleanup on stop', async () => {
  const entered: PromiseWithResolvers<void> = Promise.withResolvers()
  const finished: PromiseWithResolvers<void> = Promise.withResolvers()
  const consumer = { accept: vi.fn(), reset: vi.fn(), dispose: vi.fn() }
  const mux = {
    start: vi.fn(),
    close: vi.fn(async () => {}),
    open: vi.fn(async function* (_endpoint: string, _payload: unknown, signal: AbortSignal) {
      entered.resolve()
      await new Promise<void>((resolve) => { signal.addEventListener('abort', () => { resolve() }, { once: true }) })
      yield { type: 'added', entry: { id: 'late', sessionId: 's', kind: 'approval' } }
      await finished.promise
    }),
  }
  const stream = startSessionNotificationStream({ mux, consumer })
  await entered.promise
  let settled = false
  const stop = stream.stop().then(() => { settled = true })
  await Promise.resolve()
  expect(settled).toBe(false)
  finished.resolve()
  await stop
  expect(consumer.accept).not.toHaveBeenCalled()
  expect(consumer.dispose).toHaveBeenCalledOnce()
  await stream.stop()
  expect(mux.close).toHaveBeenCalledOnce()
})

it('does not wait for a stalled socket close when stopping', async () => {
  const entered: PromiseWithResolvers<void> = Promise.withResolvers()
  const socketClosed: PromiseWithResolvers<void> = Promise.withResolvers()
  const consumer = { accept: vi.fn(), reset: vi.fn(), dispose: vi.fn() }
  const mux = {
    start: vi.fn(),
    close: vi.fn(() => socketClosed.promise),
    open: vi.fn(async function* (_endpoint: string, _payload: unknown, signal: AbortSignal) {
      entered.resolve()
      await new Promise<void>((resolve) => { signal.addEventListener('abort', () => { resolve() }, { once: true }) })
    }),
  }
  const stream = startSessionNotificationStream({ mux, consumer })
  try {
    await entered.promise
    const stop = stream.stop()
    let settled = false
    void stop.then(() => { settled = true })
    await vi.waitFor(() => { expect(settled).toBe(true) })
    expect(consumer.dispose).toHaveBeenCalledOnce()
    await stream.stop()
    expect(mux.close).toHaveBeenCalledOnce()
  } finally { socketClosed.resolve() }
})

it('sends no notification when the stream fails', async () => {
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
  try {
    const consumer = { accept: vi.fn(), reset: vi.fn(), dispose: vi.fn() }
    const mux = { start: vi.fn(), close: vi.fn(async () => {}), open: vi.fn(async function* () {
      throw new Error('secret host data')
      yield undefined
    }) }
    const stream = startSessionNotificationStream({ mux, consumer })
    await vi.waitFor(() => { expect(warning).toHaveBeenCalledOnce() })
    expect(consumer.accept).not.toHaveBeenCalled()
    expect(warning).toHaveBeenCalledWith('desktop: notification stream unavailable')
    await stream.stop()
  } finally { warning.mockRestore() }
})

it('rejects malformed and out-of-order frames without logging the payload', async () => {
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
  try {
    const consumer = { accept: vi.fn(), reset: vi.fn(), dispose: vi.fn() }
    const mux = { start: vi.fn(), close: vi.fn(async () => {}), open: vi.fn(async function* () {
      yield { type: 'added', entry: { id: 'secret', sessionId: 's', kind: 'approval' } }
    }) }
    const stream = startSessionNotificationStream({ mux, consumer })
    await vi.waitFor(() => { expect(warning).toHaveBeenCalledOnce() })
    expect(consumer.accept).not.toHaveBeenCalled()
    expect(warning).toHaveBeenCalledWith('desktop: notification stream unavailable')
    await stream.stop()
  } finally { warning.mockRestore() }
})
