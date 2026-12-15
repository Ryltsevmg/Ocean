import { homedir, tmpdir } from 'node:os'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Mock } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { BrowserSetup, defaultRoots, registrationModule } from './sources.ts'
import { cleanupFixtures, fixture } from './fixture.ts'

const contexts: Context[] = []
const temporaryRoots: string[] = []

afterEach(async () => {
  vi.unstubAllEnvs()
  for (const ctx of contexts.splice(0)) { try { await ctx.fiber.dispose() } catch { /* cleanup failure is asserted by the test */ } }
  for (const root of temporaryRoots.splice(0)) await rm(root, { recursive: true, force: true })
  await cleanupFixtures()
})

function config(overrides: Record<string, unknown> = {}) {
  return {
    enabled: false, endpoint: 'http://127.0.0.1:19988', tokenFile: '', browser: '',
    allowedOrigins: [], handoffTimeoutMs: 5_000, timeoutMs: 1_000, maxResponseBytes: 10_000,
    ...overrides,
  }
}

interface SetupStatus {
  revision: string
  enabled: boolean
  writable: boolean
  blocked: boolean
  configuration: { endpoint: string; tokenFile: string; browser: string; allowedOrigins: string[] }
  connection: string
  relay: { state: string; paired: boolean; pairedOffline: boolean; instanceId?: string }
}

interface SetupService {
  relayStatus: unknown
  status(): SetupStatus
  poll(signal: AbortSignal): Promise<unknown>
  testConnection(): Promise<unknown>
  save(payload: unknown): Promise<SetupStatus>
  discover(payload: unknown, signal: AbortSignal): Promise<unknown>
  ensureAwake(signal: AbortSignal): Promise<void>
  install(signal: AbortSignal): Promise<unknown>
  dispatch(endpoint: string, payload: unknown, signal: AbortSignal): Promise<unknown>
  wake(signal: AbortSignal): Promise<void>
}

interface EditEntry {
  options: { config?: Record<string, unknown> }
}

type EditChange = (current: Record<string, unknown>) => Record<string, unknown>

type EditMock = Mock<(received: EditEntry, change: EditChange) => Promise<void>>

interface SetupFixture {
  ctx: Context
  setup: SetupService
  entry: EditEntry | undefined
  edit: EditMock
}

async function makeSetup(initial: Record<string, unknown> | undefined, options: Record<string, unknown> = {}): Promise<SetupFixture> {
  const ctx = new Context()
  contexts.push(ctx)
  const entry = initial === undefined ? undefined : {
    options: { id: 'browser-use-browse', name: '@ocean/ocean-browser-control', config: initial },
  }
  const edit: EditMock = vi.fn(async (received: EditEntry, change: EditChange): Promise<void> => {
    if (received !== entry || entry === undefined) throw new Error('unexpected entry')
    entry.options.config = change(entry.options.config ?? {})
  })
  ctx.provide('configEditor', { entries: () => entry === undefined ? [] : [entry], edit })
  await ctx.plugin(BrowserSetup, options)
  const setup = ctx.get('browserSetup') as SetupService
  return { ctx, setup, entry, edit }
}

function savePayload(current: SetupStatus, overrides: Record<string, unknown> = {}) {
  return {
    revision: current.revision, enabled: current.enabled,
    endpoint: current.configuration.endpoint, tokenFile: current.configuration.tokenFile,
    browser: current.configuration.browser, allowedOrigins: [...current.configuration.allowedOrigins],
    ...overrides,
  }
}

async function failureOf(run: Promise<unknown> | (() => unknown)): Promise<{ code?: string; message?: string }> {
  try { await (typeof run === 'function' ? run() : run) } catch (error: unknown) { return error as { code?: string; message?: string } }
  throw new Error('expected the operation to reject')
}

