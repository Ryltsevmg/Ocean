import { describe, expect, it, vi } from 'vitest'
import { createSetupController } from './sources.ts'

function status(overrides: Record<string, unknown> = {}) {
  return {
    revision: 'one', enabled: false, writable: true, blocked: false,
    configuration: {
      endpoint: 'http://127.0.0.1:19988', tokenFile: '/token', browser: 'chrome-test',
      allowedOrigins: ['https://example.com'],
    },
    connection: 'not-tested',
    relay: { state: 'disabled', paired: false, pairedOffline: false, observedAt: 1 },
    ...overrides,
  }
}

function deferred<T>() {
  const promise = Promise.withResolvers<T>()
  return promise
}

function flush(): Promise<void> {
  return Promise.resolve().then(() => new Promise<void>((resolve) => { setTimeout(resolve, 0) }))
}

describe('setup controller reads and edits', () => {
  it('starts empty and loads status into a draft with current origins', async () => {
    const initial = status({ configuration: {
      endpoint: 'http://127.0.0.1:19988', tokenFile: '/token', browser: 'chrome-test',
      allowedOrigins: ['https://example.com', 'https://other.example.com'],
    } })
    const rpc = { call: vi.fn(async () => initial) }
    const controller = createSetupController(rpc)
    expect(controller.state.getSnapshot()).toMatchObject({
      status: null, busy: false, confirming: false, error: null, saved: false,
      testing: false, connecting: false, connectState: null, installState: null,
      draft: { endpoint: 'http://127.0.0.1:19988', tokenFile: '', browser: '', origins: '', enabled: false },
    })
    controller.refresh()
    expect(controller.state.getSnapshot().busy).toBe(true)
    await flush()
    expect(controller.state.getSnapshot()).toMatchObject({
      status: initial, busy: false, error: null,
      draft: {
        endpoint: 'http://127.0.0.1:19988', tokenFile: '/token', browser: 'chrome-test',
        origins: 'https://example.com\nhttps://other.example.com', enabled: false,
      },
    })
    expect(rpc.call).toHaveBeenCalledWith('status')
  })

  it('reports read failure without keeping stale status and ignores reads while busy', async () => {
    const rpc = { call: vi.fn(async () => { throw new Error('offline') }) }
    const controller = createSetupController(rpc)
    controller.refresh()
    controller.refresh()
    await flush()
    expect(rpc.call).toHaveBeenCalledTimes(1)
    expect(controller.state.getSnapshot()).toMatchObject({ status: null, busy: false, error: 'read' })
  })

  it('ignores edits from read-only, blocked, busy or disposed views and enforces field types', async () => {
    let writable = true
    const rpc = { call: vi.fn(async () => status({ writable, blocked: false })) }
    const controller = createSetupController(rpc)
    controller.refresh()
    await flush()
    controller.edit('browser', 'other')
    controller.edit('origins', 'https://other.example.com')
    controller.edit('enabled', true)
    expect(controller.state.getSnapshot().draft).toMatchObject({
      browser: 'other', origins: 'https://other.example.com', enabled: true,
    })
    controller.edit('enabled', 'not-a-boolean')
    expect(controller.state.getSnapshot().draft).toMatchObject({ browser: 'other', enabled: true })

    writable = false
    controller.refresh()
    await flush()
    expect(controller.state.getSnapshot().draft.browser).toBe('chrome-test')
    controller.edit('browser', 'ignored')
    expect(controller.state.getSnapshot().draft.browser).toBe('chrome-test')
    controller.dispose()
    controller.edit('browser', 'after-dispose')
    expect(controller.state.getSnapshot().draft.browser).toBe('chrome-test')
  })

  it('ignores a late read after disposal', async () => {
    const pending = deferred<unknown>()
    const controller = createSetupController({ call: vi.fn(async () => pending.promise) })
    controller.refresh()
    controller.dispose()
    pending.resolve(status({ revision: 'late' }))
    await flush()
    expect(controller.state.getSnapshot()).toMatchObject({ status: null, busy: true })
  })
})

