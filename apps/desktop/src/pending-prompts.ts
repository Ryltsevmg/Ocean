/** Per-Host recovery of ordinary prompts not yet confirmed by the Desktop renderer. */
import { createHash } from 'node:crypto'
import { readFile, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { writeFileAtomic } from '@ocean/ocean-atomic-write'
import { HarnessError } from '@ocean/ocean-error'
import { z } from 'zod'
import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import { DESKTOP_IPC } from './ipc.ts'
import type { RemoteSecretStorage } from './remote-connection-store.ts'

const identifier = z.string().min(1)
const revision = z.uuid()
const draftWrite = z.strictObject({ revision, expected: revision.nullable().optional() })
const draftHeader = 'draft-v1\n'

const record = z.strictObject({
  requestId: identifier,
  mode: z.enum(['queue', 'steer']),
  draft: z.string(),
  content: z.array(z.discriminatedUnion('type', [
    z.strictObject({ type: z.literal('text'), text: z.string() }),
    z.strictObject({ type: z.literal('file'), receiptId: identifier }),
  ])).nonempty(),
})

const digest = (value: string): string => createHash('sha256').update(value).digest('hex')
const invalid = () => new HarnessError('Invalid saved Desktop prompt.', 'DESKTOP_PROMPT_INVALID')

function identity(value: unknown): string {
  const parsed = identifier.safeParse(value)
  if (!parsed.success) throw invalid()
  return parsed.data
}

function parse(value: unknown) {
  const parsed = record.safeParse(value)
  if (!parsed.success) throw invalid()
  return parsed.data
}

/** One profile directory. Only the main process selects the Host namespace. */
export class DesktopPendingPrompts {
  private pendingWrite = Promise.resolve()

  constructor(
    private readonly userData: string,
    private readonly secrets: RemoteSecretStorage,
    private readonly canEncrypt: () => boolean,
  ) {}

  private mutate(operation: () => Promise<void>): Promise<void> {
    const write = this.pendingWrite.then(operation)
    this.pendingWrite = write.catch((_error: unknown) => { /* The caller receives the failure. Later writes may proceed. */ })
    return write
  }

  private dir(host: string, session: unknown): string {
    return join(this.userData, 'desktop', 'pending-prompts', digest(host), digest(identity(session)))
  }

  private encode(payload: string): Buffer {
    const encrypted = this.canEncrypt()
    try {
      const bytes = encrypted ? this.secrets.encryptString(payload) : Buffer.from(payload)
      return Buffer.concat([Buffer.from([encrypted ? 1 : 0]), bytes])
    } catch (_error) {
      // A platform encryption provider can include the input in its failure.
      throw new HarnessError('Could not protect the saved Desktop prompt.', 'DESKTOP_PROMPT_STORAGE')
    }
  }

  private async read(path: string): Promise<string | undefined> {
    let bytes: Buffer
    try { bytes = await readFile(path) } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
      throw error
    }
    try {
      if (bytes[0] === 0) return bytes.subarray(1).toString('utf8')
      if (bytes[0] === 1) return this.secrets.decryptString(bytes.subarray(1))
    } catch (_error) {
      // Decryption failures can include protected message contents.
    }
    throw invalid()
  }

  private async storedDraft(path: string): Promise<{ value: string; revision: string | null } | null> {
    const saved = await this.read(path)
    if (saved === undefined) return null
    if (!saved.startsWith(draftHeader)) return { value: saved, revision: null }
    const end = saved.indexOf('\n', draftHeader.length)
    const parsed = revision.safeParse(saved.slice(draftHeader.length, end))
    if (end === -1 || !parsed.success) throw invalid()
    return { value: saved.slice(end + 1), revision: parsed.data }
  }

  /** Read the ordinary editor draft for one Host and Session.
   * @param host - Main-process Host namespace.
   * @param session - Renderer Session identifier.
   * @returns Saved draft or null when absent.
   */
  async readDraft(host: string, session: unknown): Promise<{ value: string; revision: string | null } | null> {
    await this.pendingWrite
    return this.storedDraft(join(this.dir(host, session), 'draft'))
  }

  /** Persist an edited draft independently from any later prompt confirmation.
   * @param host - Main-process Host namespace.
   * @param session - Renderer Session identifier.
   * @param draft - Serialized semantic draft, or null to clear it.
   * @param guard - New revision and, for conditional updates, the revision the editor last observed.
   * @returns Resolves after the change is committed.
   */
  async writeDraft(host: string, session: unknown, draft: unknown, guard: unknown): Promise<void> {
    const path = join(this.dir(host, session), 'draft')
    const parsed = draftWrite.safeParse(guard)
    if (!parsed.success || (draft !== null && typeof draft !== 'string')) throw invalid()
    const { revision: next, expected } = parsed.data
    if (draft === null && expected === undefined) throw invalid()
    await this.mutate(async () => {
      if (expected !== undefined && ((await this.storedDraft(path))?.revision ?? null) !== expected) return
      if (draft === null) await rm(path, { force: true })
      else await writeFileAtomic(path, this.encode(draftHeader + next + '\n' + draft), { dirMode: 0o700, mode: 0o600 })
    })
  }

  /** Read the currently recoverable requests for one Session.
   * @param host - Main-process Host namespace.
   * @param session - Renderer Session identifier.
   * @returns Validated request payloads without file bytes.
   */
  async list(host: string, session: unknown): Promise<readonly unknown[]> {
    const dir = this.dir(host, session)
    await this.pendingWrite
    let names: string[]
    try { names = await readdir(dir) } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    }
    const rows = []
    for (const name of names.filter(n => /^[0-9a-f]{64}\.prompt$/u.test(n))) {
      const data = await this.read(join(dir, name))
      if (data === undefined) continue
      let row
      try { row = parse(JSON.parse(data)) } catch (_error) {
        // JSON parser diagnostics can contain the saved message.
        throw invalid()
      }
      if (name !== digest(row.requestId) + '.prompt') throw invalid()
      rows.push(row)
    }
    return rows
  }

  /** Save a text-and-receipts payload before dispatch.
   * @param host - Main-process Host namespace.
   * @param session - Renderer Session identifier.
   * @param value - Validated request fields.
   * @returns Resolves after atomic publication.
   */
  async put(host: string, session: unknown, value: unknown): Promise<void> {
    const dir = this.dir(host, session)
    const row = parse(value)
    const path = join(dir, digest(row.requestId) + '.prompt')
    await this.mutate(() => writeFileAtomic(path, this.encode(JSON.stringify(row)), { dirMode: 0o700, mode: 0o600 }))
  }

  /** Remove exactly one acknowledged or dismissed request.
   * @param host - Main-process Host namespace.
   * @param session - Renderer Session identifier.
   * @param request - Original request ID.
   * @returns Resolves when the request is absent.
   */
  async remove(host: string, session: unknown, request: unknown): Promise<void> {
    const path = join(this.dir(host, session), digest(identity(request)) + '.prompt')
    await this.mutate(() => rm(path, { force: true }))
  }

  /** Forget pending prompts when the last saved route for a machine is removed.
   * @param host - Main-process Host namespace.
   * @returns Resolves after removal of the machine's private prompt directory.
   */
  async forget(host: string): Promise<void> {
    const path = join(this.userData, 'desktop', 'pending-prompts', digest(host))
    await this.mutate(() => rm(path, { recursive: true, force: true }))
  }
}

/** Register only per-sender prompt operations.
 * @param ipc - Desktop main-process command registry.
 * @param store - Profile-owned store.
 * @param hostOf - Verify the main frame and identify its attached Host.
 */
export function installPendingPromptIpc(
  ipc: Pick<IpcMain, 'handle'>, store: DesktopPendingPrompts, hostOf: (event: IpcMainInvokeEvent) => string,
): void {
  ipc.handle(DESKTOP_IPC.pendingPromptDraftRead, (e, session: unknown) => store.readDraft(hostOf(e), session))
  ipc.handle(DESKTOP_IPC.pendingPromptDraftWrite, (e, session: unknown, draft: unknown, guard: unknown) =>
    store.writeDraft(hostOf(e), session, draft, guard))
  ipc.handle(DESKTOP_IPC.pendingPromptList, (e, session: unknown) => store.list(hostOf(e), session))
  ipc.handle(DESKTOP_IPC.pendingPromptPut, (e, session: unknown, prompt: unknown) => store.put(hostOf(e), session, prompt))
  ipc.handle(DESKTOP_IPC.pendingPromptRemove, (e, session: unknown, id: unknown) => store.remove(hostOf(e), session, id))
}
