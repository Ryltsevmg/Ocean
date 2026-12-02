/** Client-side prompt receipts retained until the Host confirms an ordinary submission. */
import { randomUUID } from '@ocean/ocean-util-crypto'
import { createSnapshotStore } from '@ocean/ocean-client-store'
import type { PromptContentPart, SessionRequestId } from '@ocean/ocean-api-session-controller/types'
import type { SessionId } from '@ocean/ocean-session/types'
import { z } from 'zod'
import { clearMatchingConversationDraft, readConversationDraft } from './stores.ts'
import { parseStoredDraft } from './draft.ts'
import type { DraftSnapshot } from './contract/draft-editor.ts'

const pending = z.object({
  requestId: z.string().min(1).transform(id => id as SessionRequestId),
  mode: z.enum(['queue', 'steer']),
  draft: z.string(),
  content: z.array(z.discriminatedUnion('type', [
    z.object({ type: z.literal('text'), text: z.string() }),
    z.object({ type: z.literal('file'), receiptId: z.string().min(1).transform(id => id as Extract<PromptContentPart, { type: 'file' }>['receiptId']) }),
  ])).nonempty(),
})

/** An original request and its editor snapshot. File contents stay with the Host. */
export type SavedPrompt = z.infer<typeof pending>

/** One store for the client document's selected Host. */
export interface PendingPromptStorage {
  readDraft?(sessionId: SessionId): Promise<{ value: string; revision: string | null } | null>
  writeDraft?(sessionId: SessionId, draft: string | null, guard: { revision: string; expected?: string | null }): Promise<void>
  list(sessionId: SessionId): readonly unknown[] | Promise<readonly unknown[]>
  put(sessionId: SessionId, prompt: SavedPrompt): void | Promise<void>
  remove(sessionId: SessionId, requestId: SessionRequestId): void | Promise<void>
}

const prefix = (sessionId: SessionId) => `ocean.pending-prompt.${encodeURIComponent(sessionId)}:`

const browserStorage: PendingPromptStorage = {
  list(sessionId) {
    const start = prefix(sessionId)
    const rows: unknown[] = []
    for (let index = 0; index < localStorage.length; index++) {
      const key = localStorage.key(index)
      if (!key?.startsWith(start)) continue
      const value = localStorage.getItem(key)
      if (value !== null) rows.push(JSON.parse(value))
    }
    return rows
  },
  put(sessionId, prompt) {
    localStorage.setItem(prefix(sessionId) + encodeURIComponent(prompt.requestId), JSON.stringify(prompt))
  },
  remove(sessionId, requestId) {
    localStorage.removeItem(prefix(sessionId) + encodeURIComponent(requestId))
  },
}

/** Per-binding recovery of exact prompt payloads. No restoration dispatches a model request. */
export class PendingPrompts {
  /** Saved submissions currently available to the composer. */
  readonly entries = createSnapshotStore<readonly SavedPrompt[]>([])
  /** Local sends awaiting their receipt or the removal of their saved payload. */
  readonly sending = createSnapshotStore<readonly { requestId: SessionRequestId; transcript: boolean }[]>([])

  /** Initial durable read, awaited before accepting a new submission. */
  readonly ready: Promise<void>
  /** Attempt attached to the current editor's ordinary retry control. */
  editorRequest: SessionRequestId | undefined
  /** Mounted writer for clearing the matching ordinary editor document. */
  resetOrdinaryDraft: (() => void) | undefined
  private revision = 0
  private draftRevision: string | null = null
  private lastDraftWrite: Promise<void> | undefined

  private readonly storage = (window as Window & { oceanDesktop?: { pendingPrompts?: PendingPromptStorage } }).oceanDesktop?.pendingPrompts
    ?? browserStorage

  constructor(
    private readonly sessionId: SessionId,
    private readonly storageError: () => string,
    private readonly currentDraft: () => DraftSnapshot | undefined,
  ) {
    this.ready = this.refresh()
  }

  private async access<T>(operation: () => T | Promise<T>): Promise<T> {
    try { return await operation() } catch (error) {
      throw new Error(this.storageError(), { cause: error })
    }
  }

  /** Whether the current Desktop Host owns new editor documents. */
  get privateEditor(): boolean {
    return this.storage.writeDraft !== undefined
  }

  /** Reload persisted entries after another document changes them.
   * @returns Resolves when the latest entries have been parsed.
   */
  async refresh(): Promise<void> {
    const revision = ++this.revision
    const rows = await this.access(() => this.storage.list(this.sessionId))
    if (this.revision === revision) {
      const prompts = await this.access(() => rows.map((row) => {
        const prompt = pending.parse(row)
        if (parseStoredDraft(JSON.parse(prompt.draft)) === undefined) throw new Error('The saved prompt draft is invalid.')
        return prompt
      }))
      if (this.revision === revision) this.entries.set(prompts)
    }
  }

