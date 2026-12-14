/** Shared preparation-step transitions for Host-owned speech provider state. */

import z from '@deepseek-ai/schemastery'
import { MAX_TIMER_DELAY_MS } from '@ocean/ocean-timeout'
import type { SpeechPreparationState, SpeechPreparationStep } from './types.ts'

/** Shared config field schema entries for Host-owned speech provider timeouts and limits. */
export interface SpeechProviderLimitsSchema {
  readonly prepareTimeoutMs: z<number, number, 'defined'>
  readonly inferenceTimeoutMs: z<number, number, 'defined'>
  readonly idleTimeoutMs: z<number, number, 'defined'>
  readonly maxPending: z<number, number, 'defined'>
  readonly graceMs: z<number, number, 'defined'>
  readonly maxLogBytes: z<number, number, 'defined'>
  readonly maxResponseBytes: z<number, number, 'defined'>
}

/**
 * Shared config fields for Host-owned speech provider timeouts and limits.
 * @returns field schema entries shared by every speech provider config.
 */
export function speechProviderLimitsSchema(): SpeechProviderLimitsSchema {
  return {
    prepareTimeoutMs: z.natural().min(1).max(MAX_TIMER_DELAY_MS).default(3_600_000),
    inferenceTimeoutMs: z.natural().min(1).max(MAX_TIMER_DELAY_MS).default(120_000),
    idleTimeoutMs: z.natural().max(MAX_TIMER_DELAY_MS).default(300_000),
    maxPending: z.natural().min(1).default(4),
    graceMs: z.natural().min(1).max(MAX_TIMER_DELAY_MS).default(1000),
    maxLogBytes: z.natural().min(1).default(64 * 1024),
    maxResponseBytes: z.natural().min(1).default(128 * 1024),
  }
}

/** Preparation state with the step list always present. */
export type ShownPreparationState = SpeechPreparationState & { readonly steps: readonly SpeechPreparationStep[] }

/** Active preparation task shared by Host-owned speech providers. */
export interface PreparationTask {
  readonly abort: AbortController
  readonly settled: Promise<void>
  completed: boolean
}

/**
 * Shared preparation state, listener and task bookkeeping for Host-owned speech providers.
 * Subclasses own the provider-specific preparation steps and scheduling.
 */
export abstract class SpeechPreparationHost<Preparing extends PreparationTask = PreparationTask> {
  protected state: ShownPreparationState
  protected readonly listeners = new Set<() => void>()
  protected lastProgressAt = 0
  protected preparing: Preparing | undefined

  /** Minimum interval between repeated download-progress notifications. */
  protected abstract get progressIntervalMs(): number

  protected constructor(initial: ShownPreparationState) { this.state = initial }

  /**
   * Read the current Host-owned preparation state.
   * @returns the current Host-owned preparation state.
   */
  snapshot(): SpeechPreparationState { return this.state }

  /**
   * Observe readiness changes.
   * @param listener - invalidation callback.
   * @returns subscription disposer.
   */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  protected publish(state: SpeechPreparationState): void {
    if (this.preparing && ['ready', 'standby', 'unprepared', 'failed', 'cancelled'].includes(state.phase)) {
      this.preparing.completed = true
    }
    const next = advancePreparationState(this.state, state, this.lastProgressAt, this.progressIntervalMs)
    this.state = next.state
    this.lastProgressAt = next.lastProgressAt
    if (next.report) for (const listener of this.listeners) listener()
  }
}

/**
 * Apply a newly reported preparation state: advance its steps and throttle download-progress notifications.
 * @param previous - state shown before the change.
 * @param next - state reported by the provider.
 * @param lastProgressAt - performance.now() of the last reported progress.
 * @param intervalMs - minimum interval between unrelated download-progress updates.
 * @returns the state to show, the progress mark to retain, and whether listeners must be notified.
 */
export function advancePreparationState(
  previous: ShownPreparationState,
  next: SpeechPreparationState,
  lastProgressAt: number,
  intervalMs: number,
): { readonly state: ShownPreparationState; readonly lastProgressAt: number; readonly report: boolean } {
  const state: ShownPreparationState = { ...next, steps: advancePreparationSteps(previous.steps, next) }
  const now = performance.now()
  if (next.phase === 'downloading' && previous.phase === 'downloading' && next.resource === previous.resource
    && next.completedBytes !== next.totalBytes && now - lastProgressAt < intervalMs) {
    return { state, lastProgressAt, report: false }
  }
  return { state, lastProgressAt: now, report: true }
}

