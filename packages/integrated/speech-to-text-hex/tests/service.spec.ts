/** Managed HEX helper startup, authenticated HTTP calls, progress framing, and teardown. */
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, expect, it, vi } from 'vitest'
import { Config } from '../src/config.ts'
import { HexService, type HexModel, type HexProgress } from '../src/service.ts'

const READY = { type: 'ready', url: 'http://127.0.0.1:9123', token: 'token', apiVersion: '2', pid: 55 }
const readyLine = (value: unknown = READY): string => `${JSON.stringify(value)}\n`
const signal = (): AbortSignal => new AbortController().signal
const encoder = new TextEncoder()

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

interface HandleOptions {
  stdout?: PassThrough | null
  stdin?: PassThrough | null
  stderr?: string
  includeStderr?: boolean
  waitForExit?: (call: number, waitedSignal?: AbortSignal) => Promise<boolean>
}

function fakeHandle(options: HandleOptions = {}) {
  const stdout = options.stdout === null ? undefined : options.stdout ?? new PassThrough()
  const stdin = options.stdin === null ? undefined : options.stdin ?? new PassThrough()
  let waits = 0
  const terminate = vi.fn()
  const waitForExit = vi.fn((waitedSignal?: AbortSignal) => {
    waits++
    return options.waitForExit ? options.waitForExit(waits, waitedSignal) : Promise.resolve(true)
  })
  const stderrText = options.stderr ?? ''
  const stderr = options.includeStderr === false ? undefined : {
    readFrom: () => ({ text: stderrText, nextOffset: stderrText.length, lossy: false }),
  }
  const handle = {
    stdin, stdout, stderr: undefined, control: undefined,
    collected: { stderr },
    done: Promise.resolve({ exitCode: 0, signal: null }),
    terminate, waitForExit,
  }
  return { handle, stdout, stdin, terminate, waitForExit }
}

function makeService(overrides: Partial<Config> = {}, handleOptions: HandleOptions = {}) {
  const ctx = new Context()
  const spawned = fakeHandle(handleOptions)
  const spawn = vi.fn((_spec: unknown) => spawned.handle)
  ctx.provide('subprocess', { spawn } as never)
  const config = Config({ executable: 'hex', model: 'sense_voice_small', ...overrides })
  const service = new HexService(ctx, config)
  return { ctx, config, service, spawn, ...spawned }
}

async function startReady(fixture: ReturnType<typeof makeService>) {
  const starting = fixture.service.start(signal())
  fixture.stdout!.write(readyLine())
  await starting
}

function streamResponse(chunks: readonly string[]): Response {
  return new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk))
      controller.close()
    },
  }))
}

it('reads one readiness line from stdout, waits for partial data, and caches the handshake', async () => {
  const fixture = makeService()
  const starting = fixture.service.start(signal())
  fixture.stdout!.write('{"type":"ready",')
  fixture.stdout!.write(readyLine().slice('{"type":"ready",'.length))
  const handshake = await starting
  expect(handshake).toEqual({ url: READY.url, token: READY.token, pid: READY.pid })
  expect(fixture.spawn).toHaveBeenCalledOnce()
  const spec = fixture.spawn.mock.calls[0]![0] as {
    argv: readonly string[]
    cwd: string
    graceMs: number
    stdio: unknown
    env: Record<string, string>
  }
  expect(spec).toMatchObject({
    argv: ['hex', 'service', '--embedded'], cwd: homedir(), graceMs: 1000,
    stdio: { stdin: 'pipe', stdout: 'pipe', stderr: { maxBytes: 65_536 } }, env: {},
  })
  expect(await fixture.service.start(signal())).toBe(handshake)
  expect(fixture.spawn).toHaveBeenCalledOnce()
})

