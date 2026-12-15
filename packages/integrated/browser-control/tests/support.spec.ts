import { describe, expect, it, vi } from 'vitest'
import type { RouteSpec } from './sources.ts'
import {
  CHANNEL, ENDPOINTS, NS, applyDiscoveredDraft, canReview, canSave, connectStateOf,
  createSetupRpcClient, dictionaries, installStateOf, pairedBrowserId, registerSetupTransport,
  saveFailurePatch, unwrap,
} from './sources.ts'

function routes() {
  const specs: RouteSpec[] = []
  const disposed: string[] = []
  const connection = {
    fetch: {
      register(spec: RouteSpec) {
        specs.push(spec)
        return () => { disposed.push(spec.path) }
      },
    },
  }
  return { specs, disposed, connection }
}

function rpcRequest(method: string, body: unknown, headers: Record<string, string> = { 'content-type': 'application/json' }, signal?: AbortSignal): Request {
  return new Request(`http://localhost/api/${method}`, {
    method: 'POST', headers,
    body: typeof body === 'string' ? body : JSON.stringify(body),
    ...(signal === undefined ? {} : { signal }),
  })
}

function envelope(method: string, payload: unknown = {}) {
  return { type: 'client-request', rpcId: 'rpc-1', method, payload }
}

describe('setup RPC transport', () => {
  it('registers one buffered POST route per endpoint and disposes them in reverse', async () => {
    const { specs, disposed, connection } = routes()
    const setup = { dispatch: vi.fn(async (endpoint: string) => ({ endpoint })) }
    const dispose = registerSetupTransport(connection, setup)
    expect(specs.map(spec => spec.path)).toEqual(ENDPOINTS.map((endpoint: string) => `/api/browser-control/${endpoint}`))
    expect(specs.every(spec => spec.requestBody === 'buffered' && spec.methods.join() === 'POST')).toBe(true)
    await dispose()
    expect(disposed).toEqual(specs.map(spec => spec.path).reverse())
  })

  it('dispatches valid envelopes and returns the server response shape', async () => {
    const { specs, connection } = routes()
    const setup = { dispatch: vi.fn(async (_endpoint: string, payload: unknown) => ({ echoed: payload })) }
    registerSetupTransport(connection, setup)
    const statusRoute = specs.find(spec => spec.path === '/api/browser-control/status')
    if (statusRoute === undefined) throw new Error('missing route')
    const response = await statusRoute.fetch(rpcRequest('browser-control/status', envelope('browser-control/status', { port: 19_988 })))
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      type: 'server-response', rpcId: 'rpc-1', result: { ok: true, value: { echoed: { port: 19_988 } } },
    })
    expect(setup.dispatch).toHaveBeenCalledWith('status', { port: 19_988 }, expect.any(AbortSignal))
  })

  it('accepts content types with parameters and rejects other media types', async () => {
    const { specs, connection } = routes()
    const setup = { dispatch: vi.fn(async () => 'ok') }
    registerSetupTransport(connection, setup)
    const route = specs[0]
    if (route === undefined) throw new Error('missing route')
    const accepted = await route.fetch(rpcRequest('browser-control/status', envelope('browser-control/status'), { 'content-type': 'Application/JSON; charset=utf-8' }))
    expect(accepted.status).toBe(200)
    for (const headers of [{}, { 'content-type': 'text/plain' }]) {
      const response = await route.fetch(rpcRequest('browser-control/status', envelope('browser-control/status'), headers))
      expect(response.status).toBe(415)
    }
    expect(setup.dispatch).toHaveBeenCalledTimes(1)
  })

  it('rejects malformed JSON and invalid RPC envelopes before dispatch', async () => {
    const { specs, connection } = routes()
    const setup = { dispatch: vi.fn(async () => 'ok') }
    registerSetupTransport(connection, setup)
    const route = specs[0]
    if (route === undefined) throw new Error('missing route')
    expect((await route.fetch(rpcRequest('browser-control/status', '{malformed'))).status).toBe(400)
    for (const body of [
      [], 'hello', { type: 'other', rpcId: 'rpc-1', method: 'browser-control/status' },
      { type: 'client-request', rpcId: 1, method: 'browser-control/status' },
      { type: 'client-request', rpcId: 'rpc-1', method: 'browser-control/other' },
    ]) {
      expect((await route.fetch(rpcRequest('browser-control/status', body))).status).toBe(400)
    }
    expect(setup.dispatch).not.toHaveBeenCalled()
  })

  it('maps dispatch errors and aborted requests to structured failures', async () => {
    const { specs, connection } = routes()
    const setup = {
      dispatch: vi.fn(async (_endpoint: string, payload: unknown) => {
        if (payload === 'abort') throw new Error('caller stopped')
        if (payload === 'string') throw 'plain failure'
        throw new Error('boom')
      }),
    }
    registerSetupTransport(connection, setup)
    const route = specs[0]
    if (route === undefined) throw new Error('missing route')
    const response = await route.fetch(rpcRequest('browser-control/status', envelope('browser-control/status', 'abort')))
    expect(await response.json()).toMatchObject({
      type: 'server-response', rpcId: 'rpc-1',
      result: { ok: false, error: { code: 'internal', message: 'Browser setup request failed', details: { issues: ['caller stopped'] } } },
    })
    const plain = await route.fetch(rpcRequest('browser-control/status', envelope('browser-control/status', 'string')))
    expect(await plain.json()).toMatchObject({ result: { error: { details: { issues: ['plain failure'] } } } })

    const controller = new AbortController()
    controller.abort(new Error('already aborted'))
    const aborted = await route.fetch(rpcRequest('browser-control/status', envelope('browser-control/status', 'ok'), { 'content-type': 'application/json' }, controller.signal))
    expect(aborted.status).toBe(200)
    expect(await aborted.json()).toMatchObject({ result: { ok: false, error: { details: { issues: ['already aborted'] } } } })
  })

  it('rolls back registered routes when a later registration throws', () => {
    const disposed: string[] = []
    let calls = 0
    const connection = {
      fetch: {
        register(spec: RouteSpec) {
          calls++
          if (calls === 3) throw new Error('registration failed')
          return () => { disposed.push(spec.path) }
        },
      },
    }
    const setup = { dispatch: vi.fn(async () => 'ok') }
    expect(() => registerSetupTransport(connection, setup)).toThrow('registration failed')
    expect(disposed).toEqual(['/api/browser-control/save', '/api/browser-control/status'])
  })
})