describe('relay root resolution', () => {
  it('uses an isolated home only for the real home directory', () => {
    expect(defaultRoots({ OPENCODE_BROWSER_HOME: '/isolated' }, homedir())).toEqual({ dataRoot: '/isolated', stateRoot: '/isolated' })
    expect(defaultRoots({ OPENCODE_BROWSER_HOME: '/isolated' }, '/other-home')).toEqual({
      dataRoot: join('/other-home', '.local/share', 'browse'),
      stateRoot: join('/other-home', '.local/state', 'browse'),
    })
    expect(defaultRoots({ OPENCODE_BROWSER_HOME: '' }, homedir())).toEqual({
      dataRoot: join(homedir(), '.local/share', 'browse'),
      stateRoot: join(homedir(), '.local/state', 'browse'),
    })
  })

  it('honors absolute XDG roots and ignores relative or empty values', () => {
    expect(defaultRoots({ XDG_DATA_HOME: '/data', XDG_STATE_HOME: '/state' }, '/home/test')).toEqual({
      dataRoot: '/data/browse', stateRoot: '/state/browse',
    })
    expect(defaultRoots({ XDG_DATA_HOME: 'relative', XDG_STATE_HOME: '' }, '/home/test')).toEqual({
      dataRoot: '/home/test/.local/share/browse', stateRoot: '/home/test/.local/state/browse',
    })
  })
})

describe('setup status and observation', () => {
  it('reports an unwritable profile with default connection fields when no entry exists', async () => {
    const dataRoot = await mkdtemp(join(tmpdir(), 'ocean-browse-xdg-'))
    temporaryRoots.push(dataRoot)
    vi.stubEnv('XDG_DATA_HOME', dataRoot)
    vi.stubEnv('OPENCODE_BROWSER_HOME', '')
    const { setup } = await makeSetup(undefined)
    await setup.poll(new AbortController().signal)
    const status = setup.status()
    expect(status).toMatchObject({
      enabled: false, writable: false, blocked: false, connection: 'not-tested',
      configuration: {
        endpoint: 'http://127.0.0.1:19988', tokenFile: join(dataRoot, 'browse', 'relay-token'),
        browser: '', allowedOrigins: [],
      },
      relay: { state: 'disabled', paired: false, pairedOffline: false },
    })
    expect(status.revision).toMatch(/^[0-9a-f]{64}$/)
  })

  it('derives a stable revision from normalized profile fields', async () => {
    const { setup, edit } = await makeSetup(config({ browser: 'chrome-test' }))
    const first = setup.status()
    expect(first).toMatchObject({ writable: true, enabled: false, configuration: { browser: 'chrome-test' } })
    expect(setup.status().revision).toBe(first.revision)
    await setup.save(savePayload(first, { browser: 'other' }))
    expect(setup.status().revision).not.toBe(first.revision)
    expect(edit).toHaveBeenCalledTimes(1)
  })

  it('maps relay observations to connected, paired-offline and disabled states', async () => {
    const cases: [Record<string, unknown>, Record<string, unknown>][] = [
      [{ pairingState: 'paired', browsers: [{ id: 'chrome-test', connected: true }] }, { state: 'connected', paired: true, pairedOffline: false, instanceId: 'test-relay' }],
      [{ pairingState: 'paired-offline', browsers: [{ id: 'chrome-test', connected: false }] }, { state: 'connected', paired: false, pairedOffline: true }],
      [{ pairingState: 'paired', browsers: [{ id: 'other', connected: true }] }, { state: 'connected', paired: false, pairedOffline: false }],
    ]
    for (const [statusBody, expected] of cases) {
      const f = await fixture({ statusBody })
      const { setup } = await makeSetup(config({ enabled: true, endpoint: f.config.endpoint, tokenFile: f.tokenFile, browser: 'chrome-test', allowedOrigins: ['https://example.com'] }))
      expect(await setup.testConnection()).toMatchObject(expected)
    }

    const disabled = await makeSetup(config())
    expect(await disabled.setup.testConnection()).toMatchObject({ state: 'disabled', paired: false, pairedOffline: false })
  })

  it('classifies probe failures into distinct observable states', async () => {
    const cases: [string, Record<string, unknown>, Record<string, unknown>][] = [
      ['version-mismatch', { version: '0.0.17' }, {}],
      ['token-invalid', {}, { token: false }],
      ['config-invalid', {}, { endpoint: 'http://example.com' }],
      ['config-invalid', {}, { allowedOrigins: ['http://example.com'] }],
      ['offline', { statusStatus: 500 }, {}],
    ]
    for (const [expected, fixtureOptions, overrides] of cases) {
      const f = await fixture(fixtureOptions)
      if (overrides.token === false) await rm(f.tokenFile)
      const { setup } = await makeSetup(config({
        enabled: true, endpoint: overrides.endpoint ?? f.config.endpoint,
        tokenFile: f.tokenFile, browser: 'chrome-test',
        allowedOrigins: overrides.allowedOrigins ?? ['https://example.com'],
      }))
      expect(await setup.testConnection()).toMatchObject({ state: expected, paired: false, pairedOffline: false })
    }
  })

  it('skips observation after cancellation and retains the last state', async () => {
    const f = await fixture({ statusDelayMs: 150 })
    const { setup } = await makeSetup(config({ enabled: true, endpoint: f.config.endpoint, tokenFile: f.tokenFile, browser: 'chrome-test', allowedOrigins: ['https://example.com'] }))
    await setup.poll(new AbortController().signal)
    const before = setup.relayStatus
    const aborted = new AbortController()
    aborted.abort(new Error('stopped'))
    await setup.poll(aborted.signal)
    expect(setup.relayStatus).toBe(before)

    const controller = new AbortController()
    const polling = setup.poll(controller.signal)
    controller.abort(new Error('cancelled during probe'))
    await polling
    expect(setup.relayStatus).toBe(before)
  })
})