it('shares one launch across concurrent starts and spawns again after a failed launch', async () => {
  const fixture = makeService()
  const first = fixture.service.start(signal())
  const second = fixture.service.start(signal())
  fixture.stdout!.write(readyLine())
  const [a, b] = await Promise.all([first, second])
  expect(a).toEqual({ url: READY.url, token: READY.token, pid: READY.pid })
  expect(b).toBe(a)
  expect(fixture.spawn).toHaveBeenCalledOnce()

  const retry = makeService({}, { stdout: null })
  await expect(retry.service.start(signal())).rejects.toThrow('HEX service failed to start')
  await expect(retry.service.start(signal())).rejects.toThrow('HEX service failed to start')
  expect(retry.spawn).toHaveBeenCalledTimes(2)
})

it('rejects unsupported executable paths and spawn failures with actionable errors', async () => {
  const missing = makeService({ executable: join(tmpdir(), 'hex-missing-executable-for-tests') })
  await expect(missing.service.start(signal())).rejects.toThrow('HEX executable is missing or not executable')
  expect(missing.spawn).not.toHaveBeenCalled()

  const existing = makeService({ executable: process.execPath })
  const starting = existing.service.start(signal())
  await new Promise((resolve) => { setImmediate(resolve) })
  existing.stdout!.write(readyLine())
  await expect(starting).resolves.toMatchObject({ token: READY.token })

  const ctx = new Context()
  const spawn = vi.fn(() => { throw new Error('spawn ENOENT') })
  ctx.provide('subprocess', { spawn } as never)
  const failing = new HexService(ctx, Config({ executable: 'hex', model: 'sense_voice_small' }))
  await expect(failing.start(signal())).rejects.toThrow('HEX executable could not be started: hex')

  const proxied = makeService({ proxyUrl: 'http://proxy.example:8080' })
  const proxyStart = proxied.service.start(signal())
  proxied.stdout!.write(readyLine())
  await proxyStart
  const proxiedSpec = proxied.spawn.mock.calls[0]![0] as { env: Record<string, string> }
  expect(proxiedSpec.env).toEqual({
    HTTPS_PROXY: 'http://proxy.example:8080', HTTP_PROXY: 'http://proxy.example:8080', ALL_PROXY: 'http://proxy.example:8080',
  })
})

it.each([
  [null, 'HEX service returned an invalid readiness handshake'],
  ['text', 'HEX service returned an invalid readiness handshake'],
  [[], 'HEX service returned an invalid readiness handshake'],
  [{}, 'HEX service returned an invalid readiness handshake'],
  [{ type: 'other', url: 'http://127.0.0.1:1', token: 't', apiVersion: '2', pid: 1 }, 'HEX service returned an invalid readiness handshake'],
  [{ type: 'ready', token: 't', apiVersion: '2', pid: 1 }, 'HEX service returned an invalid readiness handshake'],
  [{ type: 'ready', url: 'http://127.0.0.1:1', token: 5, apiVersion: '2', pid: 1 }, 'HEX service returned an invalid readiness handshake'],
  [{ type: 'ready', url: 'http://127.0.0.1:1', token: '', apiVersion: '2', pid: 1 }, 'HEX service returned an invalid readiness handshake'],
  [{ type: 'ready', url: 'http://127.0.0.1:1', token: 't', apiVersion: 2, pid: 1 }, 'HEX service returned an invalid readiness handshake'],
  [{ type: 'ready', url: 'http://127.0.0.1:1', token: 't', apiVersion: '2', pid: '1' }, 'HEX service returned an invalid readiness handshake'],
  [{ type: 'ready', url: 'http://127.0.0.1:1', token: 't', apiVersion: '1', pid: 1 }, 'requires API 2'],
  [{ type: 'ready', url: 'not a url', token: 't', apiVersion: '2', pid: 1 }, 'invalid loopback URL'],
  [{ type: 'ready', url: 'https://127.0.0.1:1', token: 't', apiVersion: '2', pid: 1 }, 'non-loopback URL'],
  [{ type: 'ready', url: 'http://localhost:1234', token: 't', apiVersion: '2', pid: 1 }, 'non-loopback URL'],
  [{ type: 'ready', url: 'http://127.0.0.1', token: 't', apiVersion: '2', pid: 1 }, 'non-loopback URL'],
])('rejects an invalid readiness handshake %j', async (value, message) => {
  const fixture = makeService()
  const starting = fixture.service.start(signal())
  fixture.stdout!.write(readyLine(value))
  await expect(starting).rejects.toThrow(message)
  expect(fixture.terminate).toHaveBeenCalledOnce()
})