describe('setup controller review and save', () => {
  it('requires explicit review, supports cancel, and persists trimmed fields with confirmation', async () => {
    let current = status()
    const save = vi.fn(async (_input: unknown) => {
      current = status({ revision: 'two', enabled: true, configuration: {
        endpoint: 'http://127.0.0.1:19988', tokenFile: '/token', browser: 'chrome-test', allowedOrigins: ['https://example.com'],
      } })
      return current
    })
    const rpc = {
      call: vi.fn(async (endpoint: string, payload?: unknown) => {
        if (endpoint === 'status') return current
        if (endpoint === 'save') return save(payload ?? {})
        throw new Error(`unexpected ${endpoint}`)
      }),
    }
    const controller = createSetupController(rpc)
    controller.refresh()
    await flush()
    controller.edit('endpoint', '  http://127.0.0.1:19988  ')
    controller.edit('origins', ' https://example.com \n\n ')
    controller.confirmSave()
    expect(save).not.toHaveBeenCalled()
    controller.requestSave()
    expect(controller.state.getSnapshot().confirming).toBe(true)
    controller.cancelSave()
    expect(controller.state.getSnapshot().confirming).toBe(false)
    controller.confirmSave()
    expect(save).not.toHaveBeenCalled()
    controller.requestSave()
    controller.edit('browser', 'chrome-test')
    expect(controller.state.getSnapshot().confirming).toBe(false)
    controller.requestSave()
    controller.confirmSave()
    controller.confirmSave()
    await flush()
    await flush()
    expect(save).toHaveBeenCalledTimes(1)
    expect(save).toHaveBeenCalledWith({
      revision: 'one', endpoint: 'http://127.0.0.1:19988', tokenFile: '/token',
      browser: 'chrome-test', enabled: false, allowedOrigins: ['https://example.com'],
    })
    expect(controller.state.getSnapshot()).toMatchObject({ saved: true, busy: false, confirming: false, error: null })
    expect(controller.state.getSnapshot().status?.revision).toBe('two')
  })

  it('invalidates the revision after an uncertain save and requires a fresh read', async () => {
    let fail = true
    const rpc = {
      call: vi.fn(async (endpoint: string) => {
        if (endpoint === 'status') return status()
        if (endpoint === 'save') {
          if (fail) throw new Error('write uncertain')
          return status({ revision: 'two' })
        }
        throw new Error(`unexpected ${endpoint}`)
      }),
    }
    const controller = createSetupController(rpc)
    controller.refresh()
    await flush()
    controller.requestSave()
    controller.confirmSave()
    await flush()
    await flush()
    expect(controller.state.getSnapshot()).toMatchObject({
      busy: false, confirming: false, saved: false, error: 'save',
      status: { revision: null },
    })
    const failedSaves = rpc.call.mock.calls.filter(([endpoint]: [string]) => endpoint === 'save').length
    expect(failedSaves).toBe(1)
    controller.requestSave()
    controller.confirmSave()
    expect(rpc.call.mock.calls.filter(([endpoint]: [string]) => endpoint === 'save').length).toBe(failedSaves)
    fail = false
    controller.refresh()
    await flush()
    expect(controller.state.getSnapshot().status?.revision).toBe('one')
    controller.requestSave()
    controller.confirmSave()
    await flush()
    await flush()
    expect(rpc.call).toHaveBeenCalledWith('save', expect.objectContaining({ revision: 'one' }))
    expect(controller.state.getSnapshot().saved).toBe(true)
  })
})

