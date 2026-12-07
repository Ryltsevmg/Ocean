/** Authoritative record store behind an exclusively owned per-record unit. */
import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { JsonStorageBackend } from '../src/index.ts'

vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs/promises')>()
  return { ...fs, lstat: vi.fn(fs.lstat) }
})

const spec = { name: 'board', version: 2, compatibleVersions: [1], hasGlobal: true, tables: ['tasks'] }
const owned = { ...spec, layout: 'per-record' as const }
const layout = 'owned-records-v1'

function recordFile(table: string, key: string): string {
  return createHash('sha256').update(JSON.stringify([table, key])).digest('hex') + '.json'
}

/** Marker of a fresh generation holding the given files. */
async function generation(root: string, files: Record<string, string>, marker: Record<string, unknown> = {}): Promise<string> {
  const id = randomUUID()
  const dir = join(root, `board.records-${id}`)
  await mkdir(dir)
  for (const [file, content] of Object.entries(files)) await writeFile(join(dir, file), content)
  await writeFile(join(root, 'board.json'), JSON.stringify({
    layout, unit: { name: 'board', version: 2 }, generation: id, baseVersion: null, ...marker,
  }))
  return dir
}

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'ocean-owned-records-'))
  const backend = new JsonStorageBackend(root)
  onTestFinished(async () => {
    await backend.close()
    await rm(root, { recursive: true, force: true })
  })
  return { root, backend }
}

async function publishedGeneration(root: string): Promise<string> {
  const marker = JSON.parse(await readFile(join(root, 'board.json'), 'utf8')) as { generation: string }
  return join(root, `board.records-${marker.generation}`)
}

it('finishes an interrupted batch deletion by removing the record files of a baseless generation', async () => {
  const { root, backend } = await fixture()
  const unit = await backend.kv.openExclusive!(owned)
  await unit.putRecord('tasks', 'a', 1)
  await unit.putRecord('tasks', 'b', 2)
  await unit.close()
  const dir = await publishedGeneration(root)
  // The writer stopped after publishing the deletion intent and before applying it.
  await writeFile(join(dir, 'deleting.json'), JSON.stringify({ table: 'tasks', keys: ['a', 'missing'] }))
  const reopened = await backend.kv.openExclusive!(owned)
  expect(await reopened.loadAll()).toEqual({ tables: { tasks: { b: 2 } }, global: null })
  expect((await readdir(dir)).sort()).toEqual([recordFile('tasks', 'b')])
})

it('deletes records as one staged batch, ignoring repeated and absent keys', async () => {
  const { root, backend } = await fixture()
  const unit = await backend.kv.openExclusive!(owned)
  await unit.putRecord('tasks', 'a', 1)
  await unit.putRecord('tasks', 'b', 2)
  const dir = await publishedGeneration(root)
  await unit.deleteRecords('tasks', ['a', 'a', 'missing'])
  await unit.deleteRecord('tasks', 'b')
  await unit.deleteRecord('tasks', 'missing')
  expect(await unit.loadAll()).toEqual({ tables: { tasks: {} }, global: null })
  expect(await readdir(dir)).toEqual([])
  await unit.close()
  expect(await (await backend.kv.openExclusive!(owned)).loadAll()).toEqual({ tables: { tasks: {} }, global: null })
})

it.each([
  ['a non-object intent', '[]'],
  ['an undeclared table', JSON.stringify({ table: 'other', keys: ['a'] })],
  ['a non-array key list', JSON.stringify({ table: 'tasks', keys: 'a' })],
  ['a non-string key', JSON.stringify({ table: 'tasks', keys: ['a', 1] })],
])('rejects %s in a deletion intent and applies nothing', async (_detail, intent) => {
  const { root, backend } = await fixture()
  const unit = await backend.kv.openExclusive!(owned)
  await unit.putRecord('tasks', 'a', 1)
  await unit.close()
  const dir = await publishedGeneration(root)
  await writeFile(join(dir, 'deleting.json'), intent)
  await expect(backend.kv.openExclusive!(owned)).rejects.toMatchObject({ code: 'malformed-medium', message: expect.stringMatching(/unreadable batch deletion/) as string })
  expect(await readFile(join(dir, 'deleting.json'), 'utf8')).toBe(intent)
  expect(await readdir(dir)).toContain(recordFile('tasks', 'a'))
})

it('refuses to adopt an existing cache tree that has no unit file', async () => {
  const { root, backend } = await fixture()
  await mkdir(join(root, 'board'))
  await expect(backend.kv.openExclusive!(owned)).rejects.toMatchObject({ code: 'malformed-medium', message: expect.stringMatching(/requires explicit migration/) as string })
})

it('propagates a non-ENOENT failure met while checking for a cache tree', async () => {
  const { root, backend } = await fixture()
  const original = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
  vi.mocked(lstat).mockImplementation((path, options) => path === join(root, 'board')
    ? Promise.reject(Object.assign(new Error('storage unavailable'), { code: 'EIO' }))
    : original.lstat(path, options))
  onTestFinished(() => { vi.mocked(lstat).mockRestore() })
  await expect(backend.kv.openExclusive!(owned)).rejects.toMatchObject({ code: 'EIO' })
})

