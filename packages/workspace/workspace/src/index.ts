/**
 * Workspace entity registry (`ctx.workspaceRegistry`): durable workspace records,
 * stable registry order, and header-validated session membership over the
 * domain data form.
 * @module @ocean/ocean-workspace
 */

import { randomUUID } from 'node:crypto'
import { mkdir, stat } from 'node:fs/promises'
import { Context, Service } from '@deepseek-ai/cordis'
import { SessionId, type SessionHeader } from '@ocean/ocean-session'
import type {} from '@ocean/ocean-session-persistence'
import { DomainError, type Domain, type DomainGlobal, type KvTable } from '@ocean/ocean-storage-domain'
import { WorkspaceEntity } from './entity.ts'
import type { WorkspaceEntityHost } from './entity.ts'

export { WorkspaceMoveInvalidError } from './entity.ts'
import { defaultWorkspaceTitle, fullyQualifiedWorkspacePath, realpathNormalize } from './paths.ts'
import { knowledgeRecord, workspaceDomainSpec, workspacePresetDomainSpec, workspaceTeamDomainSpec, workspaceTeamRecord } from './spec.ts'
import type { WorkspaceDomainState, WorkspacePresetRecord, WorkspaceRecord } from './spec.ts'
import type { SessionActivity, Workspace, WorkspaceId as WorkspaceIdBrand, WorkspaceKnowledge, WorkspaceKnowledgeEntry, WorkspaceKnowledgeInput, WorkspaceTeamPolicy, WorkspaceTeamRevision, WorkspaceTeamSettings } from './types.ts'

export type {
  SessionActivity, SessionActivityItem, SessionActivityKind, SessionActivityKindMap, Workspace,
} from './types.ts'
export { workspaceDomainState, workspaceRecord, workspaceDomainSpec } from './spec.ts'
export type { WorkspaceDomainState, WorkspaceRecord } from './spec.ts'
export type { WorkspacePresetRecord } from './spec.ts'
export { realpathNormalize } from './paths.ts'

/** Identifies one workspace record (see `src/types.ts` for the brand rationale). */
export type WorkspaceId = WorkspaceIdBrand

/**
 * Brand a string as a {@link WorkspaceId}.
 * @param id - Raw workspace id string.
 * @returns the same string, branded at compile time.
 */
export function WorkspaceId(id: string): WorkspaceId {
  return id as WorkspaceId
}

/**
 * An archiveSession or pinSession request named a session neither live nor in
 * session persistence — a definite miss only; storage faults propagate as
 * themselves.
 */
export class WorkspaceUnknownSessionError extends Error {
  /**
   * @param sessionId - The unknown session id.
   * @param verb - The registry operation that named the session.
   */
  constructor(readonly sessionId: SessionId, verb: 'archive' | 'pin') {
    super(`cannot ${verb} session '${sessionId}': live sessions and session persistence hold no such session`)
    this.name = 'WorkspaceUnknownSessionError'
  }
}

/**
 * An archiveSession request named a session that at least one
 * `workspace/session-activity` listener reported active. Nothing was written;
 * `activity` names what must stop before the session can be archived.
 */
export class WorkspaceActiveSessionError extends Error {
  /**
   * @param sessionId - The active session id.
   * @param activity - The reported activity, in listener order.
   */
  constructor(readonly sessionId: SessionId, readonly activity: readonly SessionActivity[]) {
    super(`cannot archive session '${sessionId}': the session is active (${activity.map(entry => entry.kind).join(', ')})`)
    this.name = 'WorkspaceActiveSessionError'
  }
}

/** A pinSession request named a session currently in the archive set; pinning and archival are mutually exclusive. */
export class WorkspaceArchivedSessionPinError extends Error {
  /**
   * @param sessionId - The archived session id.
   */
  constructor(readonly sessionId: SessionId) {
    super(`cannot pin session '${sessionId}': the session is archived`)
    this.name = 'WorkspaceArchivedSessionPinError'
  }
}

/** A workspace reorder named a source or anchor absent from the durable registry order. */
export class WorkspaceOrderInvalidError extends Error {
  /**
   * @param workspaceId - Missing source or anchor id.
   */
  constructor(readonly workspaceId: WorkspaceId) {
    super(`cannot reorder unknown workspace '${workspaceId}'`)
    this.name = 'WorkspaceOrderInvalidError'
  }
}

/** An explicit Workspace rename requested a title already in use. */
export class WorkspaceTitleConflictError extends Error {
  /** @param title - Requested title held by a different Workspace. */
  constructor(readonly title: string) {
    super(`Workspace name '${title}' is already in use`)
    this.name = 'WorkspaceTitleConflictError'
  }
}

/** An editor tried to overwrite a newer project team policy. */
export class WorkspaceTeamConflictError extends Error {}

/** Team settings failed structural validation before the write. */
export class WorkspaceTeamValidationError extends Error {}

/** A project-preset write named a workspace that is not registered; nothing was written. */
export class WorkspacePresetTargetError extends Error {
  /** @param workspaceId - The unregistered workspace the operation named. */
  constructor(readonly workspaceId: WorkspaceId) {
    super(`cannot change the project preset of workspace '${workspaceId}': no registered workspace carries this id`)
    this.name = 'WorkspacePresetTargetError'
  }
}

/** The session an archive request is about to write into the archive set. */
export interface SessionActivityRequest {
  readonly sessionId: SessionId
}

