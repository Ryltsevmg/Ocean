/** A waiting process can reserve a shared storage unit after the owner dies. */
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { acquireUnitLock, waitForUnitLock } from '../src/unit-lock.ts'

it('propagates a reservation failure that is not contention, also from a waiting writer', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ocean-unit-lock-'))
  const lock = join(root, 'schedule.json.lock')
  // A sidecar that is not a database fails every reservation with SQLITE_NOTADB.
  await mkdir(lock)
  await writeFile(join(lock, 'owner'), 'not a database')
  try {
    await expect(acquireUnitLock(lock)).rejects.toMatchObject({ errcode: 26 })
    await expect(waitForUnitLock(lock)).rejects.toMatchObject({ errcode: 26 })
  } finally {
    await rm(root, { force: true, recursive: true })
  }
})

it('allows a waiting writer to acquire the reservation after SIGKILL', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ocean-unit-lock-'))
  const lock = join(root, 'schedule.json.lock')
  await mkdir(lock)
  const holder = spawn(process.execPath, ['--input-type=module', '-e', [
    'import { DatabaseSync } from "node:sqlite"',
    'const guard = new DatabaseSync(process.argv[1])',
    'guard.exec("BEGIN EXCLUSIVE")',
    'process.send("held")',
    'setInterval(() => {}, 1000)',
  ].join('\n'), join(lock, 'owner')], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] })
  const closed = once(holder, 'close')
  let contender: Promise<() => void> | undefined
  try {
    const ready: unknown = (await Promise.race([once(holder, 'message'), closed]))[0]
    expect(ready).toBe('held')
    await expect(acquireUnitLock(lock)).rejects.toMatchObject({ code: 'unit-owned' })
    contender = waitForUnitLock(lock)
    holder.kill('SIGKILL')
    expect(await closed).toEqual([null, 'SIGKILL'])
    await expect(contender).resolves.toBeTypeOf('function')
  } finally {
    holder.kill('SIGKILL')
    await closed
    await contender?.then((release) => { release() })
    await rm(root, { force: true, recursive: true })
  }
})
