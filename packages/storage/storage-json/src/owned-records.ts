/**
 * Authoritative records under a lifetime unit lock. The unit file points at a
 * generation containing an optional immutable base and independently replaced
 * records. A durable deletion intent finishes an interrupted batch on open.
 * @module @ocean/ocean-storage-json/src/owned-records
 */

import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { StorageError } from '@ocean/ocean-storage'
import type { KvUnit, KvUnitDescriptor } from '@ocean/ocean-storage'
import { readOptional, readUnitFile, generationId } from './unit-file.ts'
import { fsyncDirectory, writeAtomic } from './atomic.ts'
import { parse, serialize } from './format.ts'
import type { UnitState } from './format.ts'

const layout = 'owned-records-v1'

function malformed(detail: string): StorageError {
  return new StorageError('malformed-medium', `invalid owned record store: ${detail}`)
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function decode(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch (error) {
    throw new StorageError('malformed-medium', 'owned record is not valid JSON', { cause: error })
  }
}

function filename(table: string, key: string): string {
  return createHash('sha256').update(JSON.stringify([table, key])).digest('hex') + '.json'
}

interface Generation {
  dir: string
  hasBase: boolean
}

async function removeRecords(generation: Generation, table: string, keys: readonly string[]): Promise<void> {
  for (const key of keys) {
    const path = join(generation.dir, filename(table, key))
    if (generation.hasBase) await writeAtomic(path, JSON.stringify({ table, key, deleted: true }))
    else await rm(path, { force: true })
  }
  await fsyncDirectory(generation.dir)
}

async function recoverDelete(generation: Generation, descriptor: KvUnitDescriptor): Promise<void> {
  const path = join(generation.dir, 'deleting.json')
  const text = await readOptional(path)
  if (text === undefined) return
  const intent = decode(text)
  if (!object(intent) || typeof intent.table !== 'string' || !descriptor.tables.includes(intent.table)
    || !Array.isArray(intent.keys) || !intent.keys.every((key): key is string => typeof key === 'string')) {
    throw malformed('unreadable batch deletion')
  }
  await removeRecords(generation, intent.table, intent.keys)
  await rm(path)
  await fsyncDirectory(generation.dir)
}

/**
 * Reject an authoritative generation before opening a discardable cache.
 * @param descriptor - Cache unit being opened under its shared reservation.
 * @param root - Directory containing the unit file.
 * @returns resolution when the cache reader can interpret the layout.
 */
export async function assertCacheLayout(descriptor: KvUnitDescriptor, root: string): Promise<void> {
  const text = await readUnitFile(descriptor, root)
  if (text === undefined) return
  let doc: unknown
  try {
    doc = JSON.parse(text)
  } catch (error) {
    /* v8 ignore start -- JSON.parse of the string read above throws only SyntaxError, so the rethrow is unreachable. */
    if (error instanceof SyntaxError) return // Discardable cache readers ignore malformed legacy documents.
    throw error
    /* v8 ignore stop */
  }
  if (object(doc) && doc.layout === layout) throw malformed(`'${descriptor.name}' requires the owned record reader`)
}

/**
 * Read the complete owned unit before admitting its worker. Legacy conversion
 * is published on the first mutation, after the domain has validated its data.
 * @param descriptor - Unit name, tables and accepted schema versions.
 * @param root - JSON backend directory.
 * @param onClose - Releases the lifetime reservation after pending writes drain.
 * @returns the opened unit; unreadable authoritative data rejects the open.
 */
export async function openOwnedRecords(descriptor: KvUnitDescriptor, root: string, onClose: () => void): Promise<KvUnit> {
  const legacy = await readUnitFile(descriptor, root)
  const marker = legacy === undefined ? undefined : decode(legacy)
  const empty: UnitState = {
    version: descriptor.version,
    global: null,
    tables: new Map(descriptor.tables.map(table => [table, new Map<string, unknown>()])),
  }
  if (!object(marker) || marker.layout !== layout) {
    const cache = await lstat(join(root, descriptor.name)).catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      return undefined
    })
    if (cache) throw malformed(`existing cache tree for '${descriptor.name}' requires explicit migration`)
    const state = legacy === undefined ? empty : parse(legacy, descriptor)
    return new OwnedRecords(descriptor, root, state, undefined, legacy, onClose)
  }
  if (!object(marker.unit) || marker.unit.name !== descriptor.name || typeof marker.unit.version !== 'number'
    || typeof marker.generation !== 'string' || !generationId.test(marker.generation)
    || !(marker.baseVersion === null || typeof marker.baseVersion === 'number')) throw malformed('unit header')
  const version = marker.unit.version
  if (version !== descriptor.version && (!descriptor.compatibleVersions?.includes(version) || version > descriptor.version)) {
    throw new StorageError('version-mismatch', `unit '${descriptor.name}' has incompatible version ${version}`)
  }
  const dir = join(root, `${descriptor.name}.records-${marker.generation}`)
  const generation = { dir, hasBase: marker.baseVersion !== null }
  const base = await readOptional(join(dir, 'base.json'))
  if ((base === undefined) !== (marker.baseVersion === null)) throw malformed('base file disagrees with unit header')
  const state = base === undefined || marker.baseVersion === null ? empty : parse(base, {
    ...descriptor, version: marker.baseVersion, compatibleVersions: [],
  })
  await recoverDelete(generation, descriptor)
  const files = await readdir(dir)
  for (const file of files) {
    if (file === 'global.json') {
      if (!descriptor.hasGlobal) throw malformed('unexpected global slot')
      state.global = decode(await readFile(join(dir, file), 'utf8'))
    } else if (file.endsWith('.json') && file !== 'base.json') {
      const record = decode(await readFile(join(dir, file), 'utf8'))
      if (!object(record) || typeof record.table !== 'string' || typeof record.key !== 'string'
        || filename(record.table, record.key) !== file) throw malformed(file)
      const records = state.tables.get(record.table)
      if (!records) throw malformed(`undeclared table '${record.table}'`)
      if (Object.hasOwn(record, 'value')) records.set(record.key, record.value)
      else if (record.deleted === true) records.delete(record.key)
      else throw malformed(file)
    }
  }
  state.version = version
  const current = version === descriptor.version
  return new OwnedRecords(descriptor, root, state, current ? generation : undefined,
    current ? undefined : serialize(descriptor.name, state), onClose)
}

