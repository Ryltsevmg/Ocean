/** Shared preparation helpers advance steps, throttle progress, cancel tasks, and bound queued jobs. */
import z from '@deepseek-ai/schemastery'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  advancePreparationState, advancePreparationSteps, cancelPreparation, SpeechJobQueue, SpeechPreparationHost,
  speechProviderLimitsSchema,
} from '../src/preparation.ts'
import type { SpeechPreparationState, SpeechPreparationStep, SpeechPreparationStepKind } from '../src/types.ts'

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

const step = (kind: SpeechPreparationStepKind, status: SpeechPreparationStep['status']): SpeechPreparationStep => ({ kind, status })
const shown = (state: SpeechPreparationState, steps: readonly SpeechPreparationStep[]) => ({ ...state, steps })

describe('speechProviderLimitsSchema', () => {
  it('exposes bounded defaults shared by Host-owned speech providers', () => {
    const schema = speechProviderLimitsSchema()
    expect(Object.keys(schema)).toEqual([
      'prepareTimeoutMs', 'inferenceTimeoutMs', 'idleTimeoutMs', 'maxPending', 'graceMs', 'maxLogBytes', 'maxResponseBytes',
    ])
    expect(z.object(speechProviderLimitsSchema())({})).toEqual({
      prepareTimeoutMs: 3_600_000, inferenceTimeoutMs: 120_000, idleTimeoutMs: 300_000, maxPending: 4,
      graceMs: 1000, maxLogBytes: 64 * 1024, maxResponseBytes: 128 * 1024,
    })
  })
})

describe('advancePreparationSteps', () => {
  it('keeps explicitly reported steps untouched', () => {
    const explicit = [step('model', 'running')]
    expect(advancePreparationSteps([step('check', 'complete')], { phase: 'downloading', step: 'model', resource: 'm', completedBytes: 0, totalBytes: 1, steps: explicit })).toBe(explicit)
  })

  it('completes every visible step when preparation is ready', () => {
    const previous = [step('check', 'complete'), step('model', 'running'), step('vad', 'pending')]
    expect(advancePreparationSteps(previous, { phase: 'ready' })).toEqual([
      { kind: 'check', status: 'complete' }, { kind: 'model', status: 'complete' }, { kind: 'vad', status: 'complete' },
    ])
  })

  it('resets non-check work to pending while the check step runs, and keeps a running check step', () => {
    const previous = [step('check', 'running'), step('model', 'complete')]
    expect(advancePreparationSteps(previous, { phase: 'checking', startedAt: 0, step: 'check' })).toEqual([
      { kind: 'check', status: 'running' }, { kind: 'model', status: 'pending' },
    ])
    const pendingCheck = step('check', 'pending')
    vi.spyOn(Date, 'now').mockReturnValue(1234)
    expect(advancePreparationSteps([pendingCheck], { phase: 'checking', startedAt: 0, step: 'check' })).toEqual([
      { kind: 'check', status: 'running', startedAt: 1234 },
    ])
  })

  it('starts the named step, leaves pending later steps pending, and completes earlier ones', () => {
    vi.spyOn(Date, 'now').mockReturnValue(50)
    const pendingModel = step('model', 'pending')
    expect(advancePreparationSteps([pendingModel], { phase: 'downloading', step: 'model', resource: 'm', completedBytes: 0 })).toEqual([
      { kind: 'model', status: 'running', startedAt: 50 },
    ])
    const runningCheck = step('check', 'running')
    expect(advancePreparationSteps([runningCheck], { phase: 'checking', startedAt: 0, step: 'verify' })).toEqual([{ kind: 'check', status: 'complete' }])
    expect(advancePreparationSteps([step('model', 'pending'), step('vad', 'pending')],
      { phase: 'downloading', step: 'model', resource: 'm', completedBytes: 0 })).toEqual([
      { kind: 'model', status: 'running', startedAt: 50 }, { kind: 'vad', status: 'pending' },
    ])
  })

  it('cancels or fails running steps, and leaves running steps untouched without a next step', () => {
    const previous = [step('check', 'complete'), step('model', 'running'), step('verify', 'running')]
    expect(advancePreparationSteps(previous, { phase: 'standby' })).toEqual([
      { kind: 'check', status: 'complete' }, { kind: 'model', status: 'cancelled' }, { kind: 'verify', status: 'cancelled' },
    ])
    expect(advancePreparationSteps(previous, { phase: 'failed', message: 'boom' })).toEqual([
      { kind: 'check', status: 'complete' }, { kind: 'model', status: 'failed' }, { kind: 'verify', status: 'failed' },
    ])
    expect(advancePreparationSteps(previous, { phase: 'cancelled' })).toEqual([
      { kind: 'check', status: 'complete' }, { kind: 'model', status: 'cancelled' }, { kind: 'verify', status: 'cancelled' },
    ])
    const running = [step('model', 'running')]
    expect(advancePreparationSteps(running, { phase: 'checking', startedAt: 0 })).toEqual(running)
  })
})

