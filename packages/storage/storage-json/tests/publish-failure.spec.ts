import { mkdtemp, open, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { JsonStorageBackend } from '../src/index.ts'

vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs/promises')>()
  return { ...fs, open: vi.fn(fs.open) }
})

it.skipIf(process.platform === 'win32')('requires reopen after a published replacement fails directory sync', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ocean-json-sync-'))
  const backend = new JsonStorageBackend(root)
  onTestFinished(async () => {
    vi.mocked(open).mockRestore()
    await backend.close()
    await rm(root, { recursive: true, force: true })
  })
  const original = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
  vi.mocked(open).mockImplementation((path, flags, mode) => {
    if (path === root && flags === 'r') return Promise.reject(new Error('directory sync unavailable'))
    return original.open(path, flags, mode)
  })
  const descriptor = { name: 'items', tables: ['entries'], hasGlobal: false, version: 1 }
  const unit = await backend.kv.open(descriptor)
  await expect(unit.putRecord('entries', 'a', 42)).rejects.toMatchObject({ code: 'unknown-state' })
  await expect(unit.loadAll()).rejects.toMatchObject({ code: 'unknown-state' })
  expect(await readFile(join(root, 'items.json'), 'utf8')).toContain('"a": 42')
  await unit.close()
  expect(await (await backend.kv.open(descriptor)).loadAll()).toMatchObject({ tables: { entries: { a: 42 } } })
})