it('reports malformed JSON and non-Error stream failures while cleaning up the failed helper', async () => {
  const malformed = makeService()
  const malformedStart = malformed.service.start(signal())
  malformed.stdout!.write('not json\n')
  await expect(malformedStart).rejects.toThrow('HEX service failed to start:')

  const nonError = makeService()
  const nonErrorStart = nonError.service.start(signal())
  const parse = vi.spyOn(JSON, 'parse').mockImplementationOnce(() => { throw 'parse failed' })
  try {
    nonError.stdout!.write('{"type":"ready"}\n')
    await expect(nonErrorStart).rejects.toThrow('HEX service failed to start: parse failed')
  } finally {
    parse.mockRestore()
  }

  const unavailable = makeService({}, { stdout: null })
  await expect(unavailable.service.start(signal())).rejects.toThrow('HEX service failed to start: HEX service stdout is unavailable')
  expect(unavailable.terminate).toHaveBeenCalledOnce()

  const broken = makeService({}, { stderr: '  bad flag  ' })
  const brokenStart = broken.service.start(signal())
  broken.stdout!.emit('error', 'stream failure')
  await expect(brokenStart).rejects.toMatchObject({
    message: 'HEX service failed to start: stream failure: bad flag',
  })

  const ended = makeService({}, { includeStderr: false, waitForExit: () => Promise.reject(new Error('range observation failed')) })
  const endedStart = ended.service.start(signal())
  ended.stdout!.end()
  await expect(endedStart).rejects.toMatchObject({ message: 'HEX service failed to start: HEX service exited before readiness' })
  expect(ended.waitForExit).toHaveBeenCalledOnce()

  const blank = makeService()
  const blankStart = blank.service.start(signal())
  blank.stdout!.write('\n')
  blank.stdout!.end()
  await expect(blankStart).rejects.toMatchObject({ message: 'HEX service failed to start: HEX service exited before readiness' })
})

it('bounds readiness bytes before a newline arrives', async () => {
  const fixture = makeService({ maxLogBytes: 20 })
  const starting = fixture.service.start(signal())
  fixture.stdout!.write('{"type":"ready","url":"http://127.0.0.1:1"}')
  await expect(starting).rejects.toThrow('HEX service readiness exceeded its byte limit')
})

it('rejects a pre-aborted start and distinguishes Error from non-Error abort reasons', async () => {
  const preAborted = makeService()
  const reason = new Error('already aborted')
  await expect(preAborted.service.start(AbortSignal.abort(reason))).rejects.toBe(reason)
  expect(preAborted.spawn).not.toHaveBeenCalled()

  const earlyError = makeService({ executable: process.execPath })
  const controller = new AbortController()
  const earlyStart = earlyError.service.start(controller.signal)
  controller.abort(new Error('cancelled before ready'))
  await expect(earlyStart).rejects.toMatchObject({ message: 'HEX service failed to start: cancelled before ready' })
  expect(earlyError.terminate).toHaveBeenCalledOnce()

  const earlyString = makeService({ executable: process.execPath })
  const stringController = new AbortController()
  const earlyStringStart = earlyString.service.start(stringController.signal)
  stringController.abort('stop now')
  await expect(earlyStringStart).rejects.toMatchObject({ message: 'HEX service failed to start: HEX service start cancelled' })

  const inFlightError = makeService()
  const inFlight = new AbortController()
  const inFlightStart = inFlightError.service.start(inFlight.signal)
  inFlight.abort(new Error('stop waiting'))
  await expect(inFlightStart).rejects.toMatchObject({ message: 'HEX service failed to start: stop waiting' })

  const inFlightString = makeService()
  const stringAbort = new AbortController()
  const inFlightStringStart = inFlightString.service.start(stringAbort.signal)
  stringAbort.abort('cancel')
  await expect(inFlightStringStart).rejects.toMatchObject({ message: 'HEX service failed to start: HEX service start cancelled' })
})