describe('setup save and lifecycle authority', () => {
  it('rejects saving without an editable entry, with invalid payloads and stale revisions', async () => {
    const missing = await makeSetup(undefined)
    expect((await failureOf(missing.setup.save({ revision: 'x', enabled: false, endpoint: 'http://127.0.0.1:1', tokenFile: '', browser: '', allowedOrigins: [] }))).code)
      .toBe('BROWSE_SETUP_NO_ENTRY')

    const f = await fixture()
    const { setup, edit } = await makeSetup(config({ enabled: true, endpoint: f.config.endpoint, tokenFile: f.tokenFile, browser: 'chrome-test', allowedOrigins: ['https://example.com'] }))
    await expect(setup.save({})).rejects.toThrow()
    expect((await failureOf(setup.save(savePayload(setup.status(), { revision: 'stale' })))).code)
      .toBe('BROWSE_SETUP_REVISION_STALE')
    expect(edit).not.toHaveBeenCalled()
  })

  it('validates enabled connections before persisting and leaves disabled invalid fields to the user', async () => {
    const { setup, edit } = await makeSetup(config())
    const current = setup.status()
    expect((await failureOf(setup.save(savePayload(current, { enabled: true, endpoint: 'http://example.com' })))).code)
      .toBe('BROWSE_CONFIG_INVALID')
    expect(edit).not.toHaveBeenCalled()

    const saved = await setup.save(savePayload(current, { enabled: false, endpoint: 'http://example.com' }))
    expect(saved).toMatchObject({ enabled: false, configuration: { endpoint: 'http://example.com' }, blocked: false })
    expect(edit).toHaveBeenCalledTimes(1)
  })

  it('blocks further authority when the editor write fails or a second revision check fails', async () => {
    const f = await fixture()
    const { setup, edit, entry } = await makeSetup(config({ enabled: true, endpoint: f.config.endpoint, tokenFile: f.tokenFile, browser: 'chrome-test', allowedOrigins: ['https://example.com'] }))
    edit.mockImplementationOnce(async (received: EditEntry, change: EditChange): Promise<void> => {
      if (entry !== undefined) entry.options.config = { ...(entry.options.config ?? {}), browser: 'changed elsewhere' }
      received.options.config = change(received.options.config ?? {})
    })
    expect((await failureOf(setup.save(savePayload(setup.status())))).code).toBe('BROWSE_SETUP_REVISION_STALE')
    expect(setup.status().blocked).toBe(true)
    expect((await failureOf(setup.save(savePayload(setup.status())))).code).toBe('BROWSE_AUTHORITY_BLOCKED')
  })

  it('records a fail-closed latch when the profile write itself throws', async () => {
    const { setup, edit } = await makeSetup(config())
    edit.mockRejectedValueOnce(new Error('disk full'))
    await expect(setup.save(savePayload(setup.status()))).rejects.toThrow('disk full')
    expect(setup.status().blocked).toBe(true)
  })
})

