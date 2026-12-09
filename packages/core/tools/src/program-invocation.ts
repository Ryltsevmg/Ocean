/** Admission and settlement of middleware delegating to a program or one of its nested tools. */
import type { Context } from '@deepseek-ai/cordis'
import type { ToolExecution } from './contracts.ts'
import type { EffectFrame } from './effect-frame.ts'
import { HarnessError } from '@ocean/ocean-llm'

/** Host-only program ownership; never part of the model's tool schema. */
export const programLifetime = Symbol('program invocation lifetime')

/** Cancels program invocations at owner disposal, including stateless and agent-less programs. */
export class ProgramLifetime {
  private readonly controller = new AbortController()
  private readonly active = new Set<Promise<void>>()
  /** Cancellation shared with the caller's signal throughout preparation, dispatch and post-policy. */
  readonly signal = this.controller.signal

  /**
   * @param ctx - context which owns the program transport.
   * @param bind - install an invocation-local journal failure reporter for the actual program body, which
   * passes the invocation's effect frame to the nested calls it admits.
   */
  constructor(ctx: Context, readonly bind: (exec: ToolExecution, report: () => void, frame: EffectFrame) => () => void) {
    ctx.effect(() => async () => {
      this.controller.abort(new HarnessError('program tool owner disposed', 'PROGRAM_TOOL_DISPOSED'))
      await Promise.all(this.active)
    }, 'program invocation settlement')
  }

  /**
   * Retain one admitted invocation until result publication or scheduler abandonment.
   * @returns a release callback; absent when disposal has already closed admission.
   */
  enter(): (() => void) | undefined {
    if (this.signal.aborted) return undefined
    const done = Promise.withResolvers<void>()
    this.active.add(done.promise)
    return () => { this.active.delete(done.promise); done.resolve() }
  }
}

/**
 * Run scoped Cordis callbacks in order. A returned or throwing frame can no longer delegate;
 * if it delegated without waiting, cancel and join the entered subtree before publishing its outcome.
 * @param callbacks - receiver-bound listeners selected by the Cordis event service.
 * @param args - existing waterfall listener arguments, excluding next.
 * @param signal - original invocation cancellation.
 * @param terminal - innermost operation.
 * @param controller - cancel cooperative descendants when a listener stops waiting for them.
 * @param delegatedSignal - current wrapper signal to combine before entering its delegate.
 * @param cancelled - result for a live dispatch continuation whose input was cancelled before delegation.
 * Pre- and post-policy still evaluate decisions after cancellation.
 * @returns the outermost listener's result after descendant settlement.
 */
export function runProgramPolicy<T>(
  callbacks: readonly ((...args: never[]) => unknown)[], args: readonly unknown[], signal: AbortSignal,
  terminal: (signal: AbortSignal) => Promise<T>, controller: AbortController,
  delegatedSignal?: (inherited: AbortSignal) => AbortSignal, cancelled?: () => T,
): Promise<T> {
  let detached = false
  const invoke = (index: number, inherited: AbortSignal): Promise<T> => {
    const callback = callbacks[index]
    if (callback === undefined) return terminal(inherited)
    let closed = false
    let child: Promise<T> | undefined
    let settled = false
    const next = (): Promise<T> => {
      if (closed || child || detached) {
        const refused = Promise.reject<T>(new HarnessError('program middleware continuation is closed or already used', 'TOOL_CONTINUATION_CLOSED'))
        void refused.catch(() => undefined)
        return refused
      }
      const completion = Promise.withResolvers<T>()
      child = completion.promise
      void child.catch(() => undefined)
      try {
        const delegated = delegatedSignal?.(inherited) ?? inherited
        const work = cancelled && delegated.aborted ? Promise.resolve(cancelled()) : invoke(index + 1, delegated)
        void work.then((value) => {
          settled = true
          completion.resolve(value)
        }, (reason: unknown) => {
          settled = true
          completion.reject(reason)
        })
      } catch (error) { settled = true; completion.reject(error) }
      return child
    }
    const close = (): Promise<unknown> | undefined => {
      closed = true
      if (child && !settled) {
        detached = true
        controller.abort()
        return child.catch(() => undefined)
      }
    }
    /** Deliver the callback's outcome after an entered delegate joined, when one must. */
    const deliver = (outcome: () => T): Promise<T> => {
      const drain = close()
      return drain === undefined ? Promise.resolve().then(outcome) : drain.then(outcome)
    }
    try {
      const returned = Reflect.apply(callback, undefined, [...args, next]) as T | PromiseLike<T>
      if (returned !== null && (typeof returned === 'object' || typeof returned === 'function') && 'then' in returned && typeof returned.then === 'function') {
        return Promise.resolve(returned).then(
          value => deliver(() => value),
          (reason: unknown) => deliver(() => { throw reason }),
        )
      }
      return deliver(() => returned as T)
    } catch (error) {
      return deliver(() => { throw error })
    }
  }
  return invoke(0, signal)
}