/** Caller choices for {@link WorkspaceRegistry.archiveSession}. */
export interface ArchiveSessionOptions {
  /**
   * Ask the composed providers to stop the session's running work instead of
   * refusing the archive because of it. The archive is written first, then
   * the stops are requested; running work is never awaited to settlement, and
   * a provider failure is logged without undoing the archive.
   */
  readonly stopActivity?: boolean
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    workspaceRegistry: WorkspaceRegistry
  }

  interface Events {
    /**
     * The registry loaded a newer committed snapshot from another Host.
     * @mode emit
     */
    'workspace/reloaded'(): void
    /**
     * Ask the composed providers what still runs for a session before it is
     * archived. A listener prepends its own {@link SessionActivity} entries to
     * the result of `next()`; the registry's innermost callback returns an
     * empty list, so a composition without providers archives freely. Any
     * non-empty result refuses the archive without a write.
     * @param request - the session about to be archived.
     * @param next - delegate to the remaining providers.
     * @mode waterfall
     */
    'workspace/session-activity'(
      request: SessionActivityRequest,
      next: () => Promise<readonly SessionActivity[]>,
    ): Promise<readonly SessionActivity[]>
    /**
     * Stop a session's running work because the caller archived it with
     * `stopActivity`; the archive set is durable when this dispatches. Each
     * provider stops its own families — cancelling a turn, its subagent
     * descendants, owned jobs, or active schedules — through the same cancel
     * paths the user's own stop actions use, so the session log ends every
     * open turn regularly and a later unarchive can continue the
     * conversation. Listeners issue their stop requests without waiting for
     * running work to settle; a listener may await its own durability
     * barrier. A rejection is logged by the registry and does not undo the
     * archive.
     * @param request - the session being archived.
     * @mode parallel
     */
    'workspace/session-stop'(request: SessionActivityRequest): Promise<void> | void
    /**
     * Admit optional follow-up work after durable archival and any stop requests.
     * Dispatched after the writer guard is released. A listener may write Workspace
     * records. Archive and restore requests for this Session wait for its listeners,
     * so a listener must defer those requests and any unbounded work until it returns.
     * Listener failures are logged and the archive remains durable.
     * @param request - newly archived Session; repeated archive requests do not dispatch.
     * @mode parallel
     */
    'workspace/session-archived'(request: SessionActivityRequest): Promise<void> | void
    /**
     * Cancel or settle archive follow-up work before making a Session available again.
     * A rejection retains the archived state.
     * @param request - Session about to leave the archive set.
     * @mode parallel
     */
    'workspace/session-unarchiving'(request: SessionActivityRequest): Promise<void> | void
  }
}

interface BootstrapGroup {
  readonly path: string
  readonly headers: SessionHeader[]
  readonly newestAt: number
}

const sameIds = (left: readonly WorkspaceId[], right: readonly WorkspaceId[]): boolean =>
  left.length === right.length && left.every((id, index) => id === right[index])

const compareHeaders = (left: SessionHeader, right: SessionHeader): number =>
  right.createdAt - left.createdAt || String(left.id).localeCompare(String(right.id))

/**
 * Durable workspace registry. Startup waits for `sessionPersistence`, builds
 * one canonical-cwd header index, and completes the one-time history
 * bootstrap before the service becomes active. The persistence dependency is
 * mandatory so an unavailable peer can never be mistaken for an empty
 * history and commit the initialized marker.
 */
export class WorkspaceRegistry extends Service {
  static inject = ['storageDomain', 'sessionPersistence']

  private domain?: Domain<typeof workspaceDomainSpec>
  private teamDomain?: Domain<typeof workspaceTeamDomainSpec>
  private presetDomain?: Domain<typeof workspacePresetDomainSpec>
  private table?: KvTable<WorkspaceId, WorkspaceRecord>
  private presetTable?: KvTable<WorkspaceId, WorkspacePresetRecord>
  private global?: DomainGlobal<WorkspaceDomainState>
  private state?: WorkspaceDomainState
  private readonly entities = new Map<WorkspaceId, WorkspaceEntity>()
  private readonly headers = new Map<SessionId, SessionHeader>()
  private readonly sessionPaths = new Map<SessionId, string>()
  private readonly missingSessionPaths = new Set<SessionId>()
  private readonly invalidSessionPaths = new Map<SessionId, string>()
  private readonly archiveTransitions = new Map<SessionId, Promise<void>>()
  private operationTail: Promise<void> = Promise.resolve()
  private closing = false
  private importPending = false

  private readonly host: WorkspaceEntityHost = {
    table: () => this.requireTable(),
    write: operation => this.enqueueOperation(operation),
    candidateMatches: (id, path) => this.sessionPaths.get(id) === path || this.missingSessionPaths.has(id),
    readSessionHeader: id => this.readSessionHeader(id),
    rememberSessionPath: (id, path) => {
      this.sessionPaths.set(id, path)
      this.missingSessionPaths.delete(id)
      this.invalidSessionPaths.delete(id)
    },
  }

  constructor(ctx: Context) {
    super(ctx, 'workspaceRegistry')
  }

  /** Open the registry domains, finish bootstrap when required, and rebuild the ordered cache. */
  protected async [Service.init](): Promise<void> {
    const domain = await this.ctx.storageDomain.open(workspaceDomainSpec)
    let presetDomain: Domain<typeof workspacePresetDomainSpec> | undefined
    let teamDomain: Domain<typeof workspaceTeamDomainSpec>
    try {
      presetDomain = await this.ctx.storageDomain.open(workspacePresetDomainSpec)
      teamDomain = await this.ctx.storageDomain.open(workspaceTeamDomainSpec)
    } catch (error) {
      await presetDomain?.close()
      await domain.close()
      throw error
    }
    this.domain = domain
    this.presetDomain = presetDomain
    this.teamDomain = teamDomain
    this.ctx.effect(() => async () => {
      this.closing = true
      await Promise.all(this.archiveTransitions.values())
      await this.operationTail
      await teamDomain.close()
      await presetDomain.close()
      await domain.close()
    }, 'workspace.domainClose')
    this.table = domain.table('workspaces')
    this.presetTable = presetDomain.table('presets')
    this.global = domain.global

    const initialized = domain.withWriterLock(async () => {
      this.state = domain.global.get()
      await this.recoverPendingMutation()
      this.validateStoredState(this.state)
      if (!this.state.initialized) {
        const headers = await this.listStoredHeaders()
        await this.replaceHeaderIndex(headers)
        await this.bootstrap(headers)
      } else if (this.requireTable().size > 0) {
        await this.replaceHeaderIndex(await this.listStoredHeaders())
      }
      await this.indexLiveSessions()
      this.validateStoredState(this.requireState())
      this.rebuildEntities()
      this.reportFilteredCandidates()
    })
    this.operationTail = initialized.then(() => {}, () => {})
    await initialized
  }

  /**
   * Create or reuse a workspace for an existing directory. The fully qualified
   * path is canonicalized through `fs.realpath`; a relative, nonexistent, or
   * non-directory path rejects. Repeated calls for the same canonical path
   * return the existing entity without changing its title.
   * A newly created workspace is prepended to the durable registry order.
   * Different canonical paths may share a display title.
   * @param path - Existing directory to own, in a fully qualified path spelling.
   * @param title - Display title used only when a new record is created.
   * @returns the existing or newly durable workspace.
   */
  // TODO: `title` lost its last production caller when the gateway's
  // create-by-name branch was deleted;
  // drop the parameter with its @param clause and the `create(path, title?)`
  // lines in this package's README pair.
  async create(path: string, title?: string): Promise<Workspace> {
    return (await this.createOrReuse(path, title)).workspace
  }