describe('advancePreparationState', () => {
  it('throttles repeated incomplete progress for the same resource within the interval', () => {
    vi.spyOn(performance, 'now').mockReturnValue(1000)
    const previous = shown({ phase: 'downloading', resource: 'model', completedBytes: 10, totalBytes: 100 }, [step('model', 'running')])
    const next = advancePreparationState(previous, { phase: 'downloading', resource: 'model', completedBytes: 20, totalBytes: 100 }, 900, 250)
    expect(next).toEqual({
      state: { phase: 'downloading', resource: 'model', completedBytes: 20, totalBytes: 100, steps: [step('model', 'running')] },
      lastProgressAt: 900,
      report: false,
    })
  })

  it('reports every state that is not a throttled intermediate download', () => {
    vi.spyOn(performance, 'now').mockReturnValue(1000)
    const previous = shown({ phase: 'downloading', resource: 'model', completedBytes: 10, totalBytes: 100 }, [step('model', 'running')])
    // A different state phase reports immediately.
    expect(advancePreparationState(previous, { phase: 'checking', startedAt: 1 }, 999, 250))
      .toMatchObject({ report: true, lastProgressAt: 1000 })
    // A different previous phase reports immediately.
    expect(advancePreparationState(shown({ phase: 'checking', startedAt: 1 }, [step('check', 'running')]),
      { phase: 'downloading', resource: 'model', completedBytes: 0, totalBytes: 100 }, 900, 250)).toMatchObject({ report: true, lastProgressAt: 1000 })
    // Different resource reports.
    expect(advancePreparationState(previous, { phase: 'downloading', resource: 'tokens', completedBytes: 20, totalBytes: 100 }, 999, 250))
      .toMatchObject({ report: true, lastProgressAt: 1000 })
    // Completed byte total reports even when the interval has not elapsed.
    expect(advancePreparationState(previous, { phase: 'downloading', resource: 'model', completedBytes: 100, totalBytes: 100 }, 999, 250))
      .toMatchObject({ report: true, lastProgressAt: 1000 })
    // Elapsed interval reports.
    expect(advancePreparationState(previous, { phase: 'downloading', resource: 'model', completedBytes: 20, totalBytes: 100 }, 0, 250))
      .toMatchObject({ report: true, lastProgressAt: 1000 })
  })
})

class TestHost extends SpeechPreparationHost {
  readonly initialPhase: SpeechPreparationState['phase']
  constructor(initial: ReturnType<typeof shown>) {
    super(initial)
    this.initialPhase = initial.phase
  }
  report(state: SpeechPreparationState): void { this.publish(state) }
  track(task: { abort: AbortController; settled: Promise<void>; completed: boolean } | undefined): void { this.preparing = task }
  protected override get progressIntervalMs(): number { return 1000 }
}