describe('setup discovery, wake, install and dispatch', () => {
  it('rejects malformed discovery payloads and delegates valid ones using configured roots', async () => {
    const f = await fixture({ pid: process.pid })
    const dataHome = await mkdtemp(join(tmpdir(), 'ocean-browse-discover-'))
    temporaryRoots.push(dataHome)
    vi.stubEnv('XDG_DATA_HOME', dataHome)
    vi.stubEnv('XDG_STATE_HOME', dataHome)
    vi.stubEnv('OPENCODE_BROWSER_HOME', '')
    await mkdir(join(dataHome, 'browse', 'relays', String(f.port)), { recursive: true })
    const { setup } = await makeSetup(config({ enabled: true, endpoint: f.config.endpoint, tokenFile: f.tokenFile, browser: 'chrome-test', allowedOrigins: ['https://example.com'] }))
    expect((await failureOf(setup.discover({ port: 0 }, new AbortController().signal))).code).toBe('BROWSE_DISCOVERY_PAYLOAD_INVALID')
    expect((await failureOf(setup.discover({ extra: true }, new AbortController().signal))).code).toBe('BROWSE_DISCOVERY_PAYLOAD_INVALID')
    const outcome = await setup.discover({}, new AbortController().signal)
    expect(outcome).toMatchObject({ state: 'single', proof: 'proven', selected: { port: f.port } })
  })

  it('does not wake when disabled or connected, rejects unpaired browsers, and wakes sleeping ones', async () => {
    const disabled = await makeSetup(config())
    await expect(disabled.setup.ensureAwake(new AbortController().signal)).resolves.toBeUndefined()

    const connected = await fixture()
    const ready = await makeSetup(config({ enabled: true, endpoint: connected.config.endpoint, tokenFile: connected.tokenFile, browser: 'chrome-test', allowedOrigins: ['https://example.com'] }))
    await expect(ready.setup.ensureAwake(new AbortController().signal)).resolves.toBeUndefined()

    const unpaired = await fixture({ pairingState: 'unpaired', browsers: [] })
    const unpairedSetup = await makeSetup(config({ enabled: true, endpoint: unpaired.config.endpoint, tokenFile: unpaired.tokenFile, browser: 'chrome-test', allowedOrigins: ['https://example.com'] }))
    expect((await failureOf(unpairedSetup.setup.ensureAwake(new AbortController().signal))).code).toBe('BROWSE_BROWSER_UNPAIRED')

    const paired = await fixture({ pairingState: 'paired', browsers: [{ id: 'chrome-test', connected: false }] })
    const pairedSetup = await makeSetup(config({ enabled: true, endpoint: paired.config.endpoint, tokenFile: paired.tokenFile, browser: 'chrome-test', allowedOrigins: ['https://example.com'] }))
    await expect(pairedSetup.setup.ensureAwake(new AbortController().signal)).resolves.toBeUndefined()
  })

  it('opens the extension wake page and waits for the paired browser to connect', async () => {
    const f = await fixture({ pairingState: 'paired-offline', browsers: [{ id: 'chrome-test', connected: false }] })
    const execOpener = vi.fn(async (_command: string, _args: string[], _options: unknown) => {
      f.setStatus({ pairingState: 'paired', browsers: [{ id: 'chrome-test', connected: true }] })
    })
    const { setup } = await makeSetup(config({ enabled: true, endpoint: f.config.endpoint, tokenFile: f.tokenFile, browser: 'chrome-test', allowedOrigins: ['https://example.com'] }), { execOpener, wakeTimeoutMs: 2_000 })
    await setup.ensureAwake(new AbortController().signal)
    expect(execOpener).toHaveBeenCalledTimes(1)
    expect(execOpener.mock.calls[0]?.[0]).toBe(process.platform === 'darwin' ? 'open' : 'xdg-open')
    expect(f.calls.filter(call => call.path === '/extension/status').length).toBeGreaterThanOrEqual(2)
  })

  it('reports a browser that stays asleep after the wake deadline', async () => {
    const f = await fixture({ pairingState: 'paired-offline', browsers: [{ id: 'chrome-test', connected: false }] })
    const execOpener = vi.fn(async () => {})
    const { setup } = await makeSetup(config({ enabled: true, endpoint: f.config.endpoint, tokenFile: f.tokenFile, browser: 'chrome-test', allowedOrigins: ['https://example.com'] }), { execOpener, wakeTimeoutMs: 1 })
    expect((await failureOf(setup.ensureAwake(new AbortController().signal))).code).toBe('BROWSE_BROWSER_ASLEEP')
    expect(execOpener).toHaveBeenCalledTimes(1)
  })

  it('shares one wake attempt across callers and detaches only a cancelled waiter', async () => {
    const { setup } = await makeSetup(config({ enabled: true, endpoint: 'http://127.0.0.1:19988', tokenFile: '/token', browser: 'chrome-test', allowedOrigins: ['https://example.com'] }))
    const gate = Promise.withResolvers<undefined>()
    const wake = vi.spyOn(setup, 'wake').mockImplementation(async () => { await gate.promise })
    const first = new AbortController()
    const waiter = setup.ensureAwake(first.signal)
    const second = setup.ensureAwake(new AbortController().signal)
    first.abort(new Error('first left'))
    await expect(waiter).rejects.toThrow('first left')
    gate.resolve(undefined)
    await expect(second).resolves.toBeUndefined()
    expect(wake).toHaveBeenCalledTimes(1)
  })

  it('opens the published store listing and maps opener failures and cancellation', async () => {
    const opened = vi.fn(async () => {})
    const success = await makeSetup(config(), { execOpener: opened })
    expect(await success.setup.install(new AbortController().signal)).toMatchObject({ open: 'opened' })
    expect(opened).toHaveBeenCalledTimes(1)

    const failing = vi.fn(async () => { throw new Error('no opener') })
    const failed = await makeSetup(config(), { execOpener: failing })
    expect(await failed.setup.install(new AbortController().signal)).toEqual({ open: 'failed', code: 'BROWSE_INSTALL_OPEN_FAILED' })

    const controller = new AbortController()
    const reason = new Error('person cancelled install')
    controller.abort(reason)
    expect(await failureOf(success.setup.install(controller.signal))).toBe(reason)
  })

  it('dispatches only declared endpoints and honors cancellation before work', async () => {
    const { setup } = await makeSetup(config())
    expect((await failureOf(setup.dispatch('unknown', {}, new AbortController().signal))).code).toBe('BROWSE_SETUP_ENDPOINT_UNKNOWN')
    const aborted = new AbortController()
    const reason = new Error('stopped before dispatch')
    aborted.abort(reason)
    expect(await failureOf(setup.dispatch('status', undefined, aborted.signal))).toBe(reason)
    expect(await setup.dispatch('status', undefined, new AbortController().signal)).toMatchObject({ writable: true })
  })
})

describe('setup plugin composition', () => {
  it('publishes the setup service and its RPC routes from the registration row', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    const routes: string[] = []
    ctx.provide('configEditor', { entries: () => [], edit: vi.fn(async () => {}) })
    ctx.provide('connection', { fetch: { register: (spec: { path: string }) => { routes.push(spec.path); return () => { const index = routes.indexOf(spec.path); if (index >= 0) routes.splice(index, 1) } } } })
    registrationModule.apply(ctx)
    expect(ctx.get('browserSetup')).toBeDefined()
    expect(routes).toHaveLength(5)
    await ctx.fiber.dispose()
    expect(routes).toEqual([])
  })
})