  /**
   * Register a directory and report whether this operation created its canonical record.
   * @param path - Fully qualified path to an existing directory.
   * @param title - Title for a newly registered directory. Omission uses its basename.
   * @returns The durable workspace and whether this writer created it.
   */
  async createOrReuse(path: string, title?: string): Promise<{ workspace: Workspace; created: boolean }> {
    const canonical = await realpathNormalize(path)
    if (!(await stat(canonical)).isDirectory()) {
      throw new Error(`cannot create a workspace at '${canonical}': path is not a directory`)
    }
    return await this.enqueueOperation(() => this.createCanonical(canonical, title))
  }

  /**
   * Initialize the default Workspace only while both the registry and Session
   * history are empty. Repeated requests reuse its durable identity; deleting
   * that registration permanently disables automatic creation.
   * @param resolveDirectory - resolve the absolute directory; called only for
   * eligible creation, inside the registry mutation queue. Missing directories
   * are created recursively before registration, and the initial title is the
   * requested directory's own final segment — not the canonical one, so a
   * symlink at that path does not retitle the Workspace after its target.
   * After resolution, caller cancellation does not roll back creation or registration.
   * @returns the initialized Workspace, or undefined when automatic creation is ineligible.
   */
  initializeDefault(resolveDirectory: () => Promise<string>): Promise<Workspace | undefined> {
    return this.enqueueOperation(async () => {
      const state = this.requireState()
      if (state.defaultWorkspaceId !== undefined) return this.entities.get(state.defaultWorkspaceId)
      const sessions = this.ctx.get('sessions')
      if (sessions === undefined) throw new Error('default Workspace initialization requires the Session store')
      if (state.workspaceIds.length > 0 || state.archivedSessionIds.length > 0
        || sessions.list().length > 0 || (await this.listStoredHeaders()).length > 0) return undefined

      const path = await resolveDirectory()
      if (!fullyQualifiedWorkspacePath(path)) throw new TypeError(`Workspace path is not fully qualified: '${path}'`)
      await mkdir(path, { recursive: true })
      const canonical = await realpathNormalize(path)
      // A Session can start outside the registry queue while directory preparation awaits I/O.
      if ((await this.listStoredHeaders()).length > 0 || sessions.list().length > 0) return undefined
      return (await this.createCanonical(canonical, defaultWorkspaceTitle(path), true)).workspace
    })
  }

  /**
   * Look up a workspace by id.
   * @param id - Workspace id.
   * @returns the workspace, or `undefined` when unknown.
   */
  get(id: WorkspaceId): Workspace | undefined {
    return this.entities.get(id)
  }

  /**
   * Import the latest committed records and sets before an asynchronous lookup or feed opening.
   * @returns Resolution after the local cache reflects one committed registry snapshot.
   */
  refresh(): Promise<void> {
    return this.enqueueOperation(() => Promise.resolve())
  }

  /**
   * Synchronous workspace projection in durable registry order. Every
   * entity's `sessionIds` getter is already filtered by the startup/live
   * canonical-cwd header index; this method performs no persistence reads.
   * @returns a fresh ordered array of workspace entities.
   */
  list(): Workspace[] {
    return this.requireState().workspaceIds.map((id) => {
      const entity = this.entities.get(id)
      if (entity === undefined) {
        throw new Error(`workspace registry order references missing workspace '${id}'`)
      }
      return entity
    })
  }

  /**
   * Delete one workspace registration while retaining its directory and every
   * session log. The durable order is updated before the table deletion; a
   * failed table write restores the prior order and keeps the entity
   * published. Unknown ids are an idempotent no-op for domain callers.
   * @param id - Workspace registration to remove.
   * @returns `true` when a record was deleted, `false` when it was unknown.
   */
  delete(id: WorkspaceId): Promise<boolean> {
    return this.enqueueOperation(() => this.deleteKnown(id))
  }

  /**
   * Rename a Workspace to an unused title under the same guard as creation and record writes.
   * @param id - Workspace to rename.
   * @param title - Requested title.
   * @returns The updated Workspace, or undefined if it was deleted.
   */
  rename(id: WorkspaceId, title: string): Promise<Workspace | undefined> {
    return this.enqueueOperation(async () => {
      const workspace = this.entities.get(id)
      if (workspace === undefined || workspace.title === title) return workspace
      if (this.list().some(candidate => candidate.id !== id && candidate.title === title)) {
        throw new WorkspaceTitleConflictError(title)
      }
      await workspace.setTitleWhileLocked(title)
      return workspace
    })
  }

  /**
   * Move one workspace within the durable display order, DOM-insertBefore-like.
   * With an anchor it lands before that workspace; without one it appends.
   * @param id - Workspace to move.
   * @param beforeId - Workspace anchor; omitted appends.
   * @returns the complete committed workspace order.
   */
  insertBefore(id: WorkspaceId, beforeId?: WorkspaceId): Promise<readonly WorkspaceId[]> {
    return this.enqueueOperation(async () => {
      const state = this.requireState()
      if (!state.workspaceIds.includes(id)) throw new WorkspaceOrderInvalidError(id)
      if (beforeId !== undefined && !state.workspaceIds.includes(beforeId)) {
        throw new WorkspaceOrderInvalidError(beforeId)
      }
      if (beforeId === id) return state.workspaceIds
      const without = state.workspaceIds.filter(workspaceId => workspaceId !== id)
      const at = beforeId === undefined ? without.length : without.indexOf(beforeId)
      const workspaceIds = [...without.slice(0, at), id, ...without.slice(at)]
      if (sameIds(workspaceIds, state.workspaceIds)) return state.workspaceIds
      await this.setState({ ...state, workspaceIds })
      return workspaceIds
    })
  }

  /**
   * The project default agent preset stored for one registered workspace.
   * Synchronous read of the last imported committed state, like {@link get}.
   * The global default is not consulted; resolving explicit, project, and
   * global defaults is the caller's decision.
   * @param id - Workspace id; an empty id rejects.
   * @returns the stored preset reference, or `undefined` when the workspace
   * is unknown or carries no project default.
   */
  getDefaultAgentPreset(id: WorkspaceId): string | undefined {
    this.requirePresetId(id)
    if (this.entities.get(id) === undefined) return undefined
    return this.requirePresetTable().get(id)?.defaultAgentPreset
  }

