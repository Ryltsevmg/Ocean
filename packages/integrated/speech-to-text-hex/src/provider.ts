/** Host-owned readiness and transcription over one managed HEX service. */
import type { Context } from '@deepseek-ai/cordis'
import { deadline } from '@ocean/ocean-timeout'
import type {
  SpeechInput, SpeechPreparation, SpeechPreparationOptions, SpeechPreparationState,
  SpeechPreparationStepKind, SpeechProviderId, SpeechProviderInfo, Transcript,
} from '@ocean/ocean-experimental-speech-to-text/types'
import { cancelPreparation, SpeechJobQueue, SpeechPreparationHost } from '@ocean/ocean-experimental-speech-to-text/preparation'
import { modelEntry, type HexModelEntry } from './catalog.ts'
import type { Config } from './config.ts'
import { HexService, type HexProgress } from './service.ts'

/** Steps HEX preparation can report; the helper owns model download, verification, and warm-up. */
const STEP_KINDS: readonly SpeechPreparationStepKind[] = ['check', 'model', 'verify', 'load']

type HexPreparation = { abort: AbortController; settled: Promise<void>; completed: boolean }

/** One provider instance: serial work, one warm helper, and immutable public facts. */
export class HexProvider extends SpeechPreparationHost<HexPreparation> implements SpeechPreparation {
  /** Public facts registered with the speech registry. */
  readonly info: SpeechProviderInfo
  private readonly ctx: Context
  private readonly config: Config
  private readonly entry: HexModelEntry
  private service: HexService | undefined
  private warm = false
  private readonly lifetime = new AbortController()
  private readonly queue: SpeechJobQueue
  constructor(ctx: Context, config: Config) {
    super({ phase: 'unprepared', steps: STEP_KINDS.map(kind => ({ kind, status: 'pending' })) })
    this.ctx = ctx
    this.config = config
    this.entry = modelEntry(config.model)
    this.queue = new SpeechJobQueue(
      this.lifetime.signal,
      config,
      async () => {
        await this.reset()
        if (this.state.phase === 'ready') this.publish({ phase: 'standby' })
      },
      (error) => { this.ctx.logger.warn('HEX service idle cleanup failed', error) },
    )
    this.info = {
      id: config.providerId as SpeechProviderId, name: `Hex (${this.entry.label})`, location: 'host-local',
      languages: this.entry.languages,
      setupEstimate: { recommendedDiskBytes: this.entry.downloadBytes + 100_000_000, expectedMemoryBytes: this.entry.memoryBytes,
        minimumMinutes: 1, maximumMinutes: 10 },
    }
  }

  protected get progressIntervalMs(): number { return this.config.progressIntervalMs }

  /**
   * Start or join one Host-owned preparation task.
   * @param options - download source selection; HEX manages its own sources, so any choice is rejected.
   */
  prepare(options: SpeechPreparationOptions = {}): void {
    if (options.downloadSource !== undefined) throw new Error('HEX manages model downloads; a download source cannot be selected')
    this.run(async (signal) => {
      using preparation = deadline(signal, this.config.prepareTimeoutMs, 'SPEECH_HEX_PREPARE_TIMEOUT')
      await this.startPreparation(preparation.signal)
    })
  }

  private run(run: (signal: AbortSignal) => Promise<void>): void {
    if (this.preparing) return
    this.lifetime.signal.throwIfAborted()
    const abort = new AbortController()
    const task = { abort, settled: Promise.resolve(), completed: false }
    this.preparing = task
    task.settled = this.queue.enqueue(run, abort.signal)
      .catch(async (error: unknown) => {
        if (this.lifetime.signal.aborted) return
        this.publish(abort.signal.aborted ? { phase: 'cancelled' } : {
          phase: 'failed', message: error instanceof Error ? error.message : String(error),
        })
        await this.reset()
      }).finally(() => { this.preparing = undefined })
  }