describe('SpeechPreparationHost', () => {
  it('publishes throttled snapshots to subscribers and marks active preparation complete on terminal states', () => {
    vi.spyOn(performance, 'now').mockReturnValue(100)
    const host = new TestHost(shown({ phase: 'unprepared' }, [step('model', 'pending')]))
    const listener = vi.fn()
    const unsubscribe = host.subscribe(listener)
    expect(host.initialPhase).toBe('unprepared')
    expect(host.snapshot()).toEqual({ phase: 'unprepared', steps: [step('model', 'pending')] })
    host.report({ phase: 'downloading', step: 'model', resource: 'model', completedBytes: 1, totalBytes: 10 })
    expect(listener).toHaveBeenCalledOnce()
    expect(host.snapshot()).toMatchObject({ phase: 'downloading', steps: [{ kind: 'model', status: 'running' }] })
    host.report({ phase: 'downloading', resource: 'model', completedBytes: 2, totalBytes: 10 })
    expect(listener).toHaveBeenCalledOnce()
    listener.mockClear()
    const abort = new AbortController(), settled = Promise.resolve()
    const task = { abort, settled, completed: false }
    host.track(task)
    host.report({ phase: 'checking', startedAt: 1 })
    expect(task.completed).toBe(false)
    expect(listener).toHaveBeenCalledOnce()
    host.report({ phase: 'ready' })
    expect(task.completed).toBe(true)
    expect(listener).toHaveBeenCalledTimes(2)
    unsubscribe()
    listener.mockClear()
    host.report({ phase: 'failed', message: 'broken' })
    expect(listener).not.toHaveBeenCalled()
    host.track(undefined)
    host.report({ phase: 'standby' })
    expect(host.snapshot()).toMatchObject({ phase: 'standby', steps: [{ kind: 'model', status: 'complete' }] })
  })
})

describe('cancelPreparation', () => {
  it('does nothing without an active task', async () => {
    const publish = vi.fn()
    await cancelPreparation(undefined, publish)
    expect(publish).not.toHaveBeenCalled()
  })

  it('publishes cancelling, aborts unfinished work, and joins its settlement', async () => {
    const abort = new AbortController()
    const publish = vi.fn<(state: SpeechPreparationState) => void>(), settled = Promise.withResolvers<undefined>()
    const pending = cancelPreparation({ abort, settled: settled.promise, completed: false }, publish)
    expect(publish).toHaveBeenCalledOnce()
    const state = publish.mock.calls[0]![0]
    expect(state).toMatchObject({ phase: 'cancelling' })
    expect(state.phase === 'cancelling' ? typeof state.startedAt : undefined).toBe('number')
    expect(abort.signal.aborted).toBe(true)
    expect(abort.signal.reason).toEqual(new Error('Speech preparation cancelled'))
    settled.resolve(undefined)
    await pending
  })

  it('joins completed preparation without publishing or aborting it', async () => {
    const abort = new AbortController(), publish = vi.fn()
    await cancelPreparation({ abort, settled: Promise.resolve(), completed: true }, publish)
    expect(publish).not.toHaveBeenCalled()
    expect(abort.signal.aborted).toBe(false)
  })
})

