import { mkdtemp, open, readFile, readdir, rename, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { JsonStorageBackend } from '../src/index.ts'

vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs/promises')>()
  return { ...fs, open: vi.fn(fs.open), rename: vi.fn(fs.rename) }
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
  const first = unit.putRecord('entries', 'a', 42)
  const queued = unit.putRecord('entries', 'b', 43)
  await Promise.all([first, queued].map(write => expect(write).rejects.toMatchObject({ code: 'unknown-state' })))
  await expect(unit.loadAll()).rejects.toMatchObject({ code: 'unknown-state' })
  expect(await readFile(join(root, 'items.json'), 'utf8')).toContain('"a": 42')
  await unit.close()
  expect(await (await backend.kv.open(descriptor)).loadAll()).toMatchObject({ tables: { entries: { a: 42 } } })
})

it('removes the temporary file and allows retry when the rename failed', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ocean-json-rename-'))
  const backend = new JsonStorageBackend(root)
  onTestFinished(async () => {
    vi.mocked(rename).mockRestore()
    await backend.close()
    await rm(root, { recursive: true, force: true })
  })
  const unit = await backend.kv.open({ name: 'items', tables: ['entries'], hasGlobal: false, version: 1 })
  vi.mocked(rename).mockRejectedValueOnce(new Error('rename unavailable'))
  await expect(unit.putRecord('entries', 'lost', 1)).rejects.toThrow('rename unavailable')
  expect(await readdir(root)).toEqual(['items.json.lock'])
  await unit.putRecord('entries', 'saved', 2)
  expect((await unit.loadAll()).tables.entries).toEqual({ saved: 2 })
})
