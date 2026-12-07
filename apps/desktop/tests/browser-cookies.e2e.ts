/** Electron process restarts exercise a disposable Sidebar browser profile. Requires built Desktop artifacts. */
import { mkdtemp, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execa } from 'execa'
import { expect, it } from 'vitest'

const hasDisplay = process.platform !== 'linux' || Boolean(process.env.DISPLAY || process.env.WAYLAND_DISPLAY)

it.skipIf(!hasDisplay)('restores persistent cookies across restarts and clears only the selected workspace', { retry: 0 }, async () => {
  const profile = await mkdtemp(join(tmpdir(), 'ocean-sidebar-cookies-'))
  try {
    const electron = createRequire(import.meta.url)('electron') as string
    const fixture = fileURLToPath(new URL('./fixtures/browser-cookies.mjs', import.meta.url))
    for (const phase of ['first', 'restart', 'after-clear']) {
      const result = await execa(electron, [fixture, profile, phase], {
        env: { ELECTRON_RUN_AS_NODE: undefined }, timeout: 30_000, reject: false,
      })
      expect(result.timedOut, result.stderr).toBe(false)
      expect(result.signal, result.stderr).toBeUndefined()
      expect(result.exitCode, result.stderr).toBe(0)
      expect(result.stdout).toContain(`cookies-verified-${phase}`)
    }
  } finally {
    await rm(profile, { recursive: true, force: true })
  }
})