describe('setup RPC client contract', () => {
  it('routes known endpoints through the connection carrier and unwraps values', async () => {
    const call = vi.fn(async () => ({ ok: true, value: { revision: 'one' } }))
    const client = createSetupRpcClient({ call })
    expect(Object.isFrozen(client)).toBe(true)
    expect(await client.call('status', undefined, undefined)).toEqual({ revision: 'one' })
    expect(call).toHaveBeenCalledWith(CHANNEL, 'browser-control/status', undefined, undefined)
    await client.call('discover', { port: 19_988 }, undefined)
    expect(call).toHaveBeenLastCalledWith('/api', 'browser-control/discover', { port: 19_988 }, undefined)
    expect(ENDPOINTS).toEqual(['status', 'save', 'testConnection', 'discover', 'install'])
  })

  it('rejects unknown endpoints without invoking the transport', async () => {
    const call = vi.fn(async () => ({ ok: true, value: null }))
    const client = createSetupRpcClient({ call })
    await expect(client.call('execute', {})).rejects.toMatchObject({ code: 'BROWSE_SETUP_ENDPOINT_UNKNOWN' })
    expect(call).not.toHaveBeenCalled()
  })

  it('unwraps success envelopes and rejects malformed or failed ones with typed errors', () => {
    expect(unwrap({ ok: true, value: 0 })).toBe(0)
    expect(unwrap({ ok: true, value: null })).toBeNull()
    expect(() => unwrap({ ok: false, error: { message: 'server said no' } })).toThrow('server said no')
    expect(() => unwrap({ ok: false })).toThrow('Browser setup RPC failed')
    expect(() => unwrap({ ok: false, error: { message: '' } })).toThrow('Browser setup RPC failed')
    for (const value of [null, undefined, [], 'envelope', {}, { ok: 'yes', value: 1 }, { ok: true }, { ok: true, value: undefined }]) {
      try { unwrap(value); throw new Error('expected rejection') } catch (error: unknown) {
        expect((error as { code?: string }).code).toBe('BROWSE_RPC_ENVELOPE_INVALID')
      }
    }
  })
})

