/** Process and wire fixtures for Session recovery with a built or packaged Host. */
import { spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import type { ServerResponse } from 'node:http'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

/** Executable and arguments that start the selected CLI carrier. */
export interface HostCarrier {
  readonly executable: string
  readonly args: readonly string[]
}

/** Fresh Host processes sharing one isolated Session store across restarts. */
export class RestartableServer {
  private child: ChildProcess | undefined
  private closed: Promise<void> | undefined
  private output = ''
  readonly startupBlocked = Promise.withResolvers<undefined>()

  constructor(
    private readonly world: string, private readonly modelUrl: string, private readonly carrier?: HostCarrier,
  ) {}

  async start(port: number, holdStartup = false): Promise<string> {
    if (this.child !== undefined) throw new Error('Server is already running')
    this.output = ''
    const ready = Promise.withResolvers<string>()
    const child = spawn(this.carrier?.executable ?? process.execPath, [
      ...(this.carrier?.args ?? [fileURLToPath(new URL('../../../cli/lib/bin.js', import.meta.url))]),
      '--profile', 'web',
      ...(this.carrier === undefined ? [
        '--patch', fileURLToPath(new URL('../pin-browse-picker.overlay.yml', import.meta.url)),
        '--patch', fileURLToPath(new URL('./restart-startup.overlay.yml', import.meta.url)),
      ] : []),
      '--no-open', '--host', '127.0.0.1', '--port', String(port),
    ], {
      cwd: this.world,
      env: {
        ...(this.carrier === undefined ? process.env : {
          PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ELECTRON_RUN_AS_NODE: '1',
          TEMP: this.world, TMP: this.world, TMPDIR: this.world, APPDATA: this.world, LOCALAPPDATA: this.world,
        }),
        NODE_OPTIONS: '',
        HOME: this.world, USERPROFILE: this.world, XDG_CONFIG_HOME: join(this.world, 'config'),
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

/** Authenticated caller for the synthetic Host. */
export type HostRpc = <T>(endpoint: string, args: object) => Promise<T>

/** Authenticate against one server process and return its Host RPC caller. */
export async function hostRpc(url: string): Promise<HostRpc> {
  const authenticated = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(60_000) })
  const cookie = authenticated.headers.get('set-cookie')?.split(';', 1)[0]
  if (cookie === undefined) throw new Error('Server did not issue an authentication cookie')
  return async <T>(endpoint: string, args: object): Promise<T> => {
    const response = await fetch(new URL('/api/' + endpoint, url), {
      method: 'POST', signal: AbortSignal.timeout(60_000), headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ type: 'client-request', rpcId: randomUUID(), method: endpoint, payload: { args } }),
    })
    const result = await response.json() as { result: { ok: boolean; value: T; error?: { code: string; message: string } } }
    if (!result.result.ok) throw Object.assign(new Error(`${endpoint}: ${String(result.result.error?.message)}`), { code: result.result.error?.code })
    return result.result.value
  }
}

/** Complete the synthetic provider stream. */
export function finishModelResponse(response: ServerResponse): void {
  response.writeHead(200, { 'content-type': 'text/event-stream' })
  const events = [
    { type: 'message_start', message: { id: 'restart-fixture', model: 'mock-model', usage: { input_tokens: 3, output_tokens: 0 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: 'Persisted server restart fixture.' } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } },
    { type: 'message_stop' },
  ]
  response.end(events.map(event => 'data: ' + JSON.stringify(event) + '\n\n').join(''))
}
