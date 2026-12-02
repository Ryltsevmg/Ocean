/** Persisted Session recovery across two real ocean server processes on the same port. */
import { spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { expect, it, onTestFailed, onTestFinished } from 'vitest'
import { REPO_ROOT, newEnglishPage, saveFailureShot, writeComposerDraft } from './support.ts'

class RestartableServer {
  private child: ChildProcess | undefined
  private closed: Promise<void> | undefined
  private output = ''
  readonly startupBlocked = Promise.withResolvers<undefined>()

  constructor(private readonly world: string, private readonly modelUrl: string) {}

  async start(port: number, holdStartup = false): Promise<string> {
    if (this.child !== undefined) throw new Error('Server is already running')
    this.output = ''
    const ready = Promise.withResolvers<string>()
    const child = spawn(process.execPath, [
      join(REPO_ROOT, 'apps/cli/lib/bin.js'), '--profile', 'web',
      '--patch', fileURLToPath(new URL('./pin-browse-picker.overlay.yml', import.meta.url)),
      '--patch', fileURLToPath(new URL('./fixtures/restart-startup.overlay.yml', import.meta.url)),
      '--no-open', '--port', String(port),
    ], {
      cwd: this.world,
      env: {
        ...process.env, NODE_OPTIONS: '',
        OCEAN_HOME: join(this.world, 'home'), OCEAN_AGENTS_HOME: join(this.world, 'agents'),
        OCEAN_TELEMETRY_DISABLED: '1', DEEPSEEK_API_KEY: 'keyless-server-restart-fixture',
        DEEPSEEK_BASE_URL: this.modelUrl,
        OCEAN_WEB_RESTART_HOLD_STARTUP: holdStartup ? '1' : '0',
      },
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    })
    this.child = child
    const receive = (data: Buffer): void => {
      this.output += data.toString()
      const url = /ocean web: (http:\/\/[^\s]+)/u.exec(this.output)?.[1]
      if (url !== undefined) ready.resolve(url)
    }
    child.stdout?.on('data', receive)
    child.stderr?.on('data', receive)
    child.on('message', (message) => {
      if (message === 'startup-blocked') this.startupBlocked.resolve(undefined)
    })
    child.once('error', (error) => { ready.reject(error) })
    this.closed = new Promise((resolve) => {
      child.once('close', (code, signal) => {
        ready.reject(new Error('Server exited before readiness: ' + JSON.stringify({ code, signal }) + '\n' + this.logs()))
        resolve()
      })
    })
    const timer = setTimeout(() => { ready.reject(new Error('Server readiness timed out\n' + this.logs())) }, 30_000)
    try { return await ready.promise }
    finally { clearTimeout(timer) }
  }

  async stop(signal: 'SIGTERM' | 'SIGKILL' = 'SIGTERM'): Promise<void> {
    const child = this.child
    if (child === undefined) return
    if (signal === 'SIGTERM') this.resumeStartup()
    let forced = false
    const timer = setTimeout(() => { forced = true; child.kill('SIGKILL') }, 15_000)
    try {
      if (child.exitCode === null && child.signalCode === null) child.kill(signal)
      await this.closed
    } finally {
      clearTimeout(timer)
      this.child = undefined
    }
    if (forced) throw new Error('Server did not stop after ' + signal + '\n' + this.logs())
    if (signal === 'SIGKILL' && child.signalCode !== signal) throw new Error('Server did not exit from ' + signal)
  }

  resumeStartup(): void {
    if (this.child?.connected) this.child.send('resume-startup')
  }

  logs(): string { return this.output.replace(/([?&]token=)[A-Za-z0-9_-]+/gu, '$1<redacted>') }
}

type HostRpc = <T>(endpoint: string, args: object) => Promise<T>

/** Authenticate against one server process and return its Host RPC caller. */
async function hostRpc(url: string): Promise<HostRpc> {
  const authenticated = await fetch(url, { redirect: 'manual' })
  const cookie = authenticated.headers.get('set-cookie')?.split(';', 1)[0]
  if (cookie === undefined) throw new Error('Server did not issue an authentication cookie')
  return async <T>(endpoint: string, args: object): Promise<T> => {
    const response = await fetch(new URL('/api/' + endpoint, url), {
      method: 'POST', headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ type: 'client-request', rpcId: randomUUID(), method: endpoint, payload: { args } }),
    })
    const result = await response.json() as { result: { ok: boolean; value: T; error?: { message: string; code?: string } } }
    if (!result.result.ok) throw Object.assign(new Error(`${endpoint}: ${String(result.result.error?.message)}`), { code: result.result.error?.code })
    return result.result.value
  }
}