  /**
   * Store one registered workspace's project default agent preset durably,
   * through the registry's guarded write: the workspace writer lock is held
   * across the preset-unit write, so no create, delete, or rename interleaves.
   * The reference is stored as given; validating it against the preset
   * catalog belongs to consumers. An unregistered workspace rejects without
   * writing; storing the already-stored value resolves without writing.
   * @param id - Workspace id; an empty id rejects.
   * @param preset - Agent preset reference; an empty string rejects.
   * @returns resolution after durability.
   */
  setDefaultAgentPreset(id: WorkspaceId, preset: string): Promise<void> {
    return this.enqueueOperation(() => {
      this.requirePresetId(id)
      if (preset === '') throw new TypeError('workspace project default preset must be a non-empty string')
      return this.writePreset(async () => {
        if (this.entities.get(id) === undefined) throw new WorkspacePresetTargetError(id)
        if (this.requirePresetTable().get(id)?.defaultAgentPreset === preset) return
        await this.requirePresetTable().put(id, { defaultAgentPreset: preset })
      })
    })
  }

  /**
   * Remove one registered workspace's project default agent preset durably,
   * through the same guarded write as {@link setDefaultAgentPreset}. An
   * unregistered workspace rejects without writing; clearing a workspace
   * without a stored preset resolves without writing.
   * @param id - Workspace id; an empty id rejects.
   * @returns resolution after durability.
   */
  clearDefaultAgentPreset(id: WorkspaceId): Promise<void> {
    return this.enqueueOperation(() => {
      this.requirePresetId(id)
      return this.writePreset(async () => {
        if (this.entities.get(id) === undefined) throw new WorkspacePresetTargetError(id)
        await this.requirePresetTable().delete(id)
      })
    })
  }

  /**
   * Read the last committed team policy of a registered project.
   * @param id - Workspace identity.
   * @returns the configured policy, or undefined for an unknown or unconfigured project.
   */
  getTeamSettings(id: WorkspaceId): WorkspaceTeamSettings | undefined {
    this.requirePresetId(id)
    if (!this.entities.has(id)) return undefined
    return this.requireTeamDomain().table('teams').get(id)
  }

  /**
   * Replace a project team policy only if the editor still holds the current revision.
   * @param id - Workspace identity.
   * @param expectedRevision - revision read by the editor, or null for initial configuration.
   * @param policy - explicit role allowance and parallelism, or null to remove the override.
   * @returns the resulting settings or null after removal.
   */
  setTeamSettings(
    id: WorkspaceId,
    expectedRevision: WorkspaceTeamRevision | null,
    policy: WorkspaceTeamPolicy | null,
  ): Promise<WorkspaceTeamSettings | null> {
    this.requirePresetId(id)
    return this.enqueueOperation(async () => {
      if (!this.entities.has(id)) throw new WorkspacePresetTargetError(id)
      const domain = this.requireTeamDomain()
      return domain.withWriterLock(async () => {
        const table = domain.table('teams')
        if ((table.get(id)?.revision ?? null) !== expectedRevision) {
          throw new WorkspaceTeamConflictError('team settings changed; reload the project before saving')
        }
        if (policy === null) {
          await table.delete(id)
          return null
        }
        const parsed = workspaceTeamRecord.safeParse({ ...policy, revision: randomUUID() })
        if (!parsed.success) throw new WorkspaceTeamValidationError('invalid project team settings', { cause: parsed.error })
        await table.put(id, parsed.data)
        return parsed.data
      })
    })
  }

  /**
   * Read owner-confirmed notes.
   * @param id - Workspace identity.
   * @returns Committed collection if the project still exists and has been edited.
   */
  getKnowledge(id: WorkspaceId): WorkspaceKnowledge | undefined {
    this.requirePresetId(id)
    return this.entities.has(id) ? this.requireTeamDomain().table('knowledge').get(id) : undefined
  }

  /**
   * Resolve notes for a directly attached, reserved coordinator only.
   * @param sessionId - Current Session identity.
   * @param cwd - Current Session working directory.
   * @returns Latest notes, including an explicit empty list after deletion, or undefined without a matching collection.
   */
  chatKnowledge(sessionId: SessionId, cwd: string): readonly WorkspaceKnowledgeEntry[] | undefined {
    const chats = this.requireTeamDomain().table('chats')
    for (const [id, project] of this.entities) {
      if (project.path === cwd && chats.get(id) === sessionId && project.sessionIds.includes(sessionId)) {
        return this.getKnowledge(id)?.entries
      }
    }
    return undefined
  }

  /**
   * Change one note without accepting client timestamps or rewriting other notes.
   * @param id - Workspace identity.
   * @param expectedRevision - Last observed revision, null before the first write.
   * @param index - Position in that revision, or the collection length to append.
   * @param input - Owner-confirmed fields, or null to delete.
   * @returns The committed collection, retaining a revision even when empty.
   */
  changeKnowledge(
    id: WorkspaceId,
    expectedRevision: WorkspaceTeamRevision | null,
    index: number,
    input: WorkspaceKnowledgeInput | null,
  ): Promise<WorkspaceKnowledge> {
    this.requirePresetId(id)
    return this.enqueueOperation(async () => {
      if (!this.entities.has(id)) throw new WorkspacePresetTargetError(id)
      const domain = this.requireTeamDomain()
      return domain.withWriterLock(async () => {
        const table = domain.table('knowledge')
        const current = table.get(id)
        if ((current?.revision ?? null) !== expectedRevision) {
          throw new WorkspaceTeamConflictError('project knowledge changed; reload before saving')
        }
        const entries = [...(current?.entries ?? [])]
        if (!Number.isInteger(index) || index < 0 || index > entries.length || (input === null && index === entries.length)) {
          throw new WorkspaceTeamValidationError('invalid project knowledge')
        }
        if (input === null) entries.splice(index, 1)
        else entries[index] = { ...input, confirmedAt: new Date().toISOString() }
        const result = knowledgeRecord.safeParse({ revision: randomUUID(), entries })
        if (!result.success) throw new WorkspaceTeamValidationError('invalid project knowledge')
        await table.put(id, result.data)
        return result.data
      })
    })
  }

  /**
   * Check actual reservations before reusing a blank Session or changing its preset.
   * @param sessionId - Candidate Session.
   * @returns Whether a current project owns the coordinator reservation.
   */
  isTeamChat(sessionId: SessionId): boolean {
    const chats = this.requireTeamDomain().table('chats')
    for (const id of this.entities.keys()) if (chats.get(id) === sessionId) return true
    return false
  }

