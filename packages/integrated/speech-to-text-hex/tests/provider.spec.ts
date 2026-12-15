/** Host-owned HEX provider readiness, queueing, cancellation, and disposal over a managed helper. */
import { Context } from '@deepseek-ai/cordis'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { SpeechPreparationState } from '@ocean/ocean-experimental-speech-to-text/types'
import type { HexModel, HexProgress, HexTranscript } from '../src/service.ts'
import { Config } from '../src/config.ts'
import { HexProvider } from '../src/provider.ts'

type Handshake = { url: string; token: string; pid: number }

const service = vi.hoisted(() => ({
  start: vi.fn<() => Promise<Handshake>>(),
  models: vi.fn<(signal: AbortSignal) => Promise<readonly HexModel[]>>(),
  prepare: vi.fn<(model: string, language: string, signal: AbortSignal, report: (progress: HexProgress) => void) => Promise<void>>(),
  transcribe: vi.fn<(audio: Uint8Array, model: string, language: string, signal: AbortSignal) => Promise<HexTranscript>>(),
  stop: vi.fn<() => Promise<void>>(),
  instances: 0,
}))

vi.mock('../src/service.ts', () => ({
  HexService: class {
    constructor() { service.instances++ }
    start = service.start
    models = service.models
    prepare = service.prepare
    transcribe = service.transcribe
    stop = service.stop
  },
}))

const audio = new Uint8Array(46)
const signal = (): AbortSignal => new AbortController().signal

