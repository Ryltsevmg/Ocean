/** HEX runtime configuration defaults and validation for deployment-varying choices. */
import { afterEach, expect, it, vi } from 'vitest'
import { Config } from '../src/config.ts'

const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
afterEach(() => {
  Object.defineProperty(process, 'platform', platform)
  vi.resetModules()
})

it('resolves local runtime, limit, and download defaults', () => {
  const expectedExecutable = process.platform === 'darwin' ? '/Applications/Hex.app/Contents/MacOS/hex' : 'hex'
  expect(Config({})).toEqual({
    providerId: 'hex-local',
    executable: expectedExecutable,
    model: 'whisper_large_v3_turbo',
    proxyUrl: undefined,
    startTimeoutMs: 30_000,
    prepareTimeoutMs: 3_600_000,
    inferenceTimeoutMs: 120_000,
    idleTimeoutMs: 300_000,
    maxPending: 4,
    graceMs: 1000,
    maxLogBytes: 64 * 1024,
    maxResponseBytes: 128 * 1024,
    maxProgressBytes: 8 * 1024 * 1024,
    maxAudioBytes: 64 * 1024 * 1024,
    progressIntervalMs: 100,
  })
  expect(Config({ model: 'gigaam_v3', executable: '/opt/hex', proxyUrl: 'https://proxy.example:8443',
    maxAudioBytes: 46, progressIntervalMs: 1 })).toMatchObject({
    model: 'gigaam_v3', executable: '/opt/hex', proxyUrl: 'https://proxy.example:8443',
    maxAudioBytes: 46, progressIntervalMs: 1,
  })
})

it('rejects models, proxy schemes, and audio limits outside the supported ranges', () => {
  expect(() => Config({ model: 'unknown' as never })).toThrow()
  expect(() => Config({ proxyUrl: 'ftp://proxy.example' })).toThrow()
  expect(() => Config({ maxAudioBytes: 45 })).toThrow()
  expect(() => Config({ startTimeoutMs: 0 })).toThrow()
})

it('defaults to the macOS application bundle executable on darwin', async () => {
  Object.defineProperty(process, 'platform', { value: 'darwin' })
  vi.resetModules()
  const darwin = await import('../src/config.ts')
  expect(darwin.Config({}).executable).toBe('/Applications/Hex.app/Contents/MacOS/hex')
})