describe('SpeechJobQueue', () => {
  it('serializes jobs, enforces maxPending, and rejects cancelled or pre-aborted work', async () => {
    const lifetime = new AbortController(), errors: unknown[] = []
    const queue = new SpeechJobQueue(lifetime.signal, { maxPending: 2, idleTimeoutMs: 0 },
      async () => {}, (error) => { errors.push(error) })
    const gate = Promise.withResolvers<undefined>()
    let active = 0, maximum = 0
    const first = queue.enqueue(async () => {
      active++; maximum = Math.max(maximum, active)
      await gate.promise
      active--
      return 'first'
    }, new AbortController().signal)
    const secondCancel = new AbortController()
    const second = queue.enqueue(async () => 'second', secondCancel.signal)
    await expect(queue.enqueue(async () => 'third', new AbortController().signal)).rejects.toThrow('queue is full')
    secondCancel.abort(new Error('waiting recording cancelled'))
    gate.resolve(undefined)
    await expect(first).resolves.toBe('first')
    await expect(second).rejects.toThrow('waiting recording cancelled')
    expect(maximum).toBe(1)
    await expect(queue.enqueue(async () => 'pre-aborted', AbortSignal.abort(new Error('already cancelled')))).rejects.toThrow('already cancelled')
    lifetime.abort(new Error('provider disposed'))
    await expect(queue.enqueue(async () => 'late', new AbortController().signal)).rejects.toThrow('provider disposed')
    await queue.drain()
    expect(errors).toEqual([])
  })

  it('runs idle cleanup after the idle interval, reports cleanup failures, and drains timers', async () => {
    vi.useFakeTimers()
    const lifetime = new AbortController()
    const calls: string[] = [], errors: unknown[] = []
    const queue = new SpeechJobQueue(lifetime.signal, { maxPending: 2, idleTimeoutMs: 50 },
      async () => { calls.push('idle') }, (error) => { errors.push(error) })
    const first = queue.enqueue(async () => { await Promise.resolve(); return 'one' }, new AbortController().signal)
    const second = queue.enqueue(async () => 'two', new AbortController().signal)
    await expect(Promise.all([first, second])).resolves.toEqual(['one', 'two'])
    await vi.advanceTimersByTimeAsync(50)
    expect(calls).toEqual(['idle'])
    await queue.drain()

    const drainedQueue = new SpeechJobQueue(lifetime.signal, { maxPending: 1, idleTimeoutMs: 50 },
      async () => { calls.push('drained idle') }, (error) => { errors.push(error) })
    await drainedQueue.enqueue(async () => 'done', new AbortController().signal)
    await drainedQueue.drain()
    await vi.advanceTimersByTimeAsync(100)
    expect(calls).toEqual(['idle'])

    const failure = new Error('idle cleanup failed')
    const failingQueue = new SpeechJobQueue(lifetime.signal, { maxPending: 1, idleTimeoutMs: 50 },
      async () => { throw failure }, (error) => { errors.push(error) })
    await failingQueue.enqueue(async () => 'done', new AbortController().signal)
    await vi.advanceTimersByTimeAsync(50)
    expect(errors).toEqual([failure])
  })

  it('skips idle scheduling once the queue lifetime is aborted', async () => {
    vi.useFakeTimers()
    const lifetime = new AbortController(), idle = vi.fn(async () => {})
    const queue = new SpeechJobQueue(lifetime.signal, { maxPending: 1, idleTimeoutMs: 50 }, idle, () => {})
    const gate = Promise.withResolvers<undefined>(), started = Promise.withResolvers<undefined>()
    const pending = queue.enqueue(async () => { started.resolve(undefined); await gate.promise; return 'ok' }, new AbortController().signal)
    await started.promise
    lifetime.abort(new Error('provider disposed'))
    gate.resolve(undefined)
    await expect(pending).resolves.toBe('ok')
    await vi.advanceTimersByTimeAsync(100)
    expect(idle).not.toHaveBeenCalled()
  })

  it('clears a pending idle timer when another job is enqueued', async () => {
    vi.useFakeTimers()
    const lifetime = new AbortController(), calls: string[] = []
    const queue = new SpeechJobQueue(lifetime.signal, { maxPending: 1, idleTimeoutMs: 50 },
      async () => { calls.push('idle') }, () => {})
    await queue.enqueue(async () => 'one', new AbortController().signal)
    await queue.enqueue(async () => 'two', new AbortController().signal)
    await vi.advanceTimersByTimeAsync(50)
    expect(calls).toEqual(['idle'])
    await queue.drain()
  })
})
