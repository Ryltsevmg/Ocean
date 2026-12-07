/** Saved browser logins across two Electron processes with synthetic HTTPS forms and a disposable keyring. */
import { once } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:https'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execa } from 'execa'
import { expect, it } from 'vitest'
import { materializeTlsFixture } from '../../../packages/host/webserver/tests/tls-fixture.ts'

const hasDisplay = process.platform !== 'linux' || Boolean(process.env.DISPLAY || process.env.WAYLAND_DISPLAY)
const page = `<!doctype html><form>
  <input id="user" autocomplete="username"><input id="pass" type="password" autocomplete="current-password">
  <button>Sign in</button></form>
  <script>document.onsubmit = e => { e.preventDefault(); document.body.dataset.submitted = 'yes' }</script>`

it.skipIf(!hasDisplay)('fills a saved login on demand after restart only in its private guest and origin', { retry: 0 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'ocean-browser-passwords-'))
  const certificate = await materializeTlsFixture(root)
  const tls = { key: await readFile(certificate.keyFile), cert: certificate.ca }
  const sites = [0, 1].map(() => createServer(tls, (_req, res) => {
    res.setHeader('content-type', 'text/html')
    res.end(page)
  }))
  try {
    const origins = await Promise.all(sites.map(async (site) => {
      site.listen(0, '127.0.0.1')
      await once(site, 'listening')
      const address = site.address()
      if (!address || typeof address === 'string') throw new Error('Missing fixture address')
      return 'https://127.0.0.1:' + String(address.port)
    }))
    const fixture = fileURLToPath(new URL('./fixtures/browser-passwords.mjs', import.meta.url))
    const electron = createRequire(import.meta.url)('electron') as string
    for (const phase of ['save', 'restore']) {
      const result = await execa(electron, [fixture, root, phase, ...origins], {
        env: { ELECTRON_RUN_AS_NODE: undefined }, timeout: 45_000, reject: false,
      })
      expect(result.exitCode, result.stderr).toBe(0)
      expect(result.stdout).toContain('browser-passwords-verified-' + phase)
    }
  } finally {
    await Promise.all(sites.map(async (site) => {
      site.closeAllConnections()
      await new Promise<void>((resolve) => { site.close(() => { resolve() }) })
    }))
    await rm(root, { force: true, recursive: true })
  }
})
