import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { StorageError } from '@ocean/ocean-storage'
import { JsonStorageBackend } from '../src/index.ts'

const descriptor = { name: 'items', version: 1, tables: ['entries'], hasGlobal: false }

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'ocean-json-writers-'))
  const backends = [new JsonStorageBackend(root), new JsonStorageBackend(root)] as const
  onTestFinished(async () => {
    await Promise.all(backends.map(backend => backend.close()))
    await rm(root, { recursive: true, force: true })
  })
  return { root, backends }
}

it('preserves the winning first creation and rejects a stale snapshot until reopen', async () => {
  const { backends } = await fixture()
  const [a, b] = await Promise.all([backends[0].kv.open(descriptor), backends[1].kv.open(descriptor)])
  const results = await Promise.allSettled([a.putRecord('entries', 'a', 1), b.putRecord('entries', 'b', 2)])
  expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1)
  const leftWon = results[0]?.status === 'fulfilled'
  const lost = leftWon ? b : a, backend = backends[leftWon ? 1 : 0]
  const rejected = results[leftWon ? 1 : 0]
  assert(rejected?.status === 'rejected' && rejected.reason instanceof StorageError)
  expect(['unit-owned', 'write-conflict']).toContain(rejected.reason.code)
  await expect(lost.putRecord('entries', 'stale', 0)).rejects.toMatchObject({ code: 'write-conflict' })
  await expect(lost.loadAll()).rejects.toMatchObject({ code: 'write-conflict' })
  await lost.close()
  const reopened = await backend.kv.open(descriptor)
  expect((await reopened.loadAll()).tables.entries).toEqual(leftWon ? { a: 1 } : { b: 2 })
  await reopened.putRecord('entries', 'fresh', 3)
})

it('drains concurrent writes on one handle before close releases it', async () => {
  const { backends: [backend] } = await fixture()
  const unit = await backend.kv.open(descriptor)
  const writes = [unit.putRecord('entries', 'a', 1), unit.putRecord('entries', 'b', 2), unit.deleteRecord('entries', 'a')]
  const closing = unit.close()
  await expect(unit.putRecord('entries', 'late', 0)).rejects.toMatchObject({ code: 'closed' })
  await Promise.all([...writes, closing, unit.close()])
  expect((await (await backend.kv.open(descriptor)).loadAll()).tables.entries).toEqual({ b: 2 })
})

it('releases a contested unit when its writer process dies', async () => {
  const { root, backends: [backend] } = await fixture()
  const unit = await backend.kv.open(descriptor)
  const child = spawn(process.execPath, ['--input-type=module', '-e', `
    import { DatabaseSync } from 'node:sqlite'
    import { mkdirSync } from 'node:fs'
    import { join } from 'node:path'
    const dir = process.argv[1]
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const lock = new DatabaseSync(join(dir, 'owner'))
    lock.exec('BEGIN EXCLUSIVE')
    process.send('reserved')
    process.on('message', () => {})
  `, join(root, 'items.json.lock')], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] })
  const exited = once(child, 'exit')
  onTestFinished(async () => { child.kill('SIGKILL'); await exited })
  await Promise.race([once(child, 'message'), exited.then(() => { throw new Error('writer exited before reserving the unit') })])
  await expect(unit.putRecord('entries', 'rejected', 1)).rejects.toMatchObject({ code: 'unit-owned' })
  expect((await unit.loadAll()).tables.entries).toEqual({})
  const other = await backend.kv.open({ ...descriptor, name: 'other' })
  await other.putRecord('entries', 'independent', 1)
  child.kill('SIGKILL')
  await exited
  await unit.putRecord('entries', 'accepted', 2)
  expect((await unit.loadAll()).tables.entries).toEqual({ accepted: 2 })
})

it('reports a damaged reservation file as a storage failure and keeps the previous value', async () => {
  const { root, backends: [backend] } = await fixture()
  const unit = await backend.kv.open(descriptor)
  const dir = join(root, 'items.json.lock')
  await mkdir(dir)
  await writeFile(join(dir, 'owner'), 'invalid SQLite header')
  await expect(unit.putRecord('entries', 'a', 1)).rejects.toMatchObject({ errcode: 26 })
  expect((await unit.loadAll()).tables.entries).toEqual({})
})
