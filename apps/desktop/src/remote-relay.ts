/** One opt-in Relay per Desktop. The shared server never opens the local Desktop database. */
import { spawn } from 'node:child_process'
import { lstat, mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { z } from 'zod'

const profile = z.strictObject({
  domain: z.hostname(), server: z.hostname(), port: z.number().int().min(1).max(65535),
})

/** Stop the tunnel and the isolated Host together on failure, cancellation, or Desktop shutdown. */
export class DesktopRelay {
  private controller?: AbortController | undefined
  private ready = false

  constructor(private readonly root: string, private readonly cli: string) {}

  private async config() {
    try {
      const dir = await lstat(this.root)
      if (!dir.isDirectory() || dir.uid !== process.getuid?.() || (dir.mode & 0o077) !== 0) return undefined
      return profile.parse(JSON.parse(await readFile(join(this.root, 'profile.json'), 'utf8')))
    } catch (_error) {
      // An absent or unreadable private profile disables Relay, leaving local pairing available.
      return undefined
    }
  }

  /** @returns Current state, or undefined when no private Relay profile is installed. */
  async status(): Promise<'active' | 'idle' | 'starting' | undefined> {
    if (!await this.config()) return undefined
    return this.ready ? 'active' : this.controller ? 'starting' : 'idle'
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
      this.ready = false
      this.controller = undefined
    }, { once: true })
    const timeout = setTimeout(() => { controller.abort() }, 45_000)
    try {
      const config = await this.config()
      if (!config) return false
      const url = `https://${config.domain}/`
      const cwd = join(this.root, 'data')
      await mkdir(cwd, { recursive: true, mode: 0o700 })
      const run = (file: string, args: string[], accepts: (line: string) => boolean): Promise<void> =>
        new Promise((resolve, reject) => {
          signal.throwIfAborted()
          const child = spawn(file, args, {
            cwd, signal, stdio: ['ignore', 'pipe', 'ignore'],
            env: {
              HOME: process.env.HOME, PATH: process.env.PATH, OCEAN_HOME: cwd,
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
            if (accepts(line)) {
              lines.off('line', inspect)
              resolve()
            } else if (line.startsWith('ocean serve: https://')) failed()
          }
          lines.on('line', inspect)
        })
      await run(this.cli, ['serve', '--host', '127.0.0.1', '--port', '18443', '--public-url', url,
        '--trusted-host', config.domain, '--device-admin-socket', join(this.root, 'admin.sock')],
      line => line === `ocean serve: ${url}`)
      await run(join(this.root, 'frpc'), ['-c', join(this.root, 'railway-client.toml')], line => line.includes('start proxy success'))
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
