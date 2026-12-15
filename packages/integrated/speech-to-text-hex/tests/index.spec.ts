/** The HEX plugin registers its provider with the speech registry and disposes owned work with its fiber. */
import { expect, it, vi } from 'vitest'
import type { SpeechProvider } from '@ocean/ocean-experimental-speech-to-text/types'
import type { Config } from '../src/config.ts'
import { apply, inject, name } from '../src/index.ts'

const providerMock = vi.hoisted(() => ({
  construct: vi.fn(),
  dispose: vi.fn(),
  transcribe: vi.fn(),
  info: { id: 'hex-local', name: 'Hex (SenseVoice Small)', location: 'host-local', languages: ['auto', 'zh'] },
}))

vi.mock('../src/provider.ts', () => ({
  HexProvider: class {
    readonly info = providerMock.info
    constructor(ctx: unknown, config: unknown) { providerMock.construct(ctx, config) }
    dispose = providerMock.dispose
    transcribe = providerMock.transcribe
  },
}))

it('registers the provider as a function plugin and disposes it with its contributing fiber', async () => {
  expect(name).toBe('experimental-speech-to-text-hex')
  expect(inject).toEqual(['speechToText', 'subprocess'])
  let disposeEffect!: () => Promise<void>
  let registered: SpeechProvider | undefined
  const order: string[] = []
  let releaseUnregister!: () => void
  const unregister = vi.fn(() => new Promise<void>((resolve) => {
    order.push('unregister')
    releaseUnregister = resolve
  }))
  const register = vi.fn((provider: SpeechProvider) => {
    registered = provider
    return unregister
  })
  const ctx = {
    effect: (setup: () => () => Promise<void>) => {
      disposeEffect = setup()
    },
    speechToText: { register },
  }
  const config = { providerId: 'hex-local', model: 'sense_voice_small' } as Config
  apply(ctx as never, config)
  expect(providerMock.construct).toHaveBeenCalledWith(ctx, config)
  expect(register).toHaveBeenCalledOnce()
  expect(registered?.info).toBe(providerMock.info)
  expect(registered?.preparation).toMatchObject({ info: providerMock.info })

  const input = { audio: new Uint8Array([1, 2]), language: 'auto' }
  const signal = AbortSignal.abort()
  providerMock.transcribe.mockResolvedValueOnce({ text: 'hello', audioSeconds: 1, inferenceSeconds: 0.1 })
  await expect(registered!.transcribe(input, signal)).resolves.toEqual({ text: 'hello', audioSeconds: 1, inferenceSeconds: 0.1 })
  expect(providerMock.transcribe).toHaveBeenCalledWith(input, signal)

  providerMock.dispose.mockImplementationOnce(async () => { order.push('dispose') })
  const disposing = disposeEffect()
  await Promise.resolve()
  expect(order).toEqual(['unregister', 'dispose'])
  releaseUnregister()
  await disposing
  expect(unregister).toHaveBeenCalledOnce()
  expect(providerMock.dispose).toHaveBeenCalledOnce()
})