beforeEach(() => {
  service.instances = 0
  service.start.mockReset().mockResolvedValue({ url: 'http://127.0.0.1:9000', token: 'secret', pid: 42 })
  service.models.mockReset().mockResolvedValue([{
    id: 'sense_voice_small', name: 'SenseVoice Small', installed: true, verified: true, downloadBytes: 100,
  }])
  service.prepare.mockReset().mockResolvedValue(undefined)
  service.transcribe.mockReset().mockResolvedValue({ transcript: 'hello', durationMs: 1500 })
  service.stop.mockReset().mockResolvedValue(undefined)
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

function setup(overrides: Partial<Config> = {}) {
  const ctx = new Context()
  const config = Config({ model: 'sense_voice_small', executable: 'hex', idleTimeoutMs: 0, ...overrides })
  return { ctx, config, provider: new HexProvider(ctx, config) }
}

function expectState(provider: HexProvider, predicate: (state: SpeechPreparationState) => boolean): Promise<void> {
  const ready = Promise.withResolvers<undefined>()
  const check = (): boolean => predicate(provider.snapshot())
  const unsubscribe = provider.subscribe(() => { if (check()) ready.resolve(undefined) })
  if (check()) { unsubscribe(); ready.resolve(undefined) }
  void ready.promise.finally(() => { unsubscribe() })
  return ready.promise
}

async function joinPreparation(provider: HexProvider): Promise<void> {
  await provider.cancel()
}

it('publishes immutable provider facts and rejects a manual download source', () => {
  const { provider } = setup()
  expect(provider.info).toMatchObject({
    id: 'hex-local', name: 'Hex (SenseVoice Small)', location: 'host-local',
    languages: ['auto', 'zh', 'en', 'yue', 'ja', 'ko'],
    setupEstimate: {
      recommendedDiskBytes: 252_684_608 + 100_000_000, expectedMemoryBytes: 1_000_000_000,
      minimumMinutes: 1, maximumMinutes: 10,
    },
  })
  expect(provider.snapshot()).toEqual({
    phase: 'unprepared', steps: [
      { kind: 'check', status: 'pending' }, { kind: 'model', status: 'pending' },
      { kind: 'verify', status: 'pending' }, { kind: 'load', status: 'pending' },
    ],
  })
  expect(() => { provider.prepare({ downloadSource: 'https://mirror.example' }) }).toThrow('HEX manages model downloads')
  expect(service.start).not.toHaveBeenCalled()
})

it.each([
  { installed: false, verified: false, downloadBytes: undefined, totalBytes: 252_684_608 },
  { installed: false, verified: true, downloadBytes: 55, totalBytes: 55 },
  { installed: true, verified: false, downloadBytes: 55, totalBytes: 55 },
  { installed: true, verified: true, downloadBytes: 55, totalBytes: undefined },
])('prepares from catalog state %j and publishes readiness', async (state) => {
  const { provider } = setup()
  service.models.mockResolvedValue([{ id: 'sense_voice_small', name: 'SenseVoice Small', ...state }])
  const states: SpeechPreparationState[] = []
  provider.subscribe(() => { states.push(provider.snapshot()) })
  const ready = expectState(provider, value => value.phase === 'ready')
  provider.prepare()
  await ready
  await joinPreparation(provider)
  expect(service.start).toHaveBeenCalledOnce()
  expect(service.models).toHaveBeenCalledWith(expect.any(AbortSignal))
  expect(service.prepare).toHaveBeenCalledWith('sense_voice_small', 'auto', expect.any(AbortSignal), expect.any(Function))
  const downloading = states.find(value => value.phase === 'downloading')
  if (state.installed && state.verified) {
    expect(downloading).toBeUndefined()
    expect(states.some(value => value.phase === 'checking' && value.step === 'verify')).toBe(true)
  } else {
    expect(downloading).toMatchObject({
      phase: 'downloading', step: 'model', resource: 'sense_voice_small', completedBytes: 0, totalBytes: state.totalBytes,
    })
  }
  expect(provider.snapshot().phase).toBe('ready')
  expect(service.stop).not.toHaveBeenCalled()
})

it('maps helper progress frames to preparation states and reuses a started service', async () => {
  const { provider } = setup({ progressIntervalMs: 1 })
  service.models.mockResolvedValue([{ id: 'sense_voice_small', name: 'SenseVoice Small', installed: false, verified: false, downloadBytes: 100 }])
  const progressStates: SpeechPreparationState[] = []
  service.prepare.mockImplementationOnce(async (_model, _language, _signal, report) => {
    for (const item of [
      { type: 'downloading', downloadedBytes: 10, totalBytes: 20 },
      { type: 'verifying' },
      { type: 'loading' },
    ] as const) {
      report(item)
      progressStates.push(provider.snapshot())
    }
  })
  const ready = expectState(provider, value => value.phase === 'ready')
  provider.prepare()
  await ready
  await joinPreparation(provider)
  expect(progressStates[0]).toMatchObject({
    phase: 'downloading', step: 'model', resource: 'sense_voice_small', completedBytes: 10, totalBytes: 20,
  })
  const modelStep = progressStates[0]?.steps?.find(item => item.kind === 'model')
  expect(modelStep).toMatchObject({ status: 'running' })
  expect(typeof modelStep?.startedAt).toBe('number')
  expect(progressStates[1]).toMatchObject({ phase: 'checking', step: 'verify' })
  expect(progressStates[2]).toMatchObject({ phase: 'loading', step: 'load' })
  expect(service.instances).toBe(1)

  let leftReady = false
  const preparedAgain = Promise.withResolvers<undefined>()
  const unsubscribe = provider.subscribe(() => {
    if (provider.snapshot().phase !== 'ready') leftReady = true
    else if (leftReady) preparedAgain.resolve(undefined)
  })
  provider.prepare()
  await preparedAgain.promise
  unsubscribe()
  await joinPreparation(provider)
  expect(service.start).toHaveBeenCalledOnce()
  expect(service.instances).toBe(1)
  expect(service.models).toHaveBeenCalledTimes(2)
  expect(service.prepare).toHaveBeenCalledTimes(2)
})

it('joins a second preparation request while one is active', async () => {
  const { provider } = setup()
  const entered = Promise.withResolvers<undefined>(), release = Promise.withResolvers<undefined>()
  service.prepare.mockImplementation(async () => {
    entered.resolve(undefined)
    await release.promise
  })
  const ready = expectState(provider, value => value.phase === 'ready')
  provider.prepare()
  await entered.promise
  provider.prepare()
  await Promise.resolve()
  expect(service.start).toHaveBeenCalledOnce()
  expect(service.prepare).toHaveBeenCalledOnce()
  release.resolve(undefined)
  await ready
  await joinPreparation(provider)
})

it('fails preparation when the catalog lacks the configured model or the helper fails', async () => {
  const missing = setup()
  service.models.mockResolvedValueOnce([{ id: 'other', name: 'Other', installed: true, verified: true, downloadBytes: 1 }])
  const missingFailure = expectState(missing.provider, value => value.phase === 'failed')
  missing.provider.prepare()
  await missingFailure
  expect(missing.provider.snapshot()).toMatchObject({
    phase: 'failed', message: 'HEX does not offer the configured model: sense_voice_small',
  })
  await joinPreparation(missing.provider)
  expect(service.stop).toHaveBeenCalledOnce()

  const failedStart = setup()
  service.start.mockRejectedValueOnce(new Error('start failed'))
  const startFailure = expectState(failedStart.provider, value => value.phase === 'failed')
  failedStart.provider.prepare()
  await startFailure
  expect(failedStart.provider.snapshot()).toMatchObject({ phase: 'failed', message: 'start failed' })
  await joinPreparation(failedStart.provider)
  expect(service.stop).toHaveBeenCalledOnce()

  const nonError = setup()
  service.prepare.mockRejectedValueOnce('helper boom')
  const stringFailure = expectState(nonError.provider, value => value.phase === 'failed')
  nonError.provider.prepare()
  await stringFailure
  expect(nonError.provider.snapshot()).toMatchObject({ phase: 'failed', message: 'helper boom' })
  await joinPreparation(nonError.provider)
  expect(service.stop).toHaveBeenCalledTimes(2)
})

it('rejects preparation after disposal', async () => {
  const { provider } = setup()
  await provider.dispose()
  expect(() => { provider.prepare() }).toThrow('HEX speech provider disposed')
  expect(service.start).not.toHaveBeenCalled()
})

it('cancels active preparation and admits a later retry', async () => {
  const { provider } = setup()
  const entered = Promise.withResolvers<undefined>()
  service.prepare.mockImplementationOnce((_model, _language, preparationSignal) => new Promise<void>((_resolve, reject) => {
    entered.resolve(undefined)
    preparationSignal.addEventListener('abort', () => { reject(new Error('prepare aborted')) }, { once: true })
  }))
  const cancelled = expectState(provider, value => value.phase === 'cancelled')
  provider.prepare()
  await entered.promise
  await provider.cancel()
  await cancelled
  expect(provider.snapshot().phase).toBe('cancelled')
  expect(service.stop).toHaveBeenCalledOnce()

  const ready = expectState(provider, value => value.phase === 'ready')
  provider.prepare()
  await ready
  await joinPreparation(provider)
  expect(service.start).toHaveBeenCalledTimes(2)
  expect(provider.snapshot().phase).toBe('ready')
})

it('cancels without an active preparation', async () => {
  const { provider } = setup()
  await provider.cancel()
  expect(provider.snapshot().phase).toBe('unprepared')
})

it('validates language and upload limits and requires preparation before recording', async () => {
  const { provider } = setup({ maxAudioBytes: 46 })
  await expect(provider.transcribe({ audio, language: 'fr' }, signal())).rejects.toThrow('Unsupported HEX language: fr')
  await expect(provider.transcribe({ audio: new Uint8Array(47), language: 'auto' }, signal()))
    .rejects.toThrow('exceeds the HEX upload limit')
  await expect(provider.transcribe({ audio, language: 'auto' }, signal()))
    .rejects.toThrow('Prepare the local speech provider before recording')
  expect(service.start).not.toHaveBeenCalled()
})

it('transcribes a prepared recording and retains readiness after an inference error', async () => {
  const { provider } = setup({ maxAudioBytes: 46 })
  const ready = expectState(provider, value => value.phase === 'ready')
  provider.prepare()
  await ready
  await joinPreparation(provider)
  const result = await provider.transcribe({ audio, language: 'zh' }, signal())
  expect(result).toMatchObject({ text: 'hello', audioSeconds: 1.5 })
  expect(result.inferenceSeconds).toBeGreaterThanOrEqual(0)
  expect(service.transcribe).toHaveBeenCalledWith(audio, 'sense_voice_small', 'zh', expect.any(AbortSignal))
  service.transcribe.mockRejectedValueOnce(new Error('inference failed'))
  await expect(provider.transcribe({ audio, language: 'auto' }, signal())).rejects.toThrow('inference failed')
  expect(provider.snapshot().phase).toBe('ready')
  expect(service.stop).not.toHaveBeenCalled()
  await provider.dispose()
  expect(service.stop).toHaveBeenCalledOnce()
})

it('returns to standby on idle cleanup and wakes the helper for the next recording', async () => {
  const { provider } = setup({ idleTimeoutMs: 10 })
  const ready = expectState(provider, value => value.phase === 'ready')
  provider.prepare()
  await ready
  await vi.waitFor(() => { expect(provider.snapshot().phase).toBe('standby') }, { timeout: 1000 })
  expect(service.stop).toHaveBeenCalledOnce()

  const states: SpeechPreparationState[] = []
  provider.subscribe(() => { states.push(provider.snapshot()) })
  service.prepare.mockImplementationOnce(async (_model, _language, _wakeSignal, report) => {
    report({ type: 'loading' })
  })
  const result = await provider.transcribe({ audio, language: 'en' }, signal())
  expect(result).toMatchObject({ text: 'hello', audioSeconds: 1.5 })
  expect(provider.snapshot().phase).toBe('ready')
  expect(service.start).toHaveBeenCalledTimes(2)
  expect(service.instances).toBe(2)
  expect(service.prepare).toHaveBeenLastCalledWith('sense_voice_small', 'auto', expect.any(AbortSignal), expect.any(Function))
  expect(states).toEqual(expect.arrayContaining([
    expect.objectContaining({ phase: 'loading', step: 'load' }),
    expect.objectContaining({ phase: 'ready' }),
  ]))
  await provider.dispose()
  expect(service.stop).toHaveBeenCalledTimes(2)
})

it('returns to standby when waking fails or is cancelled before inference', async () => {
  const { provider } = setup({ idleTimeoutMs: 10 })
  const ready = expectState(provider, value => value.phase === 'ready')
  provider.prepare()
  await ready
  await vi.waitFor(() => { expect(provider.snapshot().phase).toBe('standby') }, { timeout: 1000 })
  expect(service.stop).toHaveBeenCalledOnce()

  service.start.mockRejectedValueOnce(new Error('wake failed'))
  await expect(provider.transcribe({ audio, language: 'en' }, signal())).rejects.toThrow('wake failed')
  expect(provider.snapshot().phase).toBe('standby')
  expect(service.stop).toHaveBeenCalledOnce()

  const entered = Promise.withResolvers<undefined>()
  service.prepare.mockImplementationOnce((_model, _language, wakeSignal) => new Promise<void>((_resolve, reject) => {
    entered.resolve(undefined)
    wakeSignal.addEventListener('abort', () => { reject(wakeSignal.reason instanceof Error ? wakeSignal.reason : new Error('HEX wake aborted')) }, { once: true })
  }))
  const abort = new AbortController()
  const waking = provider.transcribe({ audio, language: 'zh' }, abort.signal)
  await entered.promise
  abort.abort(new Error('recording cancelled'))
  await expect(waking).rejects.toThrow('recording cancelled')
  expect(provider.snapshot().phase).toBe('standby')
  expect(service.stop).toHaveBeenCalledTimes(2)
  await provider.dispose()
})

it('aborts active preparation and joins the managed service on disposal', async () => {
  const { provider, ctx } = setup()
  service.models.mockResolvedValue([{ id: 'sense_voice_small', name: 'SenseVoice Small', installed: false, verified: false, downloadBytes: 100 }])
  const entered = Promise.withResolvers<undefined>()
  let preparationSignal: AbortSignal | undefined
  service.prepare.mockImplementationOnce((_model, _language, wakeSignal) => {
    preparationSignal = wakeSignal
    entered.resolve(undefined)
    return new Promise<void>((_resolve, reject) => {
      wakeSignal.addEventListener('abort', () => { reject(wakeSignal.reason instanceof Error ? wakeSignal.reason : new Error('HEX wake aborted')) }, { once: true })
    })
  })
  const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
  provider.prepare()
  await entered.promise
  expect(provider.snapshot().phase).toBe('downloading')
  await provider.dispose()
  expect(preparationSignal?.aborted).toBe(true)
  expect(preparationSignal?.reason).toEqual(new Error('HEX speech provider disposed'))
  expect(service.stop).toHaveBeenCalledOnce()
  expect(warn).not.toHaveBeenCalled()
})

it('disposes a completed preparation without re-aborting its settled task', async () => {
  const { provider } = setup()
  let disposing: Promise<void> | undefined
  const disposes = Promise.withResolvers<undefined>()
  const unsubscribe = provider.subscribe(() => {
    if (provider.snapshot().phase !== 'ready' || disposing !== undefined) return
    disposing = provider.dispose()
    disposes.resolve(undefined)
  })
  provider.prepare()
  await disposes.promise
  await disposing
  unsubscribe()
  expect(service.stop).toHaveBeenCalledOnce()
  expect(() => { provider.prepare() }).toThrow('HEX speech provider disposed')
})

it('logs helper cleanup failures during disposal', async () => {
  const { provider, ctx } = setup()
  const ready = expectState(provider, value => value.phase === 'ready')
  provider.prepare()
  await ready
  await joinPreparation(provider)
  const failure = new Error('stop failed')
  service.stop.mockRejectedValueOnce(failure)
  const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
  await provider.dispose()
  expect(warn).toHaveBeenCalledWith('HEX service cleanup failed', failure)
})

it('runs idle cleanup without publishing standby when preparation never completed', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const { provider } = setup({ idleTimeoutMs: 10 })
  await expect(provider.transcribe({ audio, language: 'auto' }, signal()))
    .rejects.toThrow('Prepare the local speech provider before recording')
  await vi.advanceTimersByTimeAsync(0)
  await vi.advanceTimersByTimeAsync(10)
  expect(provider.snapshot().phase).toBe('unprepared')
  await provider.dispose()
})

it('rejects inference when the wake path leaves no helper service', async () => {
  const { provider } = setup({ maxAudioBytes: 46 })
  const ready = expectState(provider, value => value.phase === 'ready')
  provider.prepare()
  await ready
  await joinPreparation(provider)
  Reflect.set(provider, 'wake', async () => {})
  Reflect.set(provider, 'warm', false)
  Reflect.set(provider, 'service', undefined)
  await expect(provider.transcribe({ audio, language: 'auto' }, signal())).rejects.toThrow('HEX service is unavailable')
  expect(provider.snapshot().phase).toBe('standby')
  await provider.dispose()
})

it('logs idle cleanup failures reported through the job queue', async () => {
  const { provider, ctx } = setup({ idleTimeoutMs: 10 })
  const ready = expectState(provider, value => value.phase === 'ready')
  provider.prepare()
  await ready
  const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
  const observerFailure = new Error('observer failed')
  const unsubscribe = provider.subscribe(() => {
    if (provider.snapshot().phase !== 'standby') return
    unsubscribe()
    throw observerFailure
  })
  await vi.waitFor(() => {
    expect(warn).toHaveBeenCalledWith('HEX service idle cleanup failed', observerFailure)
  }, { timeout: 1000 })
  expect(service.stop).toHaveBeenCalledOnce()
  await expect(provider.dispose()).rejects.toBe(observerFailure)
})