it.each([false, true])('keeps the same revision, Session and page across a server restart (delayed startup: %s)', async (holdStartup) => {
  const world = await mkdtemp(join(tmpdir(), 'ocean-server-restart-'))
  onTestFinished(() => rm(world, { recursive: true, force: true }))
  const model = createServer((request, response) => {
    request.resume()
    request.once('end', () => {
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      const events = [
        { type: 'message_start', message: { id: 'restart-fixture', model: 'mock-model', usage: { input_tokens: 3, output_tokens: 0 } } },
        { type: 'content_block_start', index: 0, content_block: { type: 'text', text: 'Persisted server restart fixture.' } },
        { type: 'content_block_stop', index: 0 },
        { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } },
        { type: 'message_stop' },
      ]
      response.end(events.map(event => 'data: ' + JSON.stringify(event) + '\n\n').join(''))
    })
  })
  onTestFinished(() => new Promise<void>((resolve, reject) => {
    model.close((error) => { if (error) reject(error); else resolve() })
    model.closeAllConnections()
  }))
  await new Promise<void>((resolve, reject) => {
    model.once('error', reject)
    model.listen(0, '127.0.0.1', resolve)
  })
  const modelAddress = model.address()
  if (modelAddress === null || typeof modelAddress === 'string') throw new Error('Model fixture did not listen')
  const server = new RestartableServer(world, `http://127.0.0.1:${String(modelAddress.port)}`)
  onTestFinished(() => server.stop())
  const workspacePath = join(world, 'workspace')
  await mkdir(workspacePath)

  const url = await server.start(0)
  const port = Number(new URL(url).port)
  const rpc = await hostRpc(url)
  await rpc('workspace/create', { request: { path: workspacePath } })
  const scenarioId = randomUUID()

  const browser = await chromium.launch({ headless: true })
  onTestFinished(() => browser.close())
  const page = await newEnglishPage(browser)
  const errors: string[] = []
  const streamErrors: unknown[] = []
  const graphs: { rev: string; entries: { id: string; rev: string }[] }[] = []
  let readyFrames = 0
  let sessionBaselines = 0
  let navigations = 0
  page.on('pageerror', (error) => { errors.push(String(error)) })
  page.on('websocket', (socket) => {
    const endpoints = new Map<string, string>()
    socket.on('framesent', ({ payload }) => {
      if (typeof payload !== 'string') return
      const frame = JSON.parse(payload) as { type?: string; streamId: string; endpoint: string }
      if (frame.type === 'open') endpoints.set(frame.streamId, frame.endpoint)
    })
    socket.on('framereceived', ({ payload }) => {
      if (typeof payload !== 'string') return
      const message = JSON.parse(payload) as { type?: string; streamId: string; value?: { type?: string }; error?: unknown }
      if (message.type === 'error') streamErrors.push(message.error)
      if (message.type === 'item' && message.value?.type === 'ready') readyFrames++
      if (message.type === 'item' && endpoints.get(message.streamId) === 'session/follow'
        && message.value?.type === 'snapshot') sessionBaselines++
    })
  })
  const network = await page.context().newCDPSession(page)
  await network.send('Network.enable')
  network.on('Network.eventSourceMessageReceived', (event) => {
    const message = JSON.parse(event.data) as { type?: string; graph: typeof graphs[number] }
    if (message.type === 'graph') graphs.push(message.graph)
  })
  onTestFailed(async () => {
    await saveFailureShot(page, 'web-server-restart-' + scenarioId)
    await writeFile(join(REPO_ROOT, '.artifacts', 'server-restart-' + scenarioId + '.json'), JSON.stringify({ errors, streamErrors, graphs, server: server.logs() }, null, 2))
  })
  await page.goto(url, { waitUntil: 'load' })
  await page.locator('[data-slot="root"]').waitFor({ state: 'attached', timeout: 20_000 })
  const notice = page.getByRole('button', { name: 'Continue', exact: true })
  await notice.click({ timeout: 15_000 })
  const composer = page.locator('[data-composer-input][contenteditable="true"]')
  await writeComposerDraft(page, composer, 'Create a completed turn for the server restart test.')
  await composer.press('Enter')
  const response = page.getByRole('paragraph').filter({ hasText: /^Persisted server restart fixture\.$/u })
  await response.last().waitFor({ timeout: 20_000 })
  const draft = 'Unsent draft across a server restart'
  await writeComposerDraft(page, composer, draft)
  await expect.poll(() => graphs.length).toBeGreaterThan(0)
  await expect.poll(() => sessionBaselines).toBeGreaterThan(0)
  const originalRoot = await page.locator('[data-slot="root"]').elementHandle()
  expect(originalRoot).not.toBeNull()
  const beforeReady = readyFrames
  const beforeBaseline = sessionBaselines
  const beforeGraphs = graphs.length
  page.on('framenavigated', () => { navigations++ })

  await server.stop()
  let restarted: string
  const restarting = server.start(port, holdStartup)
  try {
    if (holdStartup) {
      await Promise.race([
        server.startupBlocked.promise,
        restarting.then(() => { throw new Error('the restarted Host did not hold controller startup') }),
      ])
      const opened = await page.evaluate(() => new Promise<boolean>((resolve) => {
        const endpoint = new URL('api/remote.mux', location.href)
        endpoint.protocol = 'ws:'
        const socket = new WebSocket(endpoint)
        let accepted = false
        socket.addEventListener('open', () => { accepted = true; socket.close() })
        socket.addEventListener('close', () => { resolve(accepted) })
      }))
      expect(opened).toBe(false)
      expect(readyFrames).toBe(beforeReady)
    }
  } finally {
    server.resumeStartup()
    restarted = await restarting
  }
  expect(new URL(restarted).origin).toBe(new URL(url).origin)
  await expect.poll(() => readyFrames, { timeout: 30_000 }).toBeGreaterThan(beforeReady)
  await expect.poll(() => sessionBaselines, { timeout: 30_000 }).toBeGreaterThan(beforeBaseline)
  await expect.poll(() => graphs.length, { timeout: 30_000 }).toBeGreaterThan(beforeGraphs)
  await page.evaluate(() => new Promise<void>((resolve) => {
    requestAnimationFrame(() => { requestAnimationFrame(() => { resolve() }) })
  }))

  expect(errors).toEqual([])
  expect(streamErrors).toEqual([])
  for (const graph of graphs.slice(beforeGraphs)) expect(graph).toEqual(graphs[beforeGraphs - 1])
  expect(await originalRoot!.evaluate(element => element.isConnected)).toBe(true)
  expect(await composer.textContent()).toBe(draft)
  expect(await response.isVisible()).toBe(true)

  await composer.press('Enter')
  await expect.poll(() => response.count(), { timeout: 20_000 }).toBe(2)
  expect(errors).toEqual([])
  expect(streamErrors).toEqual([])
  expect(navigations).toBe(0)
})

