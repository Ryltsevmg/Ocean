import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { StorageError } from '@ocean/ocean-storage'
import { JsonStorageBackend } from '../src/index.ts'

const spec = { name: 'board', version: 2, compatibleVersions: [1], hasGlobal: true, tables: ['tasks'] }

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'ocean-owned-storage-'))
  const first = new JsonStorageBackend(root)
  const second = new JsonStorageBackend(root)
  onTestFinished(async () => {
    await Promise.all([first.close(), second.close()])
    await rm(root, { recursive: true, force: true })
  })
  return { root, first, second }
}

it('retains the acknowledged first creation and rejects the stale handle until reopen', async () => {
  const { first, second } = await fixture()
  const a = await first.kv.open(spec)
  const b = await second.kv.open(spec)
  const results = await Promise.allSettled([a.putRecord('tasks', 'a', 1), b.putRecord('tasks', 'b', 2)])
  expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1)
  const reason: unknown = results.find(result => result.status === 'rejected')?.reason
  expect(reason).toBeInstanceOf(StorageError)
  expect(['unit-owned', 'write-conflict']).toContain((reason as StorageError).code)
  const stale = results[0]?.status === 'fulfilled' ? b : a
  await expect(stale.setGlobal('stale')).rejects.toMatchObject({ code: 'write-conflict' })
  await expect(stale.loadAll()).rejects.toMatchObject({ code: 'write-conflict' })
  await Promise.all([a.close(), b.close()])
  const reopened = await first.kv.open(spec)
  expect(await reopened.loadAll()).toEqual({ tables: { tasks: stale === b ? { a: 1 } : { b: 2 } }, global: null })
})

it('publishes a compatible legacy board on first mutation and excludes a second worker', async () => {
  const { root, first, second } = await fixture()
  const path = join(root, 'board.json')
  const legacy = JSON.stringify({ unit: { name: 'board', version: 1 }, tables: { tasks: { 'old/path': 1 } }, global: 'old' })
  await writeFile(path, legacy)
  const descriptor = { ...spec, layout: 'per-record' as const }
  const owned = await first.kv.openExclusive!(descriptor)
  await expect(second.kv.openExclusive!(descriptor)).rejects.toMatchObject({ code: 'unit-owned' })
  await expect(second.kv.open(descriptor)).rejects.toMatchObject({ code: 'unit-owned' })
  expect(await readFile(path, 'utf8')).toBe(legacy)
  await owned.putRecord('tasks', 'new', 2)
  await owned.setGlobal('current')
  await owned.close()
  await expect(second.kv.open(descriptor)).rejects.toMatchObject({ code: 'malformed-medium' })
  const marker = JSON.parse(await readFile(path, 'utf8')) as { unit: { version: number }; generation: string; baseVersion: number }
  expect(marker.unit.version).toBe(2)
  const dir = join(root, 'board.records-' + marker.generation)
  expect(await readFile(join(dir, 'base.json'), 'utf8')).toBe(legacy)
  await writeFile(join(dir, 'deleting.json'), JSON.stringify({ table: 'tasks', keys: ['old/path', 'new'] }))
  const next = await second.kv.openExclusive!(descriptor)
  expect(await next.loadAll()).toEqual({ tables: { tasks: {} }, global: 'current' })
  expect(await readdir(dir)).not.toContain('deleting.json')
  await next.close()
  await writeFile(path, JSON.stringify({ ...marker, baseVersion: null }))
  await expect(first.kv.openExclusive!(descriptor)).rejects.toMatchObject({ code: 'malformed-medium' })
  await writeFile(path, JSON.stringify(marker))
  await writeFile(join(dir, 'bad.json'), '{}')
  await expect(first.kv.openExclusive!(descriptor)).rejects.toMatchObject({ code: 'malformed-medium' })
  await expect(second.kv.openExclusive!(descriptor)).rejects.toMatchObject({ code: 'malformed-medium' })
})

it('keeps orphaned authoritative data out of both fresh and discardable units', async () => {
  const { root, first } = await fixture()
  const descriptor = { ...spec, layout: 'per-record' as const }
  const unit = await first.kv.openExclusive!(descriptor)
  await unit.putRecord('tasks', 'saved', 1)
  await unit.close()
  await rm(join(root, 'board.json'))
  await expect(first.kv.open(spec)).rejects.toMatchObject({ code: 'malformed-medium' })
  await expect(first.kv.openExclusive!(descriptor)).rejects.toMatchObject({ code: 'malformed-medium' })
  await expect(first.kv.open(descriptor)).rejects.toMatchObject({ code: 'malformed-medium' })
})