/**
 * Cancel an unfinished preparation task and wait for it to settle.
 * @param preparing - the owner's active task, when one exists.
 * @param publish - reports the cancelling state to the owner's listeners.
 * @returns after the task settles.
 */
export async function cancelPreparation(
  preparing: { readonly completed: boolean; readonly abort: AbortController; readonly settled: Promise<void> } | undefined,
  publish: (state: SpeechPreparationState) => void,
): Promise<void> {
  if (preparing === undefined) return
  if (!preparing.completed) {
    publish({ phase: 'cancelling', startedAt: Date.now() })
    preparing.abort.abort(new Error('Speech preparation cancelled'))
  }
  await preparing.settled
}

/**
 * Derive the visible step list for a newly reported preparation state.
 * @param previous - steps shown before the state change.
 * @param next - the state reported by the provider.
 * @returns the explicitly reported steps, or the previous steps advanced to match the state.
 */
export function advancePreparationSteps(
  previous: readonly SpeechPreparationStep[],
  next: SpeechPreparationState,
): readonly SpeechPreparationStep[] {
  return next.steps ?? previous.map((item): SpeechPreparationStep => {
    if (next.phase === 'ready') return { ...item, status: 'complete' }
    if (next.step === 'check' && item.kind !== 'check') return { kind: item.kind, status: 'pending' }
    if (next.step === item.kind) return item.status === 'running' ? item : { kind: item.kind, status: 'running', startedAt: Date.now() }
    if (item.status !== 'running') return item
    if (next.phase === 'standby') return { ...item, status: 'cancelled' }
    if (next.phase === 'failed' || next.phase === 'cancelled') return { ...item, status: next.phase }
    return next.step === undefined ? item : { ...item, status: 'complete' }
  })
}

/** Serial admission for Host-owned speech provider jobs: one at a time, bounded waiting, idle reclamation. */
export class SpeechJobQueue {
  private tail: Promise<void> = Promise.resolve()
  private pending = 0
  private idle: ReturnType<typeof setTimeout> | undefined
  private readonly lifetime: AbortSignal
  private readonly limits: { readonly maxPending: number; readonly idleTimeoutMs: number }
  private readonly onIdle: () => Promise<void>
  private readonly onIdleError: (error: unknown) => void

  /**
   * @param lifetime - abort signal for the provider lifetime.
   * @param limits - queue admission and idle reclamation limits.
   * @param onIdle - idle cleanup run once no accepted job remains.
   * @param onIdleError - logger for a failed idle cleanup.
   */
  constructor(
    lifetime: AbortSignal,
    limits: { readonly maxPending: number; readonly idleTimeoutMs: number },
    onIdle: () => Promise<void>,
    onIdleError: (error: unknown) => void,
  ) {
    this.lifetime = lifetime
    this.limits = limits
    this.onIdle = onIdle
    this.onIdleError = onIdleError
  }

  /**
   * Run one accepted job after every earlier job settles.
   * @param run - the job, receiving the combined caller and lifetime signal.
   * @param signal - caller cancellation.
   * @returns the job result.
   */
  async enqueue<T>(run: (signal: AbortSignal) => Promise<T>, signal: AbortSignal): Promise<T> {
    const combined = AbortSignal.any([signal, this.lifetime])
    combined.throwIfAborted()
    if (this.pending >= this.limits.maxPending) throw new Error('Speech transcription queue is full')
    clearTimeout(this.idle)
    this.pending++
    const job = this.tail.then(async () => {
      combined.throwIfAborted()
      return await run(combined)
    })
    this.tail = job.then(() => undefined, () => undefined).finally(() => {
      this.pending--
      if (this.pending === 0 && !this.lifetime.aborted && this.limits.idleTimeoutMs > 0) {
        this.idle = setTimeout(() => {
          this.tail = this.tail.then(this.onIdle)
          void this.tail.catch(this.onIdleError)
        }, this.limits.idleTimeoutMs)
      }
    })
    return await job
  }

  /** Stop the idle timer and wait for every accepted job to settle. */
  async drain(): Promise<void> {
    clearTimeout(this.idle)
    await this.tail
  }
}