class OwnedRecords implements KvUnit {
  private closed = false
  private failure?: StorageError
  private writes = Promise.resolve()
  private closing?: Promise<void>

  constructor(
    private readonly descriptor: KvUnitDescriptor,
    private readonly root: string,
    private readonly state: UnitState,
    private generation: Generation | undefined,
    private base: string | undefined,
    private readonly onClose: () => void,
  ) {}

  async loadAll(): Promise<Awaited<ReturnType<KvUnit['loadAll']>>> {
    this.assertOpen()
    await this.writes
    this.assertOpen()
    const tables = Object.fromEntries([...this.state.tables].map(([table, records]) => [table, Object.fromEntries(records)]))
    return { tables, global: this.state.global }
  }

  putRecord(table: string, key: string, value: unknown): Promise<void> {
    return this.write(async () => {
      const records = this.table(table)
      await this.mutate(generation => writeAtomic(join(generation.dir, filename(table, key)), JSON.stringify({ table, key, value })))
      records.set(key, value)
    })
  }

  setGlobal(value: unknown): Promise<void> {
    return this.write(async () => {
      if (!this.descriptor.hasGlobal) throw new Error(`unit '${this.descriptor.name}' has no global slot`)
      await this.mutate(generation => writeAtomic(join(generation.dir, 'global.json'), JSON.stringify(value)))
      this.state.global = value
    })
  }

  deleteRecord(table: string, key: string): Promise<void> {
    return this.deleteRecords(table, [key])
  }

  deleteRecords(table: string, keys: readonly string[]): Promise<void> {
    return this.write(async () => {
      const records = this.table(table)
      const present = [...new Set(keys)].filter(key => records.has(key))
      if (!present.length) return
      await this.mutate(async (generation) => {
        await writeAtomic(join(generation.dir, 'deleting.json'), JSON.stringify({ table, keys: present }))
        await recoverDelete(generation, this.descriptor)
      })
      for (const key of present) records.delete(key)
    })
  }

  close(): Promise<void> {
    this.closed = true
    return this.closing ??= this.writes.then(this.onClose)
  }

  private table(name: string): Map<string, unknown> {
    const records = this.state.tables.get(name)
    if (!records) throw new Error(`unit '${this.descriptor.name}' has no table '${name}'`)
    return records
  }

  private assertOpen(): void {
    if (this.closed) throw new StorageError('closed', `unit '${this.descriptor.name}' is closed`)
    if (this.failure) throw this.failure
  }

  private async write(action: () => Promise<void>): Promise<void> {
    this.assertOpen()
    const next = this.writes.then(() => {
      if (this.failure) throw this.failure
      return action()
    })
    this.writes = next.catch(() => undefined)
    return next
  }

  private async mutate(action: (generation: Generation) => Promise<void>): Promise<void> {
    try {
      if (this.generation) {
        await action(this.generation)
        return
      }
      const id = randomUUID()
      const dir = join(this.root, `${this.descriptor.name}.records-${id}`)
      const generation = { dir, hasBase: this.base !== undefined }
      await mkdir(dir, { mode: 0o700 })
      if (this.base !== undefined) await writeAtomic(join(dir, 'base.json'), this.base)
      await action(generation)
      await fsyncDirectory(this.root)
      const marker = {
        layout, unit: { name: this.descriptor.name, version: this.descriptor.version },
        generation: id, baseVersion: generation.hasBase ? this.state.version : null,
      }
      await writeAtomic(join(this.root, `${this.descriptor.name}.json`), JSON.stringify(marker) + '\n')
      this.generation = generation
      this.base = undefined
    } catch (error) {
      this.failure = new StorageError('unknown-state', `reopen '${this.descriptor.name}' to inspect the last durable mutation`, { cause: error })
      throw this.failure
    }
  }
}
