import { afterEach, describe, expect, it, vi } from 'vitest'
import { QuestionDeadline } from '../src/question-deadline.ts'

const deadlines: QuestionDeadline[] = []
afterEach(() => {
  for (const deadline of deadlines.splice(0)) deadline.close(new Error('test ended'))
  vi.useRealTimers()
})

function start(timeoutMs = 5_000) {
  vi.useFakeTimers()
  const expired = new Error('question timed out')
  const deadline = new QuestionDeadline(timeoutMs, expired)
  deadlines.push(deadline)
  return { deadline, expired }
}

describe('QuestionDeadline', () => {
  it('expires with its error and releases the timer', async () => {
    const { deadline, expired } = start()

    await vi.advanceTimersByTimeAsync(4_999)
    expect(deadline.signal.aborted).toBe(false)
    await vi.advanceTimersByTimeAsync(1)

    expect(deadline.signal.aborted).toBe(true)
    expect(deadline.signal.reason).toBe(expired)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('checks the wall clock when the event loop delayed the timer callback', () => {
    const { deadline, expired } = start()

    vi.setSystemTime(Date.now() + 6_000)
    expect(deadline.signal.aborted).toBe(false)
    deadline.checkExpiry()

    expect(deadline.signal.aborted).toBe(true)
    expect(deadline.signal.reason).toBe(expired)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('holds expiry permanently while the request stays open', async () => {
    const { deadline } = start()

    expect(deadline.hold()).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(10_000)
    vi.setSystemTime(Date.now() + 10_000)
    deadline.checkExpiry()

    expect(deadline.signal.aborted).toBe(false)
    expect(deadline.hold()).toBe(true)
  })

  it('refuses to hold an expired or already closed deadline', async () => {
    const timedOut = start()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(timedOut.deadline.signal.aborted).toBe(true)
    expect(timedOut.deadline.hold()).toBe(false)

    const delayed = start()
    vi.setSystemTime(Date.now() + 5_000)
    expect(delayed.deadline.hold()).toBe(false)
    expect(delayed.deadline.signal.reason).toBe(delayed.expired)

    const closed = start()
    const reason = new Error('request finished')
    closed.deadline.close(reason)
    expect(closed.deadline.signal.reason).toBe(reason)
    expect(closed.deadline.hold()).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('reports the remaining duration, then a hold, and a reconnecting observer sees only the hold', async () => {
    const { deadline } = start()
    await vi.advanceTimersByTimeAsync(1_000)

    const observer = new AbortController()
    const stream = deadline.watch(observer.signal)
    expect(await stream.next()).toEqual({ done: false, value: { remainingMs: 4_000 } })

    const held = stream.next()
    expect(deadline.hold()).toBe(true)
    expect(await held).toEqual({ done: false, value: { held: true } })
    expect(await stream.next()).toEqual({ done: true, value: undefined })

    const reconnected = deadline.watch(new AbortController().signal)
    expect(await reconnected.next()).toEqual({ done: false, value: { held: true } })
    expect(await reconnected.next()).toEqual({ done: true, value: undefined })
  })

  it('ends an observing stream without a hold when its observer aborts', async () => {
    const { deadline } = start()

    const alreadyAborted = new AbortController()
    alreadyAborted.abort()
    expect(await deadline.watch(alreadyAborted.signal).next()).toEqual({ done: true, value: undefined })

    const observer = new AbortController()
    const stream = deadline.watch(observer.signal)
    expect(await stream.next()).toEqual({ done: false, value: { remainingMs: 5_000 } })
    const end = stream.next()
    observer.abort()
    expect(await end).toEqual({ done: true, value: undefined })
    expect(deadline.signal.aborted).toBe(false)

    const betweenFrames = new AbortController()
    const second = deadline.watch(betweenFrames.signal)
    expect(await second.next()).toEqual({ done: false, value: { remainingMs: 5_000 } })
    betweenFrames.abort()
    expect(await second.next()).toEqual({ done: true, value: undefined })
  })

  it('ends an observing stream without a hold when the deadline expires or closes', async () => {
    const expiring = start()
    const stream = expiring.deadline.watch(new AbortController().signal)
    expect(await stream.next()).toEqual({ done: false, value: { remainingMs: 5_000 } })
    const end = stream.next()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(await end).toEqual({ done: true, value: undefined })
    expect(expiring.deadline.signal.reason).toBe(expiring.expired)

    const closed = start()
    const reason = new Error('request finished')
    closed.deadline.close(reason)
    expect(await closed.deadline.watch(new AbortController().signal).next())
      .toEqual({ done: true, value: undefined })
    expect(closed.deadline.signal.reason).toBe(reason)
  })
})