describe('connect and install presentation state', () => {
  it('maps discovery outcomes to panel keys', () => {
    expect(connectStateOf('rpc-failed', '')).toEqual({ key: 'connectFailed' })
    for (const value of [null, 42, 'other', []]) expect(connectStateOf(value, 'chrome')).toEqual({ key: 'connectUnknown' })
    expect(connectStateOf({ state: 'not-found' }, 'chrome')).toEqual({ key: 'connectNotFound' })
    expect(connectStateOf({ state: 'ambiguous', candidates: [{ port: 1, instanceId: 'a' }] }, 'chrome'))
      .toEqual({ key: 'connectAmbiguous', candidates: [{ port: 1, instanceId: 'a' }] })
    expect(connectStateOf({ state: 'selection-unknown' }, 'chrome')).toEqual({ key: 'connectStale' })
    expect(connectStateOf({ state: 'unknown' }, 'chrome')).toEqual({ key: 'connectUnknown' })
  })

  it('judges pairing from connected browsers and proof state', () => {
    const selected = { port: 19_988, instanceId: 'relay' }
    expect(connectStateOf({ state: 'single', proof: 'proven', selected, browsers: [{ id: 'chrome', connected: true }] }, 'chrome'))
      .toEqual({ key: 'connectPaired', port: 19_988, instanceId: 'relay', endpoint: 'http://127.0.0.1:19988' })
    expect(connectStateOf({ state: 'single', proof: 'proven', selected, pairingState: 'paired-offline', browsers: [{ id: 'chrome', connected: false }] }, 'chrome'))
      .toEqual({ key: 'connectPairedOffline', port: 19_988, instanceId: 'relay', endpoint: 'http://127.0.0.1:19988' })
    expect(connectStateOf({ state: 'single', proof: 'proven', selected: {}, browsers: [] }, 'chrome'))
      .toEqual({ key: 'connectFound', port: undefined, instanceId: undefined, endpoint: undefined })
    expect(connectStateOf({ state: 'single', proof: 'token-invalid' }, 'chrome')).toEqual({ key: 'connectTokenInvalid' })
    expect(connectStateOf({ state: 'single', proof: 'token-file-unset' }, 'chrome')).toEqual({ key: 'connectTokenUnset' })
    expect(connectStateOf({ state: 'single', proof: 'unreachable' }, 'chrome')).toEqual({ key: 'connectUnreachable' })
    expect(connectStateOf({ state: 'single', proof: 'other' }, 'chrome')).toEqual({ key: 'connectUnreachable' })
  })

  it('merges only discovered endpoints into the editable draft', () => {
    const draft = { endpoint: 'http://127.0.0.1:1', tokenFile: '/token', browser: 'chrome', origins: 'https://example.com', enabled: false }
    const merged = applyDiscoveredDraft(draft, { key: 'connectPaired', endpoint: 'http://127.0.0.1:19988' })
    expect(merged).toEqual({ ...draft, endpoint: 'http://127.0.0.1:19988' })
    expect(merged).not.toBe(draft)
    for (const state of [{ key: 'connectFound' }, { key: 'connectPaired', endpoint: 42 }, null, undefined]) {
      expect(applyDiscoveredDraft(draft, state)).toBe(draft)
    }
  })

  it('chooses the browser id to persist from connected browsers only', () => {
    expect(pairedBrowserId({ browsers: [{ id: 'chrome', connected: true }] }, 'chrome')).toBe('chrome')
    expect(pairedBrowserId({ browsers: [{ id: 'chrome', connected: false }, { id: 'fresh', connected: true }] }, 'chrome')).toBe('fresh')
    expect(pairedBrowserId({ browsers: [{ id: '', connected: true }, { id: 'second', connected: true }] }, 'chrome')).toBe('second')
    expect(pairedBrowserId({ browsers: [{ id: 'offline', connected: false }] }, 'chrome')).toBe('chrome')
    expect(pairedBrowserId({ browsers: 'bad' }, 'chrome')).toBe('chrome')
    expect(pairedBrowserId(null, 'chrome')).toBe('chrome')
    expect(pairedBrowserId({ browsers: [null, { id: 'valid', connected: true }] }, 'chrome')).toBe('valid')
  })

  it('maps install outcomes to panel keys', () => {
    expect(installStateOf('rpc-failed')).toEqual({ key: 'installFailed' })
    for (const value of [null, 42, 'other']) expect(installStateOf(value)).toEqual({ key: 'installUnknown' })
    expect(installStateOf({ open: 'opened' })).toEqual({ key: 'installOpened' })
    expect(installStateOf({ open: 'failed', code: 'BROWSE_INSTALL_OPEN_FAILED' }))
      .toEqual({ key: 'installOpenFailed', code: 'BROWSE_INSTALL_OPEN_FAILED' })
    expect(installStateOf({ open: 'failed' })).toEqual({ key: 'installOpenFailed', code: undefined })
    expect(installStateOf({ open: 'other' })).toEqual({ key: 'installUnknown' })
  })
})

