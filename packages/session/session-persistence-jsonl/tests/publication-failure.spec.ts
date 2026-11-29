/**
 * Failure paths of a created session's first publication (temp-write, file
 * fsync, `link()`, directory fsync). A materialization that fails before
 * publication leaves no temporary file behind. One that published the log but
 * could not confirm the directory entry's durability rejects with that outcome
 * and is finished — never refused as an existing log — by the retry on the
 * same handle, without duplicating events.
 * @module
 */
import { existsSync } from 'node:fs'
import { mkdtemp, open, readdir, readFile, rm } from 'node:fs/promises'
import type { FileHandle } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { SessionSeq } from '@ocean/ocean-session'
import type { SessionEvent, SessionId } from '@ocean/ocean-session'
import type { SessionPersistence } from '@ocean/ocean-session-persistence'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as JsonlSessionPersistence from '../src/index.ts'
import { logPath, sessionDir } from '../src/format.ts'
import { LEASE_FILENAME } from '../src/lease.ts'
import { meta, oneTurnLog } from '../../session-persistence/tests/contract.ts'

const roots: string[] = []
const contexts: Context[] = []
/** Armed `sync()` failures in firing order; `failNextSync` appends, the spy consumes. */
const armedSyncFailures: { target: (handle: FileHandle) => Promise<boolean>; message: string }[] = []

/**
 * Route every file and directory fsync through one spy on the `FileHandle`
 * prototype, the single fsync path of a materialization.
 */
beforeEach(async () => {
  const probe = await open(tmpdir(), 'r')
  const proto = Object.getPrototypeOf(probe) as { sync: (this: FileHandle) => Promise<void> }
  await probe.close()
  const realSync = proto.sync
  vi.spyOn(proto, 'sync').mockImplementation(async function (this: FileHandle) {
    const armed = armedSyncFailures[0]
    if (armed !== undefined && await armed.target(this)) {
      armedSyncFailures.shift()
      throw new Error(armed.message)
    }
    return realSync.call(this)
  })
})