it.each([
  ['another unit name', { unit: { name: 'other', version: 2 } }],
  ['a non-numeric version', { unit: { name: 'board', version: '2' } }],
  ['a malformed generation id', { generation: 'not-a-uuid' }],
  ['a non-numeric base version', { baseVersion: '1' }],
])('rejects a marker with %s', async (_detail, patch) => {
  const { root, backend } = await fixture()
  await generation(root, {}, patch)
  await expect(backend.kv.openExclusive!(owned)).rejects.toMatchObject({ code: 'malformed-medium', message: expect.stringMatching(/unit header/) as string })
})

it.each([
  ['an undeclared version', 3, [1]],
  ['a declared version newer than the descriptor', 3, [1, 3]],
])('rejects a stored %s', async (_detail, version, compatibleVersions) => {
  const { root, backend } = await fixture()
  await generation(root, {}, { unit: { name: 'board', version } })
  await expect(backend.kv.openExclusive!({ ...owned, compatibleVersions })).rejects.toMatchObject({ code: 'version-mismatch' })
})

it('republishes a compatible older generation behind its validated base on first mutation', async () => {
  const { root, backend } = await fixture()
  await generation(root, {}, { unit: { name: 'board', version: 1 } })
  const unit = await backend.kv.openExclusive!(owned)
  expect(await unit.loadAll()).toEqual({ tables: { tasks: {} }, global: null })
  await unit.putRecord('tasks', 'k', 1)
  await unit.close()
  const dir = await publishedGeneration(root)
  expect(JSON.parse(await readFile(join(root, 'board.json'), 'utf8'))).toMatchObject({ unit: { version: 2 }, baseVersion: 1 })
  expect(JSON.parse(await readFile(join(dir, 'base.json'), 'utf8'))).toMatchObject({ unit: { name: 'board', version: 1 } })
  expect(await (await backend.kv.openExclusive!(owned)).loadAll()).toEqual({ tables: { tasks: { k: 1 } }, global: null })
})

it.each([
  ['a global slot the descriptor does not declare', { hasGlobal: false }, 'global.json', JSON.stringify('g'), 'unexpected global slot'],
  ['a record of an undeclared table', {}, recordFile('other', 'k'), JSON.stringify({ table: 'other', key: 'k', value: 1 }), "undeclared table 'other'"],
  ['a record that is neither a value nor a deletion', {}, recordFile('tasks', 'k'), JSON.stringify({ table: 'tasks', key: 'k' }), recordFile('tasks', 'k')],
  ['a record file that is not valid JSON', {}, recordFile('tasks', 'k'), 'not json', 'owned record is not valid JSON'],
])('rejects %s', async (_detail, descriptorPatch, file, content, message) => {
  const { root, backend } = await fixture()
  await generation(root, { [file]: content })
  await expect(backend.kv.openExclusive!({ ...owned, ...descriptorPatch })).rejects.toMatchObject({ code: 'malformed-medium', message: expect.stringMatching(message) as string })
})

it('rejects a deletion intent and a unit file that are not valid JSON', async () => {
  const { root, backend } = await fixture()
  await generation(root, { 'deleting.json': '{' })
  await expect(backend.kv.openExclusive!(owned)).rejects.toMatchObject({ code: 'malformed-medium', message: expect.stringMatching(/owned record is not valid JSON/) as string })
  await writeFile(join(root, 'board.json'), 'not json')
  await expect(backend.kv.openExclusive!(owned)).rejects.toMatchObject({ code: 'malformed-medium', message: expect.stringMatching(/owned record is not valid JSON/) as string })
})

it('rejects access to an undeclared table and to a global slot the descriptor does not declare', async () => {
  const { backend } = await fixture()
  const unit = await backend.kv.openExclusive!(owned)
  await expect(unit.putRecord('other', 'k', 1)).rejects.toThrow(/has no table 'other'/)
  await expect(unit.deleteRecord('other', 'k')).rejects.toThrow(/has no table 'other'/)
  // A caller error leaves the unit usable.
  await expect(unit.putRecord('tasks', 'a', 1)).resolves.toBeUndefined()
  const bare = await backend.kv.openExclusive!({ ...owned, name: 'bare', hasGlobal: false })
  await expect(bare.setGlobal('g')).rejects.toThrow(/has no global slot/)
})

it('requires reopen after a durable mutation fails', async () => {
  const { root, backend } = await fixture()
  const unit = await backend.kv.openExclusive!(owned)
  await unit.putRecord('tasks', 'a', 1)
  // A vanished generation stands in for any failed durable write.
  await rm(await publishedGeneration(root), { recursive: true, force: true })
  const failing = unit.putRecord('tasks', 'b', 2)
  const queued = unit.putRecord('tasks', 'c', 3)
  await expect(failing).rejects.toMatchObject({ code: 'unknown-state', message: expect.stringMatching(/reopen 'board'/) as string })
  await expect(queued).rejects.toMatchObject({ code: 'unknown-state' })
  await expect(unit.loadAll()).rejects.toMatchObject({ code: 'unknown-state' })
  await expect(unit.deleteRecord('tasks', 'a')).rejects.toMatchObject({ code: 'unknown-state' })
  await unit.close()
  await expect(unit.loadAll()).rejects.toMatchObject({ code: 'closed' })
})