it('stops a helper gracefully, forces termination after grace, and tolerates unobservable exits', async () => {
  const graceful = makeService()
  await startReady(graceful)
  await graceful.service.stop()
  expect(graceful.stdin!.writableEnded).toBe(true)
  expect(graceful.waitForExit).toHaveBeenCalledOnce()
  expect(graceful.terminate).not.toHaveBeenCalled()
  await graceful.service.stop()
  expect(graceful.waitForExit).toHaveBeenCalledOnce()

  const forced = makeService({}, { stdin: null, waitForExit: call => Promise.resolve(call > 1) })
  await startReady(forced)
  await forced.service.stop()
  expect(forced.terminate).toHaveBeenCalledOnce()
  expect(forced.waitForExit).toHaveBeenCalledTimes(2)

  const unobservable = makeService({}, { waitForExit: () => Promise.reject(new Error('cannot observe')) })
  await startReady(unobservable)
  await unobservable.service.stop()
  expect(unobservable.terminate).toHaveBeenCalledOnce()
})

it('streams progress frames with CRLF, split chunks, and an unseparated final result', async () => {
  const fixture = makeService()
  await startReady(fixture)
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode('\n\n'))
      controller.enqueue(encoder.encode('data: {"type":"downloading","downloadedBytes":1,'))
      controller.enqueue(encoder.encode('"totalBytes":2}\r\n\r\ndata: {"type":"verif'))
      controller.enqueue(encoder.encode('ying"}\n\ndata: {"type":"loading"}\n\n'))
      controller.enqueue(encoder.encode('data: {"type":"ok"}'))
      controller.close()
    },
  })
  const fetchMock = vi.fn<(input: URL | string, init?: RequestInit) => Promise<Response>>(async () => new Response(stream))
  vi.stubGlobal('fetch', fetchMock)
  const reports: HexProgress[] = []
  await fixture.service.prepare('sense_voice_small', 'auto', signal(), (progress) => { reports.push(progress) })
  expect(reports).toEqual([
    { type: 'downloading', downloadedBytes: 1, totalBytes: 2 },
    { type: 'verifying' },
    { type: 'loading' },
  ])
  const [url, init] = fetchMock.mock.calls[0]!
  expect(String(url)).toBe('http://127.0.0.1:9123/models/sense_voice_small/prepare?language=auto')
  expect(init).toMatchObject({ method: 'POST' })
  expect(init?.signal).toBeInstanceOf(AbortSignal)
  expect(new Headers(init?.headers).get('authorization')).toBe('Bearer token')
})

it('reports progress values and aborts the stream when the caller cancels preparation', async () => {
  const fixture = makeService()
  await startReady(fixture)
  const controller = new AbortController()
  const reason = new Error('client cancelled')
  const stream = new ReadableStream<Uint8Array>({
    start(streamController) {
      streamController.enqueue(encoder.encode('data: {"type":"loading"}\n\n'))
    },
  })
  vi.stubGlobal('fetch', async () => new Response(stream))
  const preparing = fixture.service.prepare('model', 'auto', controller.signal, (progress) => {
    if (progress.type === 'loading') controller.abort(reason)
  })
  await expect(preparing).rejects.toBe(reason)
})

it('ignores cancellation errors while releasing a completed progress stream', async () => {
  const fixture = makeService()
  await startReady(fixture)
  const stream = new ReadableStream<Uint8Array>({
    start(controller) { controller.enqueue(encoder.encode('data: ok\n\n')) },
    cancel() { throw new Error('cancel failed') },
  })
  vi.stubGlobal('fetch', async () => new Response(stream))
  await expect(fixture.service.prepare('model', 'auto', signal(), () => {})).resolves.toBeUndefined()
})

