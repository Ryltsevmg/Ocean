/**
 * One opened JSON unit in `single` layout: the whole unit is one document at
 * `<root>/<name>.json`. The in-memory state is authoritative; every write
 * primitive mutates it and republishes the whole file atomically, including a
 * batch delete, which changes several records but publishes once. Writes are
 * NOT queued here — per the backend contract, write ordering belongs to the
 * caller (the domain layer's write chain); this unit only guarantees that
 * each single call publishes a complete, durable file. The `per-record`
 * layout is a separate unit class in `per-record-unit.ts`.
 * @module @ocean/ocean-storage-json/src/single-unit
 */

import { createHash } from 'node:crypto'
import { dirname, join } from 'node:path'
import { StorageError } from '@ocean/ocean-storage'
import type { KvUnit, KvUnitDescriptor } from '@ocean/ocean-storage'
import { acquireUnitLock, waitForUnitLock } from '@ocean/ocean-storage/unit-lock'
import { readUnitFile } from './unit-file.ts'
import { writeAtomic } from './atomic.ts'
import { parse, serialize } from './format.ts'
import type { UnitState } from './format.ts'

/**
 * Open (load or lazily create) one `single`-layout unit under `root`: the
 * unit file is `<root>/<name>.json`.
 * @param descriptor - Static identity and shape of the unit.
 * @param root - Absolute backend root directory.
 * @param onClose - Backend callback releasing the unit's open-slot.
 * @param owned - Whether the caller already holds the unit's write reservation.
 * @returns the opened unit.
 */
export async function openSingleUnit(
  descriptor: KvUnitDescriptor,
  root: string,
  onClose: () => void,
  owned = false,
): Promise<KvUnit> {
  const path = join(root, `${descriptor.name}.json`)
  const { state, revision } = await readState(descriptor, root)
  return new SingleJsonUnit(descriptor, path, state, revision, owned, onClose)
}

async function readState(descriptor: KvUnitDescriptor, root: string): Promise<{ state: UnitState; revision: string | undefined }> {
  const text = await readUnitFile(descriptor, root)
  const state: UnitState =
    text === undefined
      ? {
        version: descriptor.version,
        global: null,
        tables: new Map(descriptor.tables.map(table => [table, new Map<string, unknown>()])),
      }
      : parse(text, descriptor)
  // Opening leaves the file untouched; the next atomic publish uses the current stamp.
  state.version = descriptor.version
  return { state, revision: digest(text) }
}

function digest(text: string | undefined): string | undefined {
  return text === undefined ? undefined : createHash('sha256').update(text).digest('hex')
}

class SingleJsonUnit implements KvUnit {
  private closed = false
  private failure?: StorageError
  private guarded = false
  /** In-flight publishes; close() drains them before releasing the unit. */
  private readonly inFlight = new Set<Promise<void>>()

  constructor(
    private readonly descriptor: KvUnitDescriptor,
    private readonly path: string,
    private state: UnitState,
    private revision: string | undefined,
    private readonly owned: boolean,
    private readonly onClose: () => void,
  ) {}

  async withWriterLock<T>(operation: () => Promise<T>): Promise<T> {
    this.assertOpen()
    if (this.owned) return operation()
    const release = await waitForUnitLock(`${this.path}.lock`)
    try {
      this.assertOpen()
      const { state, revision } = await readState(this.descriptor, dirname(this.path))
      this.state = state
      this.revision = revision
      this.guarded = true
      return await operation()
    } finally {
      this.guarded = false
      release()
    }
  }

  // oxlint-disable-next-line typescript/require-await -- async keeps the closed guard a rejection, not a synchronous throw
  async loadAll(): Promise<{ tables: Record<string, Record<string, unknown>>; global: unknown }> {
    this.assertOpen()
    const tables: Record<string, Record<string, unknown>> = {}
    for (const [table, records] of this.state.tables) {
      tables[table] = Object.fromEntries(records)
    }
    return { tables, global: this.state.global }
  }

  async putRecord(table: string, key: string, value: unknown): Promise<void> {
    this.assertOpen()
    const records = this.records(table)
    const hadKey = records.has(key)
    const previous = records.get(key)
    records.set(key, value)
    // Roll back on a failed publish: memory is authoritative, so a rejected
    // write must not survive in memory (or ride along with the next publish).
    await this.publish().catch((error: unknown) => {
      if (hadKey) records.set(key, previous)
      else records.delete(key)
      throw error
    })
  }

  deleteRecord(table: string, key: string): Promise<void> {
    return this.deleteRecords(table, [key])
  }

  async deleteRecords(table: string, keys: readonly string[]): Promise<void> {
    this.assertOpen()
    const records = this.records(table)
    const removed = new Map<string, unknown>()
    for (const key of new Set(keys)) {
      if (!records.has(key)) continue
      removed.set(key, records.get(key))
      records.delete(key)
    }
    if (removed.size === 0) return
    // One atomic publish applies the whole batch; a failed publish restores
    // every removed entry so memory and the medium stay together.
    await this.publish().catch((error: unknown) => {
      for (const [key, value] of removed) records.set(key, value)
      throw error
    })
  }

  async setGlobal(value: unknown): Promise<void> {
    this.assertOpen()
    if (!this.descriptor.hasGlobal) {
      throw new Error(`unit '${this.descriptor.name}' does not declare a global slot`)
    }
    const previous = this.state.global
    this.state.global = value
    await this.publish().catch((error: unknown) => {
      this.state.global = previous
      throw error
    })
  }

  /* jscpd:ignore-start -- the two unit classes are standalone; the drain/guard lifecycle mirrors the shared KvUnit contract */
  async close(): Promise<void> {
    if (this.closed) {
      await Promise.allSettled(this.inFlight)
      return
    }
    this.closed = true
    await Promise.allSettled(this.inFlight)
    this.onClose()
  }

  private assertOpen(): void {
    if (this.closed) {
      throw new StorageError('closed', `unit '${this.descriptor.name}' is closed`)
    }
    if (this.failure) throw this.failure
  }
  /* jscpd:ignore-end */

  private records(table: string): Map<string, unknown> {
    const records = this.state.tables.get(table)
    if (!records) {
      throw new Error(`unit '${this.descriptor.name}' does not declare table '${table}'`)
    }
    return records
  }

  private async publish(): Promise<void> {
    const write = this.commit(serialize(this.descriptor.name, this.state))
    this.inFlight.add(write)
    // Swallow only on the tracking branch: the caller still awaits `write`
    // itself, so rejections stay observed exactly once.
    write.catch(() => {}).finally(() => this.inFlight.delete(write))
    return write
  }

  private async commit(next: string): Promise<void> {
    const release = this.owned || this.guarded ? undefined : await acquireUnitLock(`${this.path}.lock`)
    try {
      if (digest(await readUnitFile(this.descriptor, dirname(this.path))) !== this.revision) {
        this.failure = new StorageError('write-conflict', `unit '${this.descriptor.name}' changed on disk; reopen before writing`)
        throw this.failure
      }
      await writeAtomic(this.path, next)
      this.revision = digest(next)
    } catch (error) {
      if (error instanceof StorageError && error.code === 'unknown-state') this.failure = error
      throw error
    } finally {
      release?.()
    }
  }
}
