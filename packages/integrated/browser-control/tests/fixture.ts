/** Local relay fixture for browser-control protocol and discovery tests. */
import { createServer } from 'node:http'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export interface FixtureOptions {
  version?: string
  instanceId?: string
  pid?: number
  oversized?: boolean
  wrongSession?: boolean
  failNew?: boolean
  failDelete?: boolean
  warnings?: boolean
  actionError?: boolean
  alreadyAbsent?: boolean
  delayMs?: number
  statusDelayMs?: number
  pairingState?: string
  browsers?: { id: string; connected: boolean }[]
  versionBody?: unknown
  versionRaw?: string
  versionStatus?: number
  versionDelayMs?: number
  statusBody?: unknown
  statusRaw?: string
  statusStatus?: number
  statusBodies?: unknown[]
  executeStatus?: number
  newSession?: unknown
}

export interface FixtureCall {
  path: string
  method: string
  authorization: string | undefined
  body: Record<string, unknown>
}

export interface ConnectionConfig {
  endpoint: string
  tokenFile: string
  browser: string
  allowedOrigins: string[]
  timeoutMs: number
  handoffTimeoutMs: number
  maxResponseBytes: number
}

export interface Fixture {
  port: number
  calls: FixtureCall[]
  config: ConnectionConfig
  tokenFile: string
  directory: string
  close: () => Promise<void>
  stop: () => Promise<void>
  setStatus: (body: unknown) => void
}

const cleanups: (() => Promise<void>)[] = []

/** Release every fixture created by one test file. */
export async function cleanupFixtures(): Promise<void> {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => { setTimeout(resolve, ms) })
}

/** Start one authenticated local relay on an ephemeral loopback port. */
export async function fixture(options: FixtureOptions = {}): Promise<Fixture> {
  const calls: FixtureCall[] = []
  let dynamicStatus: unknown
  const directory = await mkdtemp(join(tmpdir(), 'ocean-browse-control-'))
  cleanups.push(() => rm(directory, { recursive: true, force: true }))
  const tokenFile = join(directory, 'relay-token')
  await writeFile(tokenFile, 'a'.repeat(43), { mode: 0o600 })
  const server = createServer((req, res) => {
    void (async () => {
      let raw = ''
      for await (const chunk of req) raw += String(chunk)
      const body = raw ? JSON.parse(raw) as Record<string, unknown> : {}
      calls.push({ path: req.url ?? '', method: req.method ?? '', authorization: req.headers.authorization, body })
      const send = (status: number, payload: unknown) => {
        res.statusCode = status
        res.setHeader('content-type', 'application/json')
        res.end(JSON.stringify(payload))
      }
      if (req.method === 'GET' && req.url === '/version') {
        if (options.versionDelayMs !== undefined) await sleep(options.versionDelayMs)
        if (options.versionStatus !== undefined && options.versionStatus !== 200) { res.statusCode = options.versionStatus; res.end('{}'); return }
        if (options.versionRaw !== undefined) { res.setHeader('content-type', 'application/json'); res.end(options.versionRaw); return }
        send(200, options.versionBody ?? {
          version: options.version ?? '0.0.16', instanceId: options.instanceId ?? 'test-relay',
          ...(options.pid === undefined ? {} : { pid: options.pid }),
        })
        return
      }
      if (req.method === 'GET' && req.url === '/extension/status') {
        if (options.statusDelayMs !== undefined) await sleep(options.statusDelayMs)
        if (options.statusStatus !== undefined && options.statusStatus !== 200) { res.statusCode = options.statusStatus; res.end('{}'); return }
        if (options.statusRaw !== undefined) { res.setHeader('content-type', 'application/json'); res.end(options.statusRaw); return }
        if (dynamicStatus !== undefined) { send(200, dynamicStatus); return }
        if (options.statusBodies !== undefined) {
          const index = calls.filter(call => call.path === '/extension/status').length - 1
          send(200, options.statusBodies[Math.min(index, options.statusBodies.length - 1)])
          return
        }
        send(200, options.statusBody ?? {
          pairingState: options.pairingState ?? 'paired',
          browsers: options.browsers ?? [{ id: 'chrome-test', connected: true }],
        })
        return
      }
      if (req.method === 'POST' && req.url === '/cli/session/new') {
        if (options.failNew) { send(500, {}); return }
        const response = typeof options.newSession === 'function'
          ? (options.newSession as (requestBody: Record<string, unknown>) => unknown)(body)
          : options.newSession
        send(200, response ?? { session: { id: body.id, browser: 'chrome-test', allowedOrigins: ['https://example.com'] } })
        return
      }
      if (req.method === 'POST' && req.url === '/cli/session/delete') {
        if (options.failDelete) { send(500, {}); return }
        send(200, { deleted: !options.alreadyAbsent, id: body.id })
        return
      }
      if (req.method === 'POST' && req.url === '/cli/execute') {
        if (options.executeStatus !== undefined && options.executeStatus !== 200) { res.statusCode = options.executeStatus; res.end('{}'); return }
        if (options.delayMs !== undefined) await sleep(options.delayMs)
        const text = options.oversized === true ? 'x'.repeat(20_000) : 'page snapshot'
        send(200, {
          text, isError: options.actionError === true,
          ...(options.warnings === true ? { warnings: ['Navigation blocked'], aftermath: { challenge: { kind: 'captcha' } } } : {}),
          session: { id: options.wrongSession === true ? 'foreign' : String(body.sessionId) },
        })
        return
      }
      send(404, {})
    })().catch((error: unknown) => { res.destroy(error instanceof Error ? error : new Error(String(error))) })
  })
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('fixture relay has no port')
  let stopped = false
  const stop = async (): Promise<void> => {
    if (stopped) return
    stopped = true
    server.closeAllConnections()
    await new Promise<void>((resolve, reject) => { server.close((error) => { if (error) reject(error); else resolve() }) })
  }
  cleanups.push(stop)
  return {
    port: address.port,
    calls,
    tokenFile,
    directory,
    config: {
      endpoint: `http://127.0.0.1:${address.port}`, tokenFile, browser: 'chrome-test',
      allowedOrigins: ['https://example.com'], timeoutMs: 1_000, handoffTimeoutMs: 5_000,
      maxResponseBytes: 10_000,
    },
    close: cleanupFixtures,
    stop,
    setStatus(body: unknown) { dynamicStatus = body },
  }
}