  /**
   * Reserve the coordinator identity before creating its Session. A retry after
   * an interrupted creation uses the same identity, even after a Host restart.
   * @param id - Owning Workspace.
   * @returns The project's only reserved Team chat id.
   */
  reserveTeamChat(id: WorkspaceId): Promise<SessionId> {
    this.requirePresetId(id)
    return this.enqueueOperation(async () => {
      if (!this.entities.has(id)) throw new WorkspacePresetTargetError(id)
      const domain = this.requireTeamDomain()
      return domain.withWriterLock(async () => {
        const chats = domain.table('chats')
        const existing = chats.get(id)
        if (existing) return existing
        const sessionId = SessionId(`session-team-${randomUUID()}`)
        await chats.put(id, sessionId)
        return sessionId
      })
    })
  }

  private requireTeamDomain(): Domain<typeof workspaceTeamDomainSpec> {
    /* v8 ignore next -- The registry publishes its workspace entities only after opening all three domains. */
    if (!this.teamDomain) throw new Error('workspace registry is not started yet')
    return this.teamDomain
  }

  /** An empty workspace id names no record; reject it before any read or write. */
  private requirePresetId(id: WorkspaceId): void {
    if (id === '') throw new TypeError('workspace id must be a non-empty string')
  }

  /**
   * Run one preset-unit operation under its own writer lock while the
   * workspace guard from `enqueueOperation` is held: the imported committed
   * workspace state decides existence, and cooperating writers of the preset
   * unit serialize behind the same lock order (workspace, then preset).
   */
  private writePreset<T>(operation: () => Promise<T>): Promise<T> {
    const presetDomain = this.presetDomain
    /* v8 ignore next -- Service.init assigns presetDomain before any consumer can hold this
       registry, and enqueueOperation already rejects unstarted registries. */
    if (presetDomain === undefined) throw new Error('workspace registry is not started yet')
    return presetDomain.withWriterLock(operation)
  }

  /**
   * The registry-global archive set: sessions hidden from every grouping
   * surface. Archiving never touches workspace accounting — an archived
   * session keeps its `sessionIds` slot so unarchiving restores its position.
   * @returns the archived session ids in archive order.
   */
  get archivedSessionIds(): readonly SessionId[] {
    return this.requireState().archivedSessionIds
  }

  /**
   * Archive one session durably. The session must exist (live or in session
   * persistence); its workspace accounting — or lack of one — is irrelevant.
   * Without `stopActivity` the session must also be inactive: the
   * `workspace/session-activity` waterfall is asked once, and any reported
   * activity rejects with {@link WorkspaceActiveSessionError} before anything
   * is written. With `stopActivity` the archive is written without an
   * activity check, and the `workspace/session-stop` providers are then asked
   * to stop the session's work: the durable archive set is what a provider's
   * `agent/pre-step` gate reads, so every wake the stops induce is already
   * blocked. Archiving drops the session's pin in the same durable write
   * (pinning and archival are mutually exclusive). An already archived id
   * resolves without writing, asking, or stopping.
   * @param sessionId - The session to archive.
   * @param options - Whether running work is stopped instead of refusing.
   * @returns resolution after durability, any stop requests, and follow-up admission.
   */
  archiveSession(sessionId: SessionId, options: ArchiveSessionOptions = {}): Promise<void> {
    return this.enqueueArchiveTransition(sessionId, async () => {
      const archived = await this.enqueueOperation(async () => {
        if (this.requireState().archivedSessionIds.includes(sessionId)) return false
        if (!(await this.sessionKnown(sessionId))) {
          throw new WorkspaceUnknownSessionError(sessionId, 'archive')
        }
        if (options.stopActivity !== true) {
          const activity = await this.ctx.waterfall(
            'workspace/session-activity', { sessionId }, () => Promise.resolve([]),
          )
          if (activity.length > 0) throw new WorkspaceActiveSessionError(sessionId, activity)
        }
        const state = this.requireState()
        await this.setState({
          ...state,
          archivedSessionIds: [...state.archivedSessionIds, sessionId],
          pinnedSessionIds: state.pinnedSessionIds.filter(id => id !== sessionId),
        })
        if (options.stopActivity === true) await this.stopSessionActivity(sessionId)
        return true
      }, true)
      if (!archived) return
      try {
        await this.ctx.parallel('workspace/session-archived', { sessionId })
      } catch (error) {
        this.ctx.logger.warn('Session archived, but archive follow-up admission failed: %s', error)
      }
    })
  }

  /**
   * Unarchive one session durably by dropping it from the registry-global
   * archive set; the accounting slot was never touched, so the session
   * returns to its recorded position. Unarchiving runs no session-existence
   * check because removing an id cannot introduce an unknown one, so an
   * entry whose session is gone still resolves. An id that is not archived
   * resolves without writing.
   * @param sessionId - The session to unarchive.
   * @returns resolution after durability.
   */
  unarchiveSession(sessionId: SessionId): Promise<void> {
    return this.enqueueArchiveTransition(sessionId, () => this.enqueueOperation(async () => {
      const state = this.requireState()
      if (!state.archivedSessionIds.includes(sessionId)) return
      await this.ctx.parallel('workspace/session-unarchiving', { sessionId })
      await this.setState({
        ...state,
        archivedSessionIds: state.archivedSessionIds.filter(id => id !== sessionId),
      })
    }, true))
  }

  /**
   * The registry-global pin set: sessions surfaced ahead of every unpinned
   * session on grouping surfaces. Pinning never touches workspace accounting.
   * @returns Session ids in pin order (most recently pinned first).
   */
  get pinnedSessionIds(): readonly SessionId[] {
    return this.requireState().pinnedSessionIds
  }

  /**
   * Pin one session durably, prepending it to the registry-global pin set.
   * The session must exist (live or in session persistence) and must not be
   * archived. An already pinned id resolves without writing or reordering.
   * @param sessionId - The session to pin.
   * @returns resolution after durability.
   */
  pinSession(sessionId: SessionId): Promise<void> {
    return this.enqueueOperation(async () => {
      // The chain slot serializes against every other registry write, so this
      // check-then-write pair cannot interleave with another pin or archive.
      if (this.requireState().pinnedSessionIds.includes(sessionId)) return
      if (this.requireState().archivedSessionIds.includes(sessionId)) {
        throw new WorkspaceArchivedSessionPinError(sessionId)
      }
      if (!(await this.sessionKnown(sessionId))) {
        throw new WorkspaceUnknownSessionError(sessionId, 'pin')
      }
      const state = this.requireState()
      await this.setState({
        ...state,
        pinnedSessionIds: [sessionId, ...state.pinnedSessionIds],
      })
    })
  }