  /** Restore the private Desktop draft, including an explicitly emptied editor.
   * @returns Semantic draft for the current editor, when recovery has retained one.
   */
  async readEditorDraft(): Promise<DraftSnapshot | undefined> {
    if (this.storage.readDraft === undefined) return undefined
    const saved = await this.access(() => this.storage.readDraft?.(this.sessionId))
    if (this.lastDraftWrite === undefined) this.draftRevision = saved?.revision ?? null
    const entries = this.entries.getSnapshot()
    const blob = saved?.value ?? (entries.length === 1 ? entries[0]?.draft : undefined)
    if (blob === undefined) return undefined
    return this.access(() => {
      const draft = parseStoredDraft(JSON.parse(blob))
      if (draft === undefined) throw new Error('The saved prompt draft is invalid.')
      return draft
    })
  }

  /** Retain a changed editor document independently of prompt acknowledgements.
   * @param draft - Current semantic editor document.
   * @param sending - A submission still owns the editor while its receipt is being saved.
   * @returns Resolves after the private Desktop store has saved the edit.
   */
  async writeEditorDraft(draft: DraftSnapshot, sending = false): Promise<void> {
    if (this.storage.writeDraft === undefined) return
    const empty = !sending && !draft.text && this.entries.getSnapshot().length === 0 && !readConversationDraft(this.sessionId).text
    await this.writeDraft(empty ? null : JSON.stringify(draft), !draft.text)
  }

  private writeDraft(value: string | null, conditional: boolean): Promise<void> {
    const expected = this.draftRevision
    const revision = randomUUID()
    this.draftRevision = revision
    const write = this.access(() => this.storage.writeDraft?.(this.sessionId, value, {
      revision, ...(conditional ? { expected } : {}),
    }))
    this.lastDraftWrite = write
    void write.catch((_error: unknown) => {
      // The editor reports this failure and can retry after storage recovers.
      if (this.lastDraftWrite === write) {
        this.lastDraftWrite = undefined
        this.draftRevision = expected
      }
    })
    return write
  }

  /** Save the complete, ordered payload before sending its first RPC.
   * @param requestId - Original Host idempotency key.
   * @param mode - Original delivery mode.
   * @param content - Serialized text and staged attachment receipts.
   * @param draft - Editor document captured with the submission.
   * @returns Resolves after persistence succeeds.
   */
  async save(requestId: SessionRequestId, mode: SavedPrompt['mode'], content: PromptContentPart[], draft: DraftSnapshot): Promise<void> {
    await this.ready
    const prompt = pending.parse({ requestId, mode, content, draft: JSON.stringify(draft) })
    if (this.privateEditor) {
      const current = JSON.stringify(this.currentDraft() ?? draft)
      if (this.lastDraftWrite !== undefined) await this.lastDraftWrite
      else if (this.draftRevision === null) await this.writeDraft(current, true)
      await this.access(() => {
        clearMatchingConversationDraft(this.sessionId, prompt.draft, this.resetOrdinaryDraft)
        if (current !== prompt.draft) clearMatchingConversationDraft(this.sessionId, current, this.resetOrdinaryDraft)
      })
    }
    await this.access(() => this.storage.put(this.sessionId, prompt))
    this.editorRequest = requestId
    this.revision++
    this.entries.set([...this.entries.getSnapshot().filter(p => p.requestId !== requestId), prompt])
  }

  /** Reserve the local presentation of a saved prompt until its send settles.
   * @param requestId - Original request identity.
   * @param transcript - Whether acknowledgement will place the echo in the transcript.
   * @returns Release the reservation on success or failure.
   */
  beginSend(requestId: SessionRequestId, transcript: boolean): () => void {
    this.sending.set([...this.sending.getSnapshot(), { requestId, transcript }])
    return () => { this.sending.set(this.sending.getSnapshot().filter(entry => entry.requestId !== requestId)) }
  }

  /** Forget an acknowledged or explicitly discarded request.
   * @param requestId - Original Host idempotency key.
   * @returns Resolves after removing the persisted entry.
   */
  async remove(requestId: SessionRequestId): Promise<void> {
    await this.access(() => this.storage.remove(this.sessionId, requestId))
    if (this.editorRequest === requestId) this.editorRequest = undefined
    this.revision++
    this.entries.set(this.entries.getSnapshot().filter(p => p.requestId !== requestId))
  }
}