it('keeps a live blank Session blank across a graceful server restart', async () => {
  const world = await mkdtemp(join(tmpdir(), 'ocean-server-restart-'))
  onTestFinished(() => rm(world, { recursive: true, force: true }))
  // The scenario runs no model turn, so the model endpoint is never contacted.
  const server = new RestartableServer(world, 'http://127.0.0.1:9')
  onTestFinished(() => server.stop())
  const workspacePath = join(world, 'workspace')
  await mkdir(workspacePath)
  onTestFailed(async () => {
    await writeFile(join(REPO_ROOT, '.artifacts', 'server-restart-blank-' + randomUUID() + '.json'), JSON.stringify({ server: server.logs() }, null, 2))
  })

  const before = await hostRpc(await server.start(0))
  const { workspace } = await before<{ workspace: { id: string } }>('workspace/create', { request: { path: workspacePath } })
  const { sessionId } = await before<{ sessionId: string }>('session/create', { request: { workspaceId: workspace.id } })
  const listed = async (rpc: HostRpc) => (await rpc<{
    items: { sessionId: string; blank: boolean; agentAvailable: boolean }[]
  }>('session/list', { _request: {} })).items.find(item => item.sessionId === sessionId)
  expect(await listed(before)).toMatchObject({ blank: true, agentAvailable: true })

  // SIGTERM unloads the Web layer, including the list projection, before its live Session detaches;
  // stopping right after creation also precedes the throttled checkpoint of the Session's setup events.
  await server.stop()
  const after = await hostRpc(await server.start(0))
  expect(await listed(after)).toMatchObject({ blank: true, agentAvailable: false })
})