afterEach(async () => {
  armedSyncFailures.length = 0
  vi.restoreAllMocks()
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

/** One provider boot over `root`; a fresh context models one process lifetime. */
async function mount(root: string, compression: 'none' | 'zstd'): Promise<SessionPersistence> {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(JsonlSessionPersistence, { root, compression })
  return ctx.sessionPersistence
}

/** A fresh root with one provider booted over it. */
async function boot(compression: 'none' | 'zstd'): Promise<{ root: string; persistence: SessionPersistence }> {
  const root = await mkdtemp(join(tmpdir(), `ocean-jsonl-publication-${compression}-`))
  roots.push(root)
  return { root, persistence: await mount(root, compression) }
}

/** Make the next `sync()` whose handle satisfies `target` reject with `message`; every other sync runs for real. */
function failNextSync(target: (handle: FileHandle) => Promise<boolean>, message: string): void {
  armedSyncFailures.push({ target, message })
}

/** The temporary file's fsync: a materialization syncs no other regular file. */
async function isRegularFile(handle: FileHandle): Promise<boolean> {
  return (await handle.stat()).isFile()
}

/** The publication's directory fsync: a directory sync once the log is published. */
function isPublishedLogDirectory(path: string): (handle: FileHandle) => Promise<boolean> {
  return async handle => (await handle.stat()).isDirectory() && existsSync(path)
}

/** A contiguous second turn after {@link oneTurnLog}. */
function secondTurn(): SessionEvent[] {
  return [
    { type: 'turn/start', seq: SessionSeq(6), time: 7, data: { turn: 2 } },
    { type: 'turn/end', seq: SessionSeq(7), time: 8, data: { turn: 2, reason: { kind: 'completed' } } },
  ]
}

/** The event seqs a fresh read handle observes. */
async function readSeqs(persistence: SessionPersistence, id: SessionId): Promise<number[]> {
  const reader = await persistence.open(id, 'read')
  try {
    return (await reader.read()).events.map(event => event.seq)
  } finally {
    await reader.close()
  }
}

describe.skipIf(process.platform === 'win32')('publication failure (POSIX)', () => {
  describe.each(['none', 'zstd'] as const)('compression %s', (compression) => {
    it('removes the temporary file when its fsync fails, so retries leave no leftovers', async () => {
      const { root, persistence } = await boot(compression)
      const header = meta('temp-fsync-failure', '/work')
      const dir = sessionDir(root, header.cwd, header.id)
      const path = logPath(root, header.cwd, header.id, compression)
      const handle = await persistence.create(header)
      try {
        // Two failures before publication: each leaves nothing but the write lease.
        for (const message of ['simulated temp fsync failure 1', 'simulated temp fsync failure 2']) {
          failNextSync(isRegularFile, message)
          await expect(handle.append(oneTurnLog())).rejects.toThrow(message)
          expect(existsSync(path)).toBe(false)
          expect(await readdir(dir)).toEqual([LEASE_FILENAME])
        }
        await handle.append(oneTurnLog())
        await handle.flush()
        expect((await handle.read()).events).toEqual(oneTurnLog())
      } finally {
        await handle.close()
      }
      // The successful retry published exactly one log and nothing else.
      expect((await readdir(dir)).sort()).toEqual([basename(path), LEASE_FILENAME].sort())
      expect(await readSeqs(await mount(root, compression), header.id)).toEqual([0, 1, 2, 3, 4, 5])
    })

    it('finishes an unconfirmed publication on retry instead of refusing the published log', async () => {
      const { root, persistence } = await boot(compression)
      const header = meta('published-unconfirmed', '/work')
      const path = logPath(root, header.cwd, header.id, compression)
      const events = oneTurnLog()
      const handle = await persistence.create(header)
      try {
        failNextSync(isPublishedLogDirectory(path), 'simulated directory fsync failure')
        await expect(handle.append(events)).rejects.toThrow('durability is unconfirmed')
        // A retry whose directory fsync fails again reports the same outcome...
        failNextSync(isPublishedLogDirectory(path), 'simulated directory fsync failure 2')
        await expect(handle.append(events)).rejects.toMatchObject({ cause: { message: 'simulated directory fsync failure 2' } })
        // ...and the recovered retry resolves: the batch is durable exactly once.
        await expect(handle.append(events)).resolves.toBeUndefined()
        expect((await handle.read()).events).toEqual(events)
        await expect(handle.flush()).resolves.toBeUndefined()
      } finally {
        await handle.close()
      }
      // A fresh process lifetime re-opens the finished publication and extends it.
      const fresh = await mount(root, compression)
      expect(await readSeqs(fresh, header.id)).toEqual([0, 1, 2, 3, 4, 5])
      const reopened = await fresh.open(header.id, 'write')
      try {
        await reopened.append(secondTurn())
        expect((await reopened.read()).events).toEqual([...events, ...secondTurn()])
      } finally {
        await reopened.close()
      }
    })

    it('reports the published log and unconfirmed durability, and leaves no temporary file', async () => {
      const { root, persistence } = await boot(compression)
      const header = meta('unconfirmed-report', '/work')
      const dir = sessionDir(root, header.cwd, header.id)
      const path = logPath(root, header.cwd, header.id, compression)
      const events = oneTurnLog()
      const handle = await persistence.create(header)
      try {
        failNextSync(isPublishedLogDirectory(path), 'simulated directory fsync failure')
        const unconfirmed = await handle.append(events).then(() => undefined, (error: unknown) => error)
        expect(unconfirmed).toMatchObject({
          message: expect.stringContaining('session "unconfirmed-report": the log is published') as string,
          cause: { message: 'simulated directory fsync failure' },
        })
        // Published without its redundant temp link: another handle already
        // reads the whole batch, while the writer itself promises nothing yet.
        expect((await readdir(dir)).sort()).toEqual([basename(path), LEASE_FILENAME].sort())
        expect(await readSeqs(persistence, header.id)).toEqual([0, 1, 2, 3, 4, 5])
        expect(await handle.read()).toEqual({ eventState: 'detached', events: [] })
      } finally {
        await handle.close()
      }
    })

    it('appends only the events a longer retry batch adds beyond the published ones', async () => {
      const { root, persistence } = await boot(compression)
      const header = meta('longer-retry', '/work')
      const path = logPath(root, header.cwd, header.id, compression)
      const handle = await persistence.create(header)
      try {
        failNextSync(isPublishedLogDirectory(path), 'simulated directory fsync failure')
        await expect(handle.append(oneTurnLog())).rejects.toThrow('durability is unconfirmed')
        // The live write path retries the retained batch together with the
        // events that arrived since.
        await handle.append([...oneTurnLog(), ...secondTurn()])
        expect((await handle.read()).events).toEqual([...oneTurnLog(), ...secondTurn()])
      } finally {
        await handle.close()
      }
      expect(await readSeqs(await mount(root, compression), header.id)).toEqual([0, 1, 2, 3, 4, 5, 6, 7])
    })

    it('keeps the published events when the retry batch is shorter than the published log', async () => {
      const { root, persistence } = await boot(compression)
      const header = meta('shorter-retry', '/work')
      const path = logPath(root, header.cwd, header.id, compression)
      const handle = await persistence.create(header)
      try {
        failNextSync(isPublishedLogDirectory(path), 'simulated directory fsync failure')
        await expect(handle.append(oneTurnLog())).rejects.toThrow('durability is unconfirmed')
        // A shorter batch cannot un-publish events: the next batch continues
        // after the stored log instead of reusing its seqs.
        await handle.append(oneTurnLog().slice(0, 2))
        expect((await handle.read()).events).toEqual(oneTurnLog())
        await handle.append(secondTurn())
        expect((await handle.read()).events).toEqual([...oneTurnLog(), ...secondTurn()])
      } finally {
        await handle.close()
      }
    })

    it('adopts the published events when a flush retries the publication without a new batch', async () => {
      const { root, persistence } = await boot(compression)
      const header = meta('flush-after-unconfirmed', '/work')
      const path = logPath(root, header.cwd, header.id, compression)
      const handle = await persistence.create(header)
      try {
        failNextSync(isPublishedLogDirectory(path), 'simulated directory fsync failure')
        await expect(handle.append(oneTurnLog())).rejects.toThrow('durability is unconfirmed')
        await expect(handle.flush()).resolves.toBeUndefined()
        expect((await handle.read()).events).toEqual(oneTurnLog())
        await handle.append(secondTurn())
        expect((await handle.read()).events).toEqual([...oneTurnLog(), ...secondTurn()])
      } finally {
        await handle.close()
      }
      if (compression === 'none') {
        // One header line and eight distinct event lines: no rewritten batch.
        const lines = (await readFile(path, 'utf8')).split('\n').filter(line => line !== '')
        expect(lines).toHaveLength(9)
        expect(new Set(lines).size).toBe(9)
      }
    })

    it('forgets an unconfirmed publication when its handle closes', async () => {
      const { root, persistence } = await boot(compression)
      const header = meta('closed-unconfirmed', '/work')
      const path = logPath(root, header.cwd, header.id, compression)
      const handle = await persistence.create(header)
      failNextSync(isPublishedLogDirectory(path), 'simulated directory fsync failure')
      await expect(handle.append(oneTurnLog())).rejects.toThrow('durability is unconfirmed')
      await handle.close()
      // The published log outlives the handle for the next writer...
      const reopened = await persistence.open(header.id, 'write')
      try {
        expect((await reopened.read()).events).toEqual(oneTurnLog())
      } finally {
        await reopened.close()
      }
      // ...and once it is gone, a recreated session publishes from scratch.
      await rm(path)
      const recreated = await persistence.create(header)
      const freshBatch = oneTurnLog().slice(0, 2)
      try {
        expect(await recreated.read()).toEqual({ eventState: 'detached', events: [] })
        await recreated.append(freshBatch)
        expect((await recreated.read()).events).toEqual(freshBatch)
      } finally {
        await recreated.close()
      }
    })
  })
})
