/** Device-local LIFO stack of composer drafts. */
import type { DraftAttachmentId } from './contract/input.ts'
import type { DraftSnapshot } from './contract/draft-editor.ts'

/** One stashed composer document and the browser-owned attachment ids it held. */
export interface StashedDraft {
  /** Complete editable document: text, chips, quotes, and command. */
  readonly snapshot: DraftSnapshot
  /** Attachments retained by the browser while their ids remain valid. */
  readonly attachments: readonly DraftAttachmentId[]
}

/** Maximum retained drafts; the oldest entry is evicted. */
export const STASH_LIMIT = 100

const STASH_KEY = 'ocean.prompt-stash.v1'

/**
 * Read the stash stack, newest last.
 * @param storage - browser storage, or undefined outside a document.
 * @returns valid entries in stored order.
 */
export function readStash(storage: Pick<Storage, 'getItem'> | undefined): StashedDraft[] {
  const raw = storage?.getItem(STASH_KEY)
  if (raw === undefined || raw === null || raw === '') return []
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter((entry): entry is StashedDraft => {
      if (entry === null || typeof entry !== 'object') return false
      const candidate = entry as { snapshot?: unknown; attachments?: unknown }
      return candidate.snapshot !== null && typeof candidate.snapshot === 'object'
        && Array.isArray(candidate.attachments)
    })
  } catch {
    return []
  }
}

/**
 * Persist the stash stack.
 * @param storage - browser storage, or undefined outside a document.
 * @param entries - entries in oldest-to-newest order.
 */
export function writeStash(storage: Pick<Storage, 'setItem'> | undefined, entries: readonly StashedDraft[]): void {
  storage?.setItem(STASH_KEY, JSON.stringify(entries))
}

/**
 * Push one draft and evict beyond the cap.
 * @param entries - current oldest-to-newest stack.
 * @param entry - draft to append as newest.
 * @returns a new stack.
 */
export function pushStash(entries: readonly StashedDraft[], entry: StashedDraft): StashedDraft[] {
  return [...entries, entry].slice(-STASH_LIMIT)
}