it.each([
  ['no progress stream', () => new Response(null, { status: 200 }), 'returned no progress stream'],
  ['malformed JSON', () => streamResponse(['data: not-json\n\n']), 'malformed model progress'],
  ['non-record JSON', () => streamResponse(['data: null\n\n']), 'malformed model progress'],
  ['array JSON', () => streamResponse(['data: []\n\n']), 'malformed model progress'],
  ['primitive JSON', () => streamResponse(['data: "text"\n\n']), 'malformed model progress'],
  ['missing downloaded bytes', () => streamResponse(['data: {"type":"downloading","totalBytes":2}\n\n']), 'incomplete download progress'],
  ['missing total bytes', () => streamResponse(['data: {"type":"downloading","downloadedBytes":1}\n\n']), 'incomplete download progress'],
  ['structured error', () => streamResponse(['data: {"type":"error","error":{"code":"E1","message":"failed"}}\n\n']), 'failed (E1)'],
  ['unstructured error fields', () => streamResponse(['data: {"type":"error","error":{"code":1,"message":2}}\n\n']), 'HEX model preparation failed (unknown)'],
  ['non-record error', () => streamResponse(['data: {"type":"error","error":"nope"}\n\n']), 'HEX model preparation failed (unknown)'],
  ['unknown progress type', () => streamResponse(['data: {"type":"weird"}\n\n']), 'unknown model progress: weird'],
  ['empty result', () => streamResponse(['data: {"type":"verifying"}\n\n']), 'ended without a result'],
  ['unseparated result', () => streamResponse(['data: {"type":"loading"}']), 'ended without a result'],
])('rejects invalid progress input: %s', async (_label, response, message) => {
  const fixture = makeService({}, { stderr: '  model disk full  ' })
  await startReady(fixture)
  vi.stubGlobal('fetch', vi.fn(async () => response()))
  await expect(fixture.service.prepare('sense_voice_small', 'auto', signal(), () => {})).rejects.toThrow(message)
})

it('omits the stderr suffix when the helper has no stderr or empty stderr', async () => {
  for (const options of [{ includeStderr: false }, { stderr: '' }]) {
    const fixture = makeService({}, options)
    await startReady(fixture)
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 200 })))
    await expect(fixture.service.prepare('sense_voice_small', 'auto', signal(), () => {})).rejects.toMatchObject({
      message: 'HEX model preparation returned no progress stream',
    })
  }
})

it('wraps non-Error progress callbacks and enforces progress byte limits', async () => {
  const callback = makeService({}, { stderr: 'tail' })
  await startReady(callback)
  vi.stubGlobal('fetch', vi.fn(async () => streamResponse(['data: {"type":"verifying"}\n\n'])))
  await expect(callback.service.prepare('model', 'auto', signal(), () => { throw 'report failed' }))
    .rejects.toThrow('report failed: tail')

  const limited = makeService({ maxProgressBytes: 10 })
  await startReady(limited)
  vi.stubGlobal('fetch', vi.fn(async () => streamResponse(['data: {"type":"loading"}\n\n'])))
  await expect(limited.service.prepare('model', 'auto', signal(), () => {})).rejects.toThrow('progress exceeded its byte limit')
})

it('reads model catalogs, filters invalid entries, and validates response json', async () => {
  const fixture = makeService()
  await startReady(fixture)
  const fetchMock = vi.fn<(input: URL | string, init?: RequestInit) => Promise<Response>>(async () => new Response(JSON.stringify([
    { id: 'a', name: 'A', installed: true, verified: true, downloadBytes: 10 },
    { id: 'b', name: 'B', installed: false, verified: 'yes', downloadBytes: 'x' },
    null, 'skip', [],
  ])))
  vi.stubGlobal('fetch', fetchMock)
  const models: readonly HexModel[] = await fixture.service.models(signal())
  expect(models).toEqual([
    { id: 'a', name: 'A', installed: true, verified: true, downloadBytes: 10 },
    { id: 'b', name: 'B', installed: false, verified: false, downloadBytes: undefined },
  ])
  const [url, init] = fetchMock.mock.calls[0]!
  expect(String(url)).toBe('http://127.0.0.1:9123/models')
  expect(new Headers(init?.headers).get('authorization')).toBe('Bearer token')
  expect(init?.signal).toBeInstanceOf(AbortSignal)

  fetchMock.mockResolvedValueOnce(new Response('{}'))
  await expect(fixture.service.models(signal())).rejects.toThrow('malformed model catalog')
})