describe('setup controller relay and discovery probes', () => {
  it('replaces relay state after a successful test and keeps it on failure', async () => {
    const initial = status()
    let testResult: unknown = { state: 'connected', paired: true, pairedOffline: false, observedAt: 2 }
    const rpc = {
      call: vi.fn(async (endpoint: string) => {
        if (endpoint === 'status') return initial
        if (endpoint === 'testConnection') {
          if (testResult instanceof Error) throw testResult
          return testResult
        }
        throw new Error(`unexpected ${endpoint}`)
      }),
    }
    const controller = createSetupController(rpc)
    controller.refresh()
    await flush()
    controller.testConnection()
    expect(controller.state.getSnapshot().testing).toBe(true)
    await flush()
    expect(controller.state.getSnapshot()).toMatchObject({ testing: false, status: { relay: testResult } })

    testResult = new Error('probe failed')
    controller.testConnection()
    await flush()
    expect(controller.state.getSnapshot()).toMatchObject({ testing: false, status: { relay: { state: 'connected', paired: true } } })
  })

  it('replaces relay state only when the status has already loaded', async () => {
    const statusPending = deferred<unknown>()
    const testPending = deferred<unknown>()
    const rpc = {
      call: vi.fn(async (endpoint: string) => endpoint === 'status' ? statusPending.promise : testPending.promise),
    }
    const controller = createSetupController(rpc)
    controller.refresh()
    controller.testConnection()
    testPending.resolve({ state: 'connected', paired: true, pairedOffline: false, observedAt: 2 })
    await flush()
    expect(controller.state.getSnapshot().status).toBeNull()
    statusPending.resolve(status())
    await flush()
    expect(controller.state.getSnapshot().status?.relay.state).toBe('disabled')
  })

  it('saves a proven paired browser discovered with the configured or adopted id', async () => {
    const initial = status()
    let savedInput: unknown
    const rpc = {
      call: vi.fn(async (endpoint: string, payload?: unknown) => {
        if (endpoint === 'status') return initial
        if (endpoint === 'discover') return {
          state: 'single', proof: 'proven', pairingState: 'paired',
          selected: { port: 20_001, instanceId: 'relay' },
          browsers: [{ id: 'chrome-test', connected: false }, { id: 'fresh', connected: true }],
        }
        if (endpoint === 'save') {
          savedInput = payload
          return status({ revision: 'two', enabled: true, configuration: {
            endpoint: 'http://127.0.0.1:20001', tokenFile: '/token', browser: 'fresh', allowedOrigins: ['https://example.com'],
          } })
        }
        throw new Error(`unexpected ${endpoint}`)
      }),
    }
    const controller = createSetupController(rpc)
    controller.refresh()
    await flush()
    controller.connect()
    expect(controller.state.getSnapshot().connecting).toBe(true)
    await flush()
    await flush()
    expect(controller.state.getSnapshot()).toMatchObject({
      connecting: false, confirming: false, saved: true,
      connectState: { key: 'connectPaired', endpoint: 'http://127.0.0.1:20001' },
      draft: { endpoint: 'http://127.0.0.1:20001', browser: 'fresh', enabled: true },
    })
    expect(savedInput).toMatchObject({ endpoint: 'http://127.0.0.1:20001', browser: 'fresh', enabled: true })
  })

  it('saves a paired-but-offline browser and omits the port when none was selected', async () => {
    const initial = status()
    const rpc = {
      call: vi.fn(async (endpoint: string, _payload?: unknown) => {
        if (endpoint === 'status') return initial
        if (endpoint === 'discover') return {
          state: 'single', proof: 'proven', pairingState: 'paired-offline',
          selected: { port: 20_002, instanceId: 'relay' },
          browsers: [{ id: 'chrome-test', connected: false }],
        }
        if (endpoint === 'save') return status({ revision: 'two', enabled: true, configuration: {
          endpoint: 'http://127.0.0.1:20002', tokenFile: '/token', browser: 'chrome-test', allowedOrigins: ['https://example.com'],
        } })
        throw new Error(`unexpected ${endpoint}`)
      }),
    }
    const controller = createSetupController(rpc)
    controller.refresh()
    await flush()
    controller.connect()
    await flush()
    await flush()
    expect(controller.state.getSnapshot().connectState?.key).toBe('connectPairedOffline')
    expect(rpc.call).toHaveBeenCalledWith('save', expect.objectContaining({ browser: 'chrome-test', enabled: true }))
  })

  it('forwards an explicit port selection and records ambiguous or failed discovery without saving', async () => {
    const initial = status()
    let outcome: unknown = { state: 'ambiguous', candidates: [{ port: 1, instanceId: 'a' }, { port: 2, instanceId: 'b' }] }
    const rpc = {
      call: vi.fn(async (endpoint: string, _payload?: unknown) => {
        if (endpoint === 'status') return initial
        if (endpoint === 'discover') {
          if (outcome instanceof Error) throw outcome
          return outcome
        }
        throw new Error(`unexpected ${endpoint}`)
      }),
    }
    const controller = createSetupController(rpc)
    controller.refresh()
    await flush()
    controller.connect(2)
    await flush()
    expect(rpc.call).toHaveBeenCalledWith('discover', { port: 2 })
    expect(controller.state.getSnapshot()).toMatchObject({
      connecting: false, confirming: false,
      connectState: { key: 'connectAmbiguous', candidates: [{ port: 1, instanceId: 'a' }, { port: 2, instanceId: 'b' }] },
    })
    expect(rpc.call).not.toHaveBeenCalledWith('save', expect.anything())

    outcome = new Error('discover failed')
    controller.connect()
    await flush()
    expect(controller.state.getSnapshot()).toMatchObject({ connecting: false, connectState: { key: 'connectFailed' } })
  })

  it('reports install outcomes and ignores duplicate requests while pending', async () => {
    const pending = deferred<unknown>()
    let outcome: Promise<unknown> = pending.promise
    const rpc = {
      call: vi.fn(async (endpoint: string) => {
        if (endpoint === 'install') return outcome
        throw new Error(`unexpected ${endpoint}`)
      }),
    }
    const controller = createSetupController(rpc)
    controller.install()
    controller.install()
    expect(controller.state.getSnapshot().installState).toEqual({ pending: true })
    expect(rpc.call).toHaveBeenCalledTimes(1)
    pending.resolve({ open: 'opened', url: 'https://example.com' })
    await flush()
    expect(controller.state.getSnapshot().installState).toEqual({ key: 'installOpened' })

    outcome = Promise.resolve({ open: 'failed', code: 'BROWSE_INSTALL_OPEN_FAILED' })
    controller.install()
    await flush()
    expect(controller.state.getSnapshot().installState).toEqual({ key: 'installOpenFailed', code: 'BROWSE_INSTALL_OPEN_FAILED' })

    outcome = Promise.reject(new Error('rpc failed'))
    controller.install()
    await flush()
    expect(controller.state.getSnapshot().installState).toEqual({ key: 'installFailed' })
  })

  it('rejects install actions after disposal', async () => {
    const rpc = { call: vi.fn(async () => ({ open: 'opened' })) }
    const controller = createSetupController(rpc)
    controller.dispose()
    controller.install()
    controller.connect()
    controller.testConnection()
    controller.refresh()
    await flush()
    expect(rpc.call).not.toHaveBeenCalled()
  })
})
