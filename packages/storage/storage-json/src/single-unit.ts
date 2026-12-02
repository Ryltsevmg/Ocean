/**
 * Whole-document JSON storage. A write compares the last observed file revision
 * under a process lock and acknowledges after the replacement is durable.
 * @module @ocean/ocean-storage-json/src/single-unit
 */

import { createHash } from 'node:crypto'
import { mkdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { StorageError } from '@ocean/ocean-storage'
import type { KvUnit, KvUnitDescriptor } from '@ocean/ocean-storage'
import { fsyncDirectory, replaceFile } from './atomic.ts'
import { parse, serialize } from './format.ts'
import type { UnitState } from './format.ts'

/**
 * Open (load or lazily create) one `single`-layout unit under `root`: the
 * unit file is `<root>/<name>.json`.
 * @param descriptor - Static identity and shape of the unit.
 * @param root - Absolute backend root directory.
 * @param onClose - Backend callback releasing the unit's open-slot.
 * @returns the opened unit.
 */
export async function openSingleUnit(
  descriptor: KvUnitDescriptor,
  root: string,
  onClose: () => void,
): Promise<KvUnit> {
  const path = join(root, `${descriptor.name}.json`)
  const text = await readDocument(path)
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
  return new SingleJsonUnit(descriptor, path, state, revision(text), onClose)
}

async function readDocument(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    return undefined
  }
}

function revision(text: string | undefined): string | undefined {
  return text === undefined ? undefined : createHash('sha256').update(text).digest('hex')
}

async function reserveWriter(path: string): Promise<() => void> {
  const { DatabaseSync } = await import('node:sqlite')
  const dir = `${path}.lock`
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const db = new DatabaseSync(join(dir, 'owner'))
  try {
    db.exec('BEGIN EXCLUSIVE')
  } catch (error) {
    db.close()
    const code = (error as { errcode?: number }).errcode
    if (code === 5 || code === 6) throw new StorageError('unit-owned', 'another process is writing this JSON unit', { cause: error })
    throw error
  }
  return () => { db.close() }
}

class SingleJsonUnit implements KvUnit {
  private closed = false
  private writes = Promise.resolve()
  private failure?: StorageError

  constructor(
    private readonly descriptor: KvUnitDescriptor,
    private readonly path: string,
    private readonly state: UnitState,
    private knownRevision: string | undefined,
    private readonly onClose: () => void,
  ) {}

  async loadAll(): Promise<{ tables: Record<string, Record<string, unknown>>; global: unknown }> {
    this.assertOpen()
    await this.writes
    this.assertOpen()
    const tables: Record<string, Record<string, unknown>> = {}
    for (const [table, records] of this.state.tables) {
      tables[table] = Object.fromEntries(records)
    }
    return { tables, global: this.state.global }
  }

  putRecord(table: string, key: string, value: unknown): Promise<void> {
    return this.enqueue(async () => {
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
    })
  }

  deleteRecord(table: string, key: string): Promise<void> {
    return this.deleteRecords(table, [key])
  }

  deleteRecords(table: string, keys: readonly string[]): Promise<void> {
    return this.enqueue(async () => {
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
    })
  }

  setGlobal(value: unknown): Promise<void> {
    return this.enqueue(async () => {
      if (!this.descriptor.hasGlobal) {
        throw new Error(`unit '${this.descriptor.name}' does not declare a global slot`)
      }
      const previous = this.state.global
      this.state.global = value
      await this.publish().catch((error: unknown) => {
        this.state.global = previous
        throw error
      })
    })
  }

  async close(): Promise<void> {
    if (this.closed) return this.writes
    this.closed = true
    await this.writes
    this.onClose()
  }

  private assertOpen(): void {
    if (this.closed) {
      throw new StorageError('closed', `unit '${this.descriptor.name}' is closed`)
    }
    if (this.failure) throw this.failure
  }

  private records(table: string): Map<string, unknown> {
    const records = this.state.tables.get(table)
    if (!records) {
      throw new Error(`unit '${this.descriptor.name}' does not declare table '${table}'`)
    }
    return records
  }

  private async enqueue(write: () => Promise<void>): Promise<void> {
    this.assertOpen()
    const operation = this.writes.then(() => {
      if (this.failure) throw this.failure
      return write()
    })
    this.writes = operation.catch((_error: unknown) => { /* The caller receives this write's rejection. */ })
    await operation
  }

  private async publish(): Promise<void> {
    const release = await reserveWriter(this.path)
    try {
      if (revision(await readDocument(this.path)) !== this.knownRevision) {
        this.failure = new StorageError('write-conflict', `unit '${this.descriptor.name}' changed on disk; reopen before writing`)
        throw this.failure
      }
      const next = serialize(this.descriptor.name, this.state)
      await replaceFile(this.path, next)
      try {
        await fsyncDirectory(dirname(this.path))
      } catch (cause) {
        this.failure = new StorageError('unknown-state', `could not confirm durability for unit '${this.descriptor.name}'; reopen before writing`, { cause })
        throw this.failure
      }
      this.knownRevision = revision(next)
    } finally {
      release()
    }
  }
}
