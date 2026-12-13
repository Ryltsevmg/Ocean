/** One opt-in Relay per Desktop. The tunnel shares the running Desktop Host. */
import { spawn } from 'node:child_process'
import { lstat, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { z } from 'zod'
import { listenRelay } from './relay-ingress.ts'

const profile = z.strictObject({
  domain: z.hostname(), server: z.hostname(), port: z.number().int().min(1).max(65535),
})

/** Stop the tunnel and its listener together on failure, cancellation, or Desktop shutdown. */
export class DesktopRelay {
  private controller?: AbortController | undefined
  private ready = false
  private domain?: string | undefined

  constructor(private readonly root: string, private readonly hostPort: () => number | undefined, private readonly stopped?: () => void) {}

  /** @returns Device configuration pinned for the lifetime of this Desktop Host. */
  async prepare(): Promise<NodeJS.ProcessEnv> {
    this.domain = (await this.config())?.domain
    return this.domain ? {
      OCEAN_DESKTOP_RELAY_URL: `https://${this.domain}/`,
      OCEAN_DESKTOP_RELAY_SOCKET: join(this.root, 'desktop.sock'),
    } : {}
  }

  private async config() {
    try {
      const dir = await lstat(this.root)
      if (!dir.isDirectory() || dir.uid !== process.getuid?.() || (dir.mode & 0o077) !== 0) return undefined
      const data = profile.parse(JSON.parse(await readFile(join(this.root, 'profile.json'), 'utf8')))
      const domain = new URL(`https://${data.domain}/`).hostname
      if (!domain.includes('.') || domain.endsWith('.localhost') || /^[0-9.]+$/u.test(domain)) return undefined
      return { ...data, domain }
    } catch (_error) {
      // An absent or unreadable private profile disables Relay, leaving local pairing available.
      return undefined
    }
  }

  /** @returns Current state, or undefined when no private Relay profile is installed. */
  async status(): Promise<'active' | 'idle' | 'starting' | undefined> {
    if (this.controller) return this.ready ? 'active' : 'starting'
    if (!this.domain || !this.hostPort() || (await this.config())?.domain !== this.domain) return undefined
    return 'idle'
  }

  /** Stop only the processes created by this instance. */
  stop(): void {
    this.controller?.abort()
  }

  /** @returns Whether both the server and its tunnel are ready. */
  async start(): Promise<boolean> {
    if (this.controller) return this.ready
    const controller = new AbortController()
    this.controller = controller
    const { signal } = controller
    signal.addEventListener('abort', () => {
      if (this.ready) this.stopped?.()
      this.ready = false
      this.controller = undefined
    }, { once: true })
    const timeout = setTimeout(() => { controller.abort() }, 45_000)
    try {
      const config = await this.config()
      const port = this.hostPort()
      if (!config || config.domain !== this.domain || !port) return false
      await listenRelay(config.domain, port, controller)
      await new Promise<void>((resolve, reject) => {
        signal.throwIfAborted()
        const child = spawn(join(this.root, 'frpc'), ['-c', join(this.root, 'railway-client.toml')], {
          cwd: this.root, signal, stdio: ['ignore', 'pipe', 'ignore'],
          env: {
            HOME: process.env.HOME, PATH: process.env.PATH,
            OCEAN_RELAY_DIR: this.root, OCEAN_RELAY_SERVER: config.server, OCEAN_RELAY_PORT: String(config.port),
          },
        })
        const failed = (): void => {
          controller.abort()
          reject(new Error('Relay stopped'))
        }
        child.once('error', failed)
        child.once('exit', failed)
        const lines = createInterface({ input: child.stdout })
        const inspect = (line: string): void => {
          if (line.includes('start proxy success')) {
            lines.off('line', inspect)
            resolve()
          }
        }
        lines.on('line', inspect)
      })
      signal.throwIfAborted()
      this.ready = true
      return true
    } catch (_error) {
      // The form offers a retry without exposing process output or configuration.
      return false
    } finally {
      clearTimeout(timeout)
      if (!this.ready) controller.abort()
    }
  }
}