  /**
   * Unpin one session durably by dropping it from the registry-global pin
   * set. Unpinning runs no session-existence check because removing an id
   * cannot introduce an unknown one, so an entry whose session is gone still
   * resolves. An id that is not pinned resolves without writing.
   * @param sessionId - The session to unpin.
   * @returns resolution after durability.
   */
  unpinSession(sessionId: SessionId): Promise<void> {
    return this.enqueueOperation(async () => {
      // The chain slot serializes against every other registry write, so this
      // check-then-write pair cannot interleave with a concurrent pin.
      const state = this.requireState()
      if (!state.pinnedSessionIds.includes(sessionId)) return
      await this.setState({
        ...state,
        pinnedSessionIds: state.pinnedSessionIds.filter(id => id !== sessionId),
      })
    })
  }

  /**
   * Whether a session is live, header-indexed, or present in a fresh
   * persistence listing. Only a definite miss returns false — a failing
   * `sessionPersistence.list()` propagates so storage faults never
   * masquerade as an unknown session.
   */
  private async sessionKnown(id: SessionId): Promise<boolean> {
    if (this.ctx.get('sessions')?.get(id) !== undefined) return true
    if (this.headers.has(id)) return true
    await this.indexHeaders(await this.listStoredHeaders())
    return this.headers.has(id)
  }

  /** Request every provider's stop; a failing provider is logged, never a reason to keep the session visible. */
  private async stopSessionActivity(sessionId: SessionId): Promise<void> {
    try {
      await this.ctx.parallel('workspace/session-stop', { sessionId })
    } catch (error: unknown) {
      // ctx.parallel settles every listener and rejects with one AggregateError.
      /* v8 ignore next -- the plain arm guards a rethrowing dispatcher. */
      const failures = error instanceof AggregateError ? error.errors : [error]
      for (const failure of failures) {
        this.ctx.logger.warn(`workspace: stopping session '${sessionId}' for archive failed: ${String(failure)}`)
      }
    }
  }

  /**
   * Resolve by canonical directory path without creating or mutating a
   * workspace. A missing path rejects during `realpath`; an existing unowned
   * directory returns `undefined`.
   * @param path - Existing directory path in a fully qualified spelling.
   * @returns the workspace owning the canonical path, when one exists.
   */
  async resolveByPath(path: string): Promise<Workspace | undefined> {
    const canonical = await realpathNormalize(path)
    await this.refresh()
    for (const entity of this.entities.values()) {
      if (entity.path === canonical) return entity
    }
    return undefined
  }

  private async createCanonical(
    canonical: string,
    title?: string,
    firstUse = false,
  ): Promise<{ workspace: WorkspaceEntity; created: boolean }> {
    for (const entity of this.entities.values()) {
      if (entity.path === canonical) return { workspace: entity, created: false }
    }

    const workspaceName = title ?? defaultWorkspaceTitle(canonical)
    const table = this.requireTable()
    const state = this.requireState()
    const id = WorkspaceId(randomUUID())
    const now = new Date().toISOString()
    const record: WorkspaceRecord = {
      path: canonical,
      title: workspaceName,
      sessionIds: [],
      createdAt: now,
      updatedAt: now,
    }
    const entity = new WorkspaceEntity(this.host, id, record)
    this.entities.set(id, entity)
    const pendingState: WorkspaceDomainState = {
      ...state,
      pendingMutation: { operation: 'create', workspaceId: id },
    }
    try {
      await this.setState(pendingState)
    } catch (error) {
      this.entities.delete(id)
      throw error
    }
    try {
      await table.put(id, record)
    } catch (error) {
      this.entities.delete(id)
      try {
        await this.setState(state)
      } catch (rollbackError) {
        throw new AggregateError(
          [error, rollbackError],
          `workspace '${id}' record write and pending-marker rollback both failed`,
        )
      }
      throw error
    }

    try {
      await this.setState({
        ...state,
        initialized: true,
        ...(firstUse ? { defaultWorkspaceId: id } : {}),
        workspaceIds: [id, ...state.workspaceIds],
      })
    } catch (error) {
      this.entities.delete(id)
      try {
        await table.delete(id)
      } catch (rollbackError) {
        throw new AggregateError(
          [error, rollbackError],
          `workspace '${id}' order write and record rollback both failed; the pending marker remains recoverable`,
        )
      }
      try {
        await this.setState(state)
      } catch (rollbackError) {
        throw new AggregateError(
          [error, rollbackError],
          `workspace '${id}' order write and pending-marker rollback both failed`,
        )
      }
      throw error
    }
    return { workspace: entity, created: true }
  }

  private async deleteKnown(id: WorkspaceId): Promise<boolean> {
    const entity = this.entities.get(id)
    if (entity === undefined) return false
    const state = this.requireState()
    const nextState = {
      ...state,
      initialized: true,
      workspaceIds: state.workspaceIds.filter(workspaceId => workspaceId !== id),
    }
    await this.setState({
      ...nextState,
      pendingMutation: { operation: 'delete', workspaceId: id },
    })
    this.entities.delete(id)
    try {
      await this.requireTable().delete(id)
    } catch (error) {
      this.entities.set(id, entity)
      try {
        await this.setState(state)
      } catch (rollbackError) {
        // The durable marker still says to finish deletion, so the cache must
        // agree with that recoverable direction rather than republish a row
        // absent from the persisted order.
        this.entities.delete(id)
        throw new AggregateError(
          [error, rollbackError],
          `workspace '${id}' record deletion and registry-order rollback both failed`,
        )
      }
      throw error
    }
    try {
      await this.setState(nextState)
    } catch (error) {
      // The deletion committed at the table write and was already published
      // to Host streams. Keep the durable marker for startup recovery rather
      // than reporting failure after the requested state became true.
      this.ctx.logger.warn(
        `workspace '${id}' was deleted but its pending marker could not be cleared: ${String(error)}`,
      )
    }
    try {
      const team = this.requireTeamDomain()
      await team.withWriterLock(async () => {
        await team.table('knowledge').delete(id)
        await team.table('chats').delete(id)
        await team.table('teams').delete(id)
      })
    } catch (error) {
      this.ctx.logger.warn(`workspace '${id}' was deleted but its team settings could not be removed: ${String(error)}`)
    }
    try {
      await this.writePreset(() => this.requirePresetTable().delete(id))
    } catch (error) {
      // The deleted identity owns this row; a recreated workspace gets a new
      // id and can never observe it, so a failed cleanup is logged, not fatal.
      this.ctx.logger.warn(
        `workspace '${id}' was deleted but its project preset row could not be removed: ${String(error)}`,
      )
    }
    return true
  }