it('rejects malformed JSON, oversized responses, and HTTP failures with sanitized detail', async () => {
  const fixture = makeService({ maxResponseBytes: 10 })
  await startReady(fixture)
  const fetchMock = vi.fn()
  vi.stubGlobal('fetch', fetchMock)
  fetchMock.mockResolvedValueOnce(new Response('not json'))
  await expect(fixture.service.models(signal())).rejects.toThrow('malformed JSON')
  fetchMock.mockResolvedValueOnce(new Response(JSON.stringify([{ id: 'a', name: 'very long name' }])))
  await expect(fixture.service.models(signal())).rejects.toThrow('exceeded the byte limit')
  fetchMock.mockResolvedValueOnce(new Response('detail', { status: 503 }))
  await expect(fixture.service.models(signal())).rejects.toMatchObject({
    message: 'HEX service rejected /models: HTTP 503 (detail)',
  })
  fetchMock.mockResolvedValueOnce(new Response('', { status: 500 }))
  await expect(fixture.service.models(signal())).rejects.toMatchObject({
    message: 'HEX service rejected /models: HTTP 500',
  })
  const unreadable = new Response(null, { status: 502 })
  vi.spyOn(unreadable, 'text').mockRejectedValue(new Error('body read failed'))
  fetchMock.mockResolvedValueOnce(unreadable)
  await expect(fixture.service.models(signal())).rejects.toMatchObject({
    message: 'HEX service rejected /models: HTTP 502',
  })

  const idle = makeService()
  await expect(idle.service.models(signal())).rejects.toThrow('HEX service is not running')
  await expect(idle.service.prepare('model', 'auto', signal(), () => {})).rejects.toThrow('HEX service is not running')
  await expect(idle.service.transcribe(new Uint8Array([1]), 'model', 'auto', signal())).rejects.toThrow('HEX service is not running')
})

it('posts audio bytes and validates transcript JSON and finite durations', async () => {
  const fixture = makeService()
  await startReady(fixture)
  const fetchMock = vi.fn<(input: URL | string, init?: RequestInit) => Promise<Response>>()
  vi.stubGlobal('fetch', fetchMock)
  fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ transcript: 'hello', durationMs: 1200 })))
  const audio = new Uint8Array([1, 2, 3])
  await expect(fixture.service.transcribe(audio, 'sense_voice_small', 'zh', signal()))
    .resolves.toEqual({ transcript: 'hello', durationMs: 1200 })
  const [url, init] = fetchMock.mock.calls[0]!
  expect(String(url)).toBe('http://127.0.0.1:9123/transcriptions?model=sense_voice_small&language=zh')
  expect(init).toMatchObject({ method: 'POST' })
  expect(new Headers(init?.headers).get('content-type')).toBe('audio/wav')
  expect(new Headers(init?.headers).get('authorization')).toBe('Bearer token')
  expect(init?.body).toEqual(new Uint8Array([1, 2, 3]))
  expect(init?.signal).toBeInstanceOf(AbortSignal)

  const invalidBodies = [
    'null',
    '[]',
    JSON.stringify({ transcript: 1, durationMs: 1 }),
    JSON.stringify({ transcript: 'x' }),
    '{"transcript":"x","durationMs":1e400}',
  ]
  for (const body of invalidBodies) {
    fetchMock.mockResolvedValueOnce(new Response(body))
    await expect(fixture.service.transcribe(audio, 'model', 'auto', signal())).rejects.toThrow('malformed transcript')
  }
})
