/**
 * Process ownership for file-backed storage units.
 * @module @ocean/ocean-storage/src/unit-lock
 */

import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { StorageError } from './error.ts'

/**
 * Hold a SQLite write reservation on a permanent, private sidecar. The OS releases
 * the reservation at process exit. Removing a live sidecar splits ownership.
 * @param path - Sidecar path shared by every contender for this unit.
 * @param mode - Shared for cooperating readers, exclusive for a commit or sole executor.
 * @returns a disposer that releases ownership synchronously.
 */
export async function acquireUnitLock(path: string, mode: 'shared' | 'exclusive' = 'exclusive'): Promise<() => void> {
  const { DatabaseSync } = await import('node:sqlite')
  await mkdir(path, { recursive: true, mode: 0o700 })
  const db = new DatabaseSync(join(path, 'owner'))
  try {
    db.exec(mode === 'shared' ? 'BEGIN; SELECT count(*) FROM sqlite_schema' : 'BEGIN EXCLUSIVE')
  } catch (error) {
    db.close()
    const code = (error as { errcode?: number }).errcode
    if (code === 5 || code === 6) {
      throw new StorageError('unit-owned', `another writer holds '${path}'`, { cause: error })
    }
    throw error
  }
  return () => { db.close() }
}

/**
 * Wait up to ten seconds for exclusive ownership of an operation on a shared unit.
 * @param path - Permanent private directory shared by all participants.
 * @returns A disposer for the reservation.
 */
export async function waitForUnitLock(path: string): Promise<() => void> {
  const deadline = performance.now() + 10_000
  for (;;) {
    try {
      return await acquireUnitLock(path)
    } catch (error) {
      if (!(error instanceof StorageError) || error.code !== 'unit-owned' || performance.now() >= deadline) throw error
      await delay(20)
    }
  }
}