  /**
   * Complete the one mutation explicitly named by durable state. Unexplained
   * order/table divergence still reaches {@link validateStoredState} and
   * fails loud; this path never guesses which operation created a row from its shape alone.
   */
  private async recoverPendingMutation(): Promise<void> {
    const { pendingMutation: pending, ...state } = this.requireState()
    if (pending === undefined) return
    if (state.workspaceIds.includes(pending.workspaceId)) {
      throw new Error(
        `workspace domain is inconsistent: pending ${pending.operation} workspace `
        + `'${pending.workspaceId}' is still present in registry order`,
      )
    }
    await this.requireTable().delete(pending.workspaceId)
    await this.setState(state)
  }

  private async bootstrap(headers: readonly SessionHeader[]): Promise<void> {
    const table = this.requireTable()
    const state = this.requireState()
    const groupsByPath = new Map<string, SessionHeader[]>()
    for (const header of headers) {
      const path = this.sessionPaths.get(header.id)
      if (path === undefined) continue
      const group = groupsByPath.get(path)
      if (group === undefined) groupsByPath.set(path, [header])
      else group.push(header)
    }
    const groups: BootstrapGroup[] = [...groupsByPath].map(([path, groupHeaders]) => {
      groupHeaders.sort(compareHeaders)
      const newest = groupHeaders[0] as SessionHeader
      return { path, headers: groupHeaders, newestAt: newest.createdAt }
    }).sort((left, right) =>
      right.newestAt - left.newestAt || left.path.localeCompare(right.path))

    const byPath = new Map<string, WorkspaceId>()
    const accounted = new Map<SessionId, WorkspaceId>()
    for (const [id, record] of table.entries()) {
      byPath.set(record.path, id)
      for (const sessionId of record.sessionIds) accounted.set(sessionId, id)
    }

    for (const group of groups) {
      let id = byPath.get(group.path)
      if (id === undefined) {
        const sessionIds = group.headers
          .map(header => header.id)
          .filter(sessionId => !accounted.has(sessionId))
        if (sessionIds.length === 0) continue
        id = WorkspaceId(randomUUID())
        const createdAt = new Date(group.newestAt).toISOString()
        const record: WorkspaceRecord = {
          path: group.path,
          title: defaultWorkspaceTitle(group.path),
          sessionIds,
          createdAt,
          updatedAt: createdAt,
        }
        await table.put(id, record)
        byPath.set(group.path, id)
        for (const sessionId of sessionIds) accounted.set(sessionId, id)
        continue
      }

      const current = table.get(id) as WorkspaceRecord
      const historical = group.headers
        .map(header => header.id)
        .filter(sessionId => accounted.get(sessionId) === undefined || accounted.get(sessionId) === id)
      const historicalSet = new Set(historical)
      const sessionIds = [
        ...historical,
        ...current.sessionIds.filter(sessionId => !historicalSet.has(sessionId)),
      ]
      if (sameSessionIds(current.sessionIds, sessionIds)) continue
      await table.update(id, record => ({
        ...record,
        sessionIds,
        updatedAt: new Date().toISOString(),
      }))
      for (const sessionId of historical) accounted.set(sessionId, id)
    }

    const groupRank = new Map(groups.map(group => [group.path, group.newestAt]))
    const priorRank = new Map(state.workspaceIds.map((id, index) => [id, index]))
    const workspaceIds = [...table.entries()]
      .sort(([leftId, left], [rightId, right]) => {
        const leftTime = groupRank.get(left.path) ?? Date.parse(left.createdAt)
        const rightTime = groupRank.get(right.path) ?? Date.parse(right.createdAt)
        return rightTime - leftTime
          || (priorRank.get(leftId) ?? Number.MAX_SAFE_INTEGER)
            - (priorRank.get(rightId) ?? Number.MAX_SAFE_INTEGER)
          || String(leftId).localeCompare(String(rightId))
      })
      .map(([id]) => id)

    if (!sameIds(state.workspaceIds, workspaceIds)) {
      await this.setState({
        initialized: false,
        workspaceIds,
        archivedSessionIds: state.archivedSessionIds,
        pinnedSessionIds: state.pinnedSessionIds,
      })
    }
    await this.setState({
      initialized: true,
      workspaceIds,
      archivedSessionIds: state.archivedSessionIds,
      pinnedSessionIds: state.pinnedSessionIds,
    })
  }

  private validateStoredState(state: WorkspaceDomainState): void {
    const table = this.requireTable()
    const pendingId = state.pendingMutation?.workspaceId
    if (pendingId !== undefined && state.workspaceIds.includes(pendingId)) {
      throw new Error(`workspace domain is inconsistent: pending workspace '${pendingId}' is still present in registry order`)
    }
    const committedSize = table.size - (pendingId !== undefined && table.get(pendingId) !== undefined ? 1 : 0)
    const order = new Set<WorkspaceId>()
    for (const id of state.workspaceIds) {
      if (order.has(id)) {
        throw new Error(`workspace domain is inconsistent: registry order repeats workspace '${id}'`)
      }
      if (table.get(id) === undefined) {
        throw new Error(`workspace domain is inconsistent: registry order references missing workspace '${id}'`)
      }
      order.add(id)
    }
    if (state.initialized && order.size !== committedSize) {
      const orphan = [...table.keys()].find(id => id !== pendingId && !order.has(id))
      throw new Error(
        `workspace domain is inconsistent: workspace '${orphan as WorkspaceId}' is absent from registry order`,
      )
    }

    const paths = new Map<string, WorkspaceId>()
    const accounted = new Map<SessionId, WorkspaceId>()
    for (const [id, record] of table.entries()) {
      if (id === pendingId) continue
      const pathHolder = paths.get(record.path)
      if (pathHolder !== undefined) {
        throw new Error(
          `workspace domain is inconsistent: path '${record.path}' is claimed `
          + `by both workspace '${pathHolder}' and workspace '${id}'`,
        )
      }
      paths.set(record.path, id)
      for (const sessionId of record.sessionIds) {
        const holder = accounted.get(sessionId)
        if (holder !== undefined) {
          throw new Error(
            `workspace domain is inconsistent: session '${sessionId}' is accounted `
            + `by both workspace '${holder}' and workspace '${id}'`,
          )
        }
        accounted.set(sessionId, id)
      }
    }
  }