describe('controller review state', () => {
  const status = { revision: 'one', writable: true, blocked: false, enabled: false }

  it('invalidates the last writable revision after an uncertain save', () => {
    const patched = saveFailurePatch(status)
    expect(patched).toEqual({ status: { ...status, revision: null }, busy: false, confirming: false, error: 'save', saved: false })
    expect(patched.status).not.toBe(status)
    expect(status.revision).toBe('one')
    expect(saveFailurePatch(null)).toEqual({ status: null, busy: false, confirming: false, error: 'save', saved: false })
  })

  it('offers review and save only for a writable live revision with confirmation', () => {
    expect(canReview({ status, busy: false })).toBe(true)
    expect(canReview({ status, busy: true })).toBe(false)
    expect(canReview({ status: null, busy: false })).toBe(false)
    expect(canReview({ status: { ...status, writable: false }, busy: false })).toBe(false)
    expect(canReview({ status: { ...status, blocked: true }, busy: false })).toBe(false)
    expect(canReview({ status: { ...status, revision: null }, busy: false })).toBe(false)
    expect(canSave({ status, busy: false, confirming: true })).toBe(true)
    expect(canSave({ status, busy: false, confirming: false })).toBe(false)
    expect(canSave({ status: null, busy: false, confirming: true })).toBe(false)
  })
})

describe('setup copy dictionaries', () => {
  it('ships every locale with the complete English key set', () => {
    expect(NS).toBe('browserControl.setup')
    expect(Object.keys(dictionaries).sort()).toEqual(['de', 'en', 'es', 'fr', 'ja', 'pt', 'ru', 'zh'])
    const englishKeys = Object.keys(dictionaries.en).sort()
    for (const [locale, copy] of Object.entries(dictionaries)) {
      expect(Object.keys(copy).sort(), locale).toEqual(englishKeys)
      expect(Object.values(copy).every(value => typeof value === 'string' && value.length > 0), locale).toBe(true)
    }
  })
})