  private async startPreparation(signal: AbortSignal): Promise<void> {
    this.publish({ phase: 'checking', step: 'check', startedAt: Date.now() })
    const service = await this.startService(signal)
    const model = (await service.models(signal)).find(entry => entry.id === this.config.model)
    if (model === undefined) throw new Error(`HEX does not offer the configured model: ${this.config.model}`)
    this.publish(model.installed && model.verified
      ? { phase: 'checking', step: 'verify', startedAt: Date.now() }
      : { phase: 'downloading', step: 'model', resource: this.config.model, completedBytes: 0,
        totalBytes: model.downloadBytes ?? this.entry.downloadBytes })
    await service.prepare(this.config.model, this.entry.prepareLanguage, signal,
      (progress) => { this.publish(this.progressState(progress)) })
    signal.throwIfAborted()
    this.warm = true
    this.publish({ phase: 'ready' })
  }

  private progressState(progress: HexProgress): SpeechPreparationState {
    if (progress.type === 'downloading') {
      return { phase: 'downloading', step: 'model', resource: this.config.model,
        completedBytes: progress.downloadedBytes, totalBytes: progress.totalBytes }
    }
    return progress.type === 'verifying'
      ? { phase: 'checking', step: 'verify', startedAt: Date.now() }
      : { phase: 'loading', step: 'load', startedAt: Date.now() }
  }

  private async startService(signal: AbortSignal): Promise<HexService> {
    if (this.service !== undefined) return this.service
    const service = new HexService(this.ctx, this.config)
    await service.start(signal)
    this.service = service
    return service
  }

  /** Cancel unfinished preparation; completed readiness is retained. @returns after its queued or active work settles. */
  async cancel(): Promise<void> { await cancelPreparation(this.preparing, (state) => { this.publish(state) }) }

  /**
   * Queue one bounded recording; cancellation never leaves native inference running after settlement.
   * @param input - complete WAV and language hint.
   * @param signal - caller cancellation.
   * @returns recognized text.
   */
  async transcribe(input: SpeechInput, signal: AbortSignal): Promise<Transcript> {
    if (!this.info.languages.includes(input.language)) throw new Error(`Unsupported HEX language: ${input.language}`)
    if (input.audio.byteLength > this.config.maxAudioBytes) throw new Error('Speech audio exceeds the HEX upload limit')
    return await this.queue.enqueue(async (combined) => {
      const phase = this.state.phase
      if (phase !== 'ready' && phase !== 'standby') throw new Error('Prepare the local speech provider before recording')
      using inference = deadline(combined, this.config.inferenceTimeoutMs, 'SPEECH_HEX_INFERENCE_TIMEOUT')
      try {
        if (!this.warm || this.service === undefined) await this.wake(inference.signal)
        const service = this.service
        if (service === undefined) throw new Error('HEX service is unavailable')
        const started = performance.now()
        const result = await service.transcribe(input.audio, this.config.model, input.language, inference.signal)
        return { text: result.transcript, audioSeconds: result.durationMs / 1000,
          inferenceSeconds: (performance.now() - started) / 1000 }
      } catch (error) {
        if (inference.signal.aborted || !this.warm) {
          await this.reset()
          this.publish({ phase: 'standby' })
        }
        throw error
      }
    }, signal)
  }

  private async wake(signal: AbortSignal): Promise<void> {
    this.publish({ phase: 'loading', step: 'load', startedAt: Date.now() })
    const service = await this.startService(signal)
    await service.prepare(this.config.model, this.entry.prepareLanguage, signal, () => {})
    this.warm = true
    this.publish({ phase: 'ready' })
  }

  private async reset(): Promise<void> {
    this.warm = false
    const service = this.service
    this.service = undefined
    if (service === undefined) return
    try { await service.stop() } catch (error) { this.ctx.logger.warn('HEX service cleanup failed', error) }
  }

  /** Stop the helper and join accepted work; called when the contributing fiber unloads. */
  async dispose(): Promise<void> {
    this.lifetime.abort(new Error('HEX speech provider disposed'))
    const task = this.preparing
    if (task !== undefined) {
      if (!task.completed) task.abort.abort(this.lifetime.signal.reason)
      await task.settled
    }
    await this.queue.drain()
    await this.reset()
    this.listeners.clear()
  }
}