  private rebuildEntities(): void {
    const table = this.requireTable()
    const order = new Set(this.requireState().workspaceIds)
    for (const id of this.entities.keys()) {
      if (!order.has(id)) this.entities.delete(id)
    }
    for (const id of this.requireState().workspaceIds) {
      const record = table.get(id) as WorkspaceRecord
      const entity = this.entities.get(id)
      if (entity === undefined) this.entities.set(id, new WorkspaceEntity(this.host, id, record))
      else entity.importRecord(record)
    }
  }

  private async replaceHeaderIndex(headers: readonly SessionHeader[]): Promise<void> {
    this.headers.clear()
    this.sessionPaths.clear()
    this.missingSessionPaths.clear()
    this.invalidSessionPaths.clear()
    await this.indexHeaders(headers)
  }

  private async indexHeaders(headers: readonly SessionHeader[]): Promise<void> {
    for (const header of headers) await this.indexHeader(header)
  }

  private async indexHeader(header: SessionHeader): Promise<void> {
    this.headers.set(header.id, header)
    this.sessionPaths.delete(header.id)
    this.missingSessionPaths.delete(header.id)
    if (header.cwd === undefined) {
      this.invalidSessionPaths.set(header.id, 'header has no cwd')
      return
    }
    try {
      const path = await realpathNormalize(header.cwd)
      if (!(await stat(path)).isDirectory()) {
        this.invalidSessionPaths.set(header.id, `cwd '${header.cwd}' is not a directory`)
        return
      }
      this.sessionPaths.set(header.id, path)
      this.invalidSessionPaths.delete(header.id)
    } catch (error) {
      if (fullyQualifiedWorkspacePath(header.cwd)
        && error instanceof Error && 'code' in error && error.code === 'ENOENT') {
        this.missingSessionPaths.add(header.id)
      }
      this.invalidSessionPaths.set(header.id, `cwd '${header.cwd}' does not resolve`)
    }
  }

  /** Every stored session's header, projected from the persistence snapshot listing. */
  private async listStoredHeaders(): Promise<SessionHeader[]> {
    const snapshots = await this.ctx.sessionPersistence.list()
    return snapshots.map(snapshot => snapshot.header)
  }

  private async indexLiveSessions(): Promise<void> {
    const sessions = this.ctx.get('sessions')
    if (sessions === undefined) return
    await this.indexHeaders(sessions.list().map(session => session.header))
  }

  private reportFilteredCandidates(): void {
    for (const entity of this.entities.values()) {
      const record = this.requireTable().get(entity.id) as WorkspaceRecord
      for (const sessionId of record.sessionIds) {
        if (this.host.candidateMatches(sessionId, record.path)) continue
        const path = this.sessionPaths.get(sessionId)
        const reason = this.invalidSessionPaths.get(sessionId)
          ?? (this.headers.has(sessionId)
            ? `canonical cwd '${path}' differs from workspace path '${record.path}'`
            : 'session header is missing')
        this.ctx.logger.warn(
          `workspace '${entity.id}' filtered session '${sessionId}' from membership: ${reason}`,
        )
      }
    }
  }

  private async readSessionHeader(id: SessionId): Promise<SessionHeader> {
    const live = this.ctx.get('sessions')?.get(id)
    if (live !== undefined) {
      this.headers.set(id, live.header)
      return live.header
    }
    const cached = this.headers.get(id)
    if (cached !== undefined) return cached

    const headers = await this.listStoredHeaders()
    await this.indexHeaders(headers)
    const header = this.headers.get(id)
    if (header === undefined) {
      throw new Error(`cannot validate session '${id}': session persistence holds no such session`)
    }
    return header
  }

  private requireTable(): KvTable<WorkspaceId, WorkspaceRecord> {
    if (this.table === undefined) throw new Error('workspace registry is not started yet')
    return this.table
  }

  private requirePresetTable(): KvTable<WorkspaceId, WorkspacePresetRecord> {
    /* v8 ignore next 2 -- Service.init assigns presetDomain (and then presetTable) before any
       entity can exist, so no caller reaches this guard with the table unset; the check keeps a
       partially started registry from touching the preset unit. */
    if (this.presetTable === undefined) throw new Error('workspace registry is not started yet')
    return this.presetTable
  }

  private requireState(): WorkspaceDomainState {
    if (this.state === undefined) throw new Error('workspace registry is not started yet')
    return this.state
  }

  private async setState(state: WorkspaceDomainState): Promise<void> {
    await (this.global as DomainGlobal<WorkspaceDomainState>).set(state)
    this.state = state
  }

  private enqueueArchiveTransition(sessionId: SessionId, operation: () => Promise<void>): Promise<void> {
    if (this.closing) return Promise.reject(new DomainError('closed', 'workspace registry is closed'))
    const result = this.archiveTransitions.get(sessionId)?.then(operation) ?? operation()
    const settled = result.then(() => {}, () => {})
    this.archiveTransitions.set(sessionId, settled)
    void settled.then(() => {
      if (this.archiveTransitions.get(sessionId) === settled) this.archiveTransitions.delete(sessionId)
    })
    return result
  }

  private enqueueOperation<T>(operation: () => Promise<T>, admitted = false): Promise<T> {
    if (this.closing && !admitted) return Promise.reject(new DomainError('closed', 'workspace registry is closed'))
    const domain = this.domain
    if (domain === undefined) return Promise.reject(new Error('workspace registry is not started yet'))
    const result = this.operationTail.then(() => domain.withWriterLock(async (changed) => {
      this.importPending ||= changed
      if (this.importPending) {
        const state = domain.global.get()
        this.validateStoredState(state)
        await this.indexHeaders(await this.listStoredHeaders())
        await this.indexLiveSessions()
        this.state = state
        this.rebuildEntities()
        this.importPending = false
        try {
          this.ctx.emit('workspace/reloaded')
        } catch (error) {
          this.ctx.logger.warn('workspace: committed snapshot observer failed: %s', error)
        }
      }
      await this.recoverPendingMutation()
      return await operation()
    }))
    this.operationTail = result.then(() => {}, () => {})
    return result
  }
}

const sameSessionIds = (left: readonly SessionId[], right: readonly SessionId[]): boolean =>
  left.length === right.length && left.every((id, index) => id === right[index])

export default WorkspaceRegistry