it('reconciles concurrent Workspace creates, archives and pins after a Host is killed', async () => {
  const world = await mkdtemp(join(tmpdir(), 'ocean-workspace-writers-'))
  const first = new RestartableServer(world, 'http://127.0.0.1:9')
  const second = new RestartableServer(world, 'http://127.0.0.1:9')
  onTestFinished(async () => {
    try { await Promise.all([first.stop(), second.stop()]) }
    finally { await rm(world, { recursive: true, force: true }) }
  })
  const paths = [join(world, 'first-workspace'), join(world, 'second-workspace'), join(world, 'shared-workspace')] as const
  await Promise.all(paths.map(path => mkdir(path)))
  const firstRpc = await hostRpc(await first.start(0))
  const secondRpc = await hostRpc(await second.start(0))
  const register = (rpc: HostRpc, path: string): Promise<{ created: boolean; workspace: { workspaceId: string } }> =>
    rpc('workspace/create', { request: { path } })

  const [firstCreated, secondCreated] = await Promise.all([register(firstRpc, paths[0]), register(secondRpc, paths[1])])
  expect([firstCreated.created, secondCreated.created]).toEqual([true, true])
  const shared = await Promise.all([register(firstRpc, paths[2]), register(secondRpc, paths[2])])
  expect(shared.map(value => value.created).sort()).toEqual([false, true])
  expect(shared[0]?.workspace.workspaceId).toBe(shared[1]?.workspace.workspaceId)
  const rename = (rpc: HostRpc, workspaceId: string) =>
    rpc('workspace/rename', { request: { workspaceId, title: 'Conflicting title' } })
  const titles = await Promise.allSettled([
    rename(firstRpc, firstCreated.workspace.workspaceId),
    rename(secondRpc, secondCreated.workspace.workspaceId),
  ])
  expect(titles.filter(result => result.status === 'fulfilled')).toHaveLength(1)
  expect(titles.find(result => result.status === 'rejected')).toMatchObject({
    reason: { code: 'workspace/name-conflict' },
  })

  const createSession = async (rpc: HostRpc): Promise<string> =>
    (await rpc<{ sessionId: string }>('session/create', { request: { cwd: world, agentPreset: 'minimal' } })).sessionId
  const firstPin = await createSession(firstRpc)
  const secondPin = await createSession(secondRpc)
  const firstArchive = await createSession(firstRpc)
  const secondArchive = await createSession(secondRpc)
  const pin = (rpc: HostRpc, sessionId: string) => rpc<{ pinnedSessionIds: string[] }>('workspace/pinSession', { request: { sessionId } })
  const archive = (rpc: HostRpc, sessionId: string) => rpc<{ archivedSessionIds: string[] }>('workspace/archiveSession', { request: { sessionId } })
  const pins = await Promise.all([pin(firstRpc, firstPin), pin(secondRpc, secondPin)])
  expect(pins[0]?.pinnedSessionIds).toContain(firstPin)
  expect(pins[1]?.pinnedSessionIds).toContain(secondPin)
  const archives = await Promise.all([archive(firstRpc, firstArchive), archive(secondRpc, secondArchive)])
  expect(archives[0]?.archivedSessionIds).toContain(firstArchive)
  expect(archives[1]?.archivedSessionIds).toContain(secondArchive)
  await expect(pin(firstRpc, secondArchive)).rejects.toMatchObject({ code: 'gateway/bad-request' })
  await Promise.all([first.stop('SIGKILL'), second.stop()])

  const restored = await hostRpc(await first.start(0))
  for (const path of paths) expect(await register(restored, path)).toMatchObject({ created: false })
  // The unknown identity makes both commands read-only probes of the restored sets.
  const unrelated = { request: { sessionId: 'synthetic-unrelated-session' } }
  const restoredPins = await restored<{ pinnedSessionIds: string[] }>('workspace/unpinSession', unrelated)
  const restoredArchives = await restored<{ archivedSessionIds: string[] }>('workspace/unarchiveSession', unrelated)
  expect(restoredPins.pinnedSessionIds.toSorted()).toEqual([firstPin, secondPin].sort())
  expect(restoredArchives.archivedSessionIds.toSorted()).toEqual([firstArchive, secondArchive].sort())
})
