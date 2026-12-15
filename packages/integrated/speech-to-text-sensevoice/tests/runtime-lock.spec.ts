/** Runtime lock lookup falls back for packer layouts and preserves non-ENOENT failures. */
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { Config } from '../src/config.ts'
import { inspectRuntime } from '../src/runtime.ts'

const fsOverride = vi.hoisted(() => ({
  read: undefined as ((path: unknown) => unknown) | undefined,
}))

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  return {
    ...actual,
    readFileSync: ((path: unknown, options?: unknown) =>
      fsOverride.read ? fsOverride.read(path) : actual.readFileSync(path as never, options as never)) as typeof actual.readFileSync,
  }
})

const cleanup: Array<() => Promise<void>> = []
afterEach(async () => {
  fsOverride.read = undefined
  for (const close of cleanup.splice(0).reverse()) await close()
})

async function dataRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'sensevoice-lock-'))
  cleanup.push(async () => { await rm(root, { recursive: true, force: true }) })
  return root
}

it('falls back to the packed runtime asset location when the source-relative lock is absent', async () => {
  const lock = await readFile(new URL('../runtime/assets.json', import.meta.url), 'utf8')
  const calls: unknown[] = []
  fsOverride.read = (path) => {
    calls.push(path)
    if (calls.length === 1) throw Object.assign(new Error('missing source lock'), { code: 'ENOENT' })
    return lock
  }
  await expect(inspectRuntime(Config({ dataRoot: await dataRoot() }), new AbortController().signal)).resolves.toBeUndefined()
  expect(calls).toHaveLength(2)
  expect((calls[1] as URL).pathname).toContain('/runtime/assets.json')
})

it('propagates runtime lock read failures other than ENOENT', async () => {
  const failure = Object.assign(new Error('permission denied'), { code: 'EACCES' })
  fsOverride.read = () => { throw failure }
  await expect(inspectRuntime(Config({ dataRoot: await dataRoot() }), new AbortController().signal)).rejects.toBe(failure)
})
