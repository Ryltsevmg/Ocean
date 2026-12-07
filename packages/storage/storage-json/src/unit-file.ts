/**
 * Read unit files and detect an interrupted or damaged generation pointer.
 * @module @ocean/ocean-storage-json/src/unit-file
 */

import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { StorageError } from '@ocean/ocean-storage'
import type { KvUnitDescriptor } from '@ocean/ocean-storage'

/** Filename-safe identifier of an owned generation. */
export const generationId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/

/**
 * Read a document, propagating all failures except a missing file.
 * @param path - Document path.
 * @returns its content or undefined when absent.
 */
export async function readOptional(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    return undefined
  }
}

/**
 * Read the unit document. A missing pointer beside a generation requires recovery.
 * @param descriptor - Identity of the unit.
 * @param root - Backend root containing the pointer and generations.
 * @returns saved document or undefined for a new unit.
 */
export async function readUnitFile(descriptor: KvUnitDescriptor, root: string): Promise<string | undefined> {
  const text = await readOptional(join(root, `${descriptor.name}.json`))
  if (text === undefined) {
    const prefix = `${descriptor.name}.records-`
    const entries = await readdir(root)
    if (entries.some(name => name.startsWith(prefix) && generationId.test(name.slice(prefix.length)))) {
      throw new StorageError('malformed-medium', `generation without a unit file for '${descriptor.name}'`)
    }
  }
  return text
}
