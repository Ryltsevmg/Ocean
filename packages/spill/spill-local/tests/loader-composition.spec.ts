/**
 * Real-composition proof: a cordis.yml loaded by the vendored Loader applies
 * spill-local configuration and completes its fiber-owned startup cleanup.
 */

import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import Include from '@deepseek-ai/cordis-plugin-include'
import LocalSpillStore, { sessionDir } from '@ocean/ocean-spill-local'

const DAY_MS = 24 * 60 * 60 * 1000

let root: string | undefined
let context: Context | undefined

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
  if (root !== undefined) await rm(root, { recursive: true, force: true })
  root = undefined
})

describe('spill-local real Loader composition through cordis.yml', () => {
  it('loads cleanupPeriodDays and prunes only expired session contents', async () => {
    root = await mkdtemp(join(tmpdir(), 'ocean-spill-loader-'))
    const oldDir = sessionDir(root, 'old-session')
    const freshDir = sessionDir(root, 'fresh-session')
    // The sweep trusts only owner-only (0700) session directories; an umask like
    // 0002 would otherwise make these fixtures group-writable and skipped.
    await mkdir(oldDir, { recursive: true, mode: 0o700 })
    await mkdir(freshDir, { recursive: true, mode: 0o700 })
    const old = join(oldDir, 'old.txt')
    const fresh = join(freshDir, 'fresh.txt')
    await writeFile(old, 'old')
    await writeFile(fresh, 'fresh')
    const now = Date.now()
    await utimes(old, (now - 40 * DAY_MS) / 1000, (now - 40 * DAY_MS) / 1000)
    await utimes(fresh, (now - DAY_MS) / 1000, (now - DAY_MS) / 1000)

    const configPath = join(root, 'cordis.yml')
    await writeFile(configPath, [
      "- name: '@ocean/ocean-spill-local'",
      '  config:',
      `    root: ${JSON.stringify(root)}`,
      '    cleanupPeriodDays: 30',
      '',
    ].join('\n'))

    context = new Context()
    context.baseUrl = pathToFileURL(root).href + '/'
    await context.plugin(Loader)
    context.loader.builtins.include = Include
    const unsupported = (): never => { throw new Error('Unexpected native loader operation in composition fixture') }
    context.loader.internal = {
      version: 'v2',
      get loadCache() { return unsupported() },
      register: unsupported,
      getOrCreateModuleJob: unsupported,
      resolveSync: unsupported,
      load: unsupported,
      async import(specifier: string) {
        if (specifier !== '@ocean/ocean-spill-local') throw new Error(`unexpected Loader import: ${specifier}`)
        return LocalSpillStore
      },
    }
    await context.loader.create({
      name: 'cordis:include',
      config: { path: pathToFileURL(configPath).href },
    })
    await context.loader.await()
    await context.fiber.dispose()
    context = undefined

    expect(existsSync(old)).toBe(false)
    expect(existsSync(oldDir)).toBe(false)
    expect(existsSync(fresh)).toBe(true)
    expect(existsSync(freshDir)).toBe(true)
    expect(existsSync(root)).toBe(true)
  }, 30_000)
})
