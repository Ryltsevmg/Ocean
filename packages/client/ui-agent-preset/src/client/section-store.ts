/** Preset roster, the new-task default and the read-only composition viewer for the settings section. */
import type { Context } from '@deepseek-ai/cordis'
import type { WorkspaceId } from '@ocean/ocean-api-remotes/client'
import { createSnapshotStore, type SnapshotStore } from '@ocean/ocean-client-store'
import type { AgentPresetRow } from '@ocean/ocean-agent-preset-registry/types'
import { AGENT_PRESET_SETTINGS_NS, requiresCodingTools, selectablePresets, writeDefaultPreset } from './settings-store.ts'

/** The read-only composition viewer over one preset. */
export interface PresetView {
  /** The preset being read. */
  id: string
  /** Display name the preset published, or its id. */
  title: string
  /** The declared child plugin list as YAML. */
  content: string
}
/** Settings page state. */
export interface AgentPresetSectionState {
  status: 'idle' | 'loading' | 'ready' | 'error'
  error: string | null
  saving: boolean
  rows: readonly AgentPresetRow[]
  /** Only the selected project is loaded. Errors require a fresh read before another write. */
  project?: { workspaceId: WorkspaceId } & (
    | { status: 'loading' }
    | { status: 'ready' | 'saving'; preset: string | undefined }
    | { status: 'error'; reason: string }
  )
  /** The open viewer, or null. */
  view: PresetView | null
}
const INITIAL: AgentPresetSectionState = { status: 'idle', error: null, saving: false, rows: [], view: null }
const message = (error: unknown): string => error instanceof Error ? error.message : String(error)

/** Loads the roster, writes the default, and reads one composition at a time. */
export class AgentPresetSectionController {
  /** Observable roster, selection and viewer state. */
  readonly store: SnapshotStore<AgentPresetSectionState> = createSnapshotStore(INITIAL)
  private loading: Promise<void> | undefined
  private pendingSave: Promise<void> | undefined
  private viewRequest = 0
  constructor(private readonly ctx: Context) {}

  private set(patch: Partial<AgentPresetSectionState>): void { this.store.set({ ...this.store.getSnapshot(), ...patch }) }

  /** Refresh the roster; concurrent calls share one read.
   * @returns Once the roster read settles.
   */
  load(): Promise<void> {
    return this.loading ??= this.readRoster().finally(() => { this.loading = undefined })
  }
  private async readRoster(): Promise<void> {
    try {
      const result = await this.ctx.remote.agentPresets.list()
      if (!result.ok) throw new Error(result.error.message)
      this.set({ status: 'ready', error: null, rows: selectablePresets(result.value.presets) })
    } catch (error) { this.set({ status: 'error', error: message(error) }) }
  }

  /** Load a single project without changing the global roster or a running session.
   * @param workspaceId Project selected in Settings.
   * @returns Once the read settles, ignoring responses from superseded reads.
   */
  async loadProject(workspaceId: WorkspaceId): Promise<void> {
    const project = { workspaceId, status: 'loading' } as const
    this.set({ project })
    try {
      const result = await this.ctx.remote.workspace.getDefaultAgentPreset({ workspaceId })
      if (!result.ok) throw new Error(result.error.message)
      if (this.store.getSnapshot().project === project) {
        this.set({ project: { workspaceId, status: 'ready', preset: result.value.agentPreset } })
      }
    } catch (error) {
      if (this.store.getSnapshot().project === project) {
        this.set({ project: { workspaceId, status: 'error', reason: message(error) } })
      }
    }
  }

  /** Change only the selected project's future sessions.
   * @param workspaceId The project shown when the choice was made.
   * @param preset Selected preset, or undefined to inherit the global default.
   * @returns Once the Host has committed the choice or reported a failure.
   */
  async saveProject(workspaceId: WorkspaceId, preset: string | undefined): Promise<void> {
    const current = this.store.getSnapshot().project
    if (current?.workspaceId !== workspaceId || current.status !== 'ready' || current.preset === preset) return
    const project = { ...current, status: 'saving' } as const
    this.set({ project })
    try {
      const result = preset === undefined
        ? await this.ctx.remote.workspace.clearDefaultAgentPreset({ workspaceId })
        : await this.ctx.remote.workspace.setDefaultAgentPreset({ workspaceId, agentPreset: preset })
      if (!result.ok) throw new Error(result.error.message)
      if (this.store.getSnapshot().project === project) {
        this.set({ project: { workspaceId, status: 'ready', preset } })
      }
    } catch (error) {
      if (this.store.getSnapshot().project === project) {
        this.set({ project: { workspaceId, status: 'error', reason: message(error) } })
      }
    }
  }

  /** Open one preset's declared composition in the viewer.
   * @param id Preset to read.
   * @returns Once the read settles; a current failure lands in `error`, while a read superseded by close or another read is ignored.
   */
  async view(id: string): Promise<void> {
    const request = ++this.viewRequest
    this.set({ error: null, view: null })
    try {
      const result = await this.ctx.remote.agentPresets.read(id)
      if (request !== this.viewRequest) return
      if (!result.ok) throw new Error(result.error.message)
      const { name, content } = result.value
      this.set({ view: { id, title: name ?? id, content } })
    } catch (error) { if (request === this.viewRequest) this.set({ error: message(error) }) }
  }
  /** Close the viewer. */
  closeView(): void { this.viewRequest++; this.set({ view: null }) }

  /** Set the default and synchronize the current blank task when supplied.
   * @param id Selected default.
   * @param sync Blank-session synchronization callback.
   * @returns Once saved and refreshed.
   */
  async makeDefault(id: string, sync?: (id: string) => Promise<string | undefined>): Promise<void> {
    await this.save(() => writeDefaultPreset(this.ctx, id), sync)
  }

  /** Replace a hidden built-in default after accepted Coding Tools changes.
   * @param shouldReset Rechecked after waiting; false when tools are enabled or this owner is disposed.
   * @returns Once the conditional save settles; errors remain visible in the section.
   */
  async reconcileCodingTools(shouldReset: () => boolean): Promise<void> {
    while (this.pendingSave !== undefined) await this.pendingSave
    if (!shouldReset()) return
    const settings = this.ctx.configForms.get(AGENT_PRESET_SETTINGS_NS).getSnapshot()
    if (settings.status !== 'ready' || !settings.writable || settings.revision === undefined) return
    await this.load()
    if (!shouldReset() || this.store.getSnapshot().status !== 'ready') return
    const rows = this.store.getSnapshot().rows
    if (!requiresCodingTools(rows.find(row => row.isDefault))) return
    if (!rows.some(row => row.id === 'standard' && row.broken === undefined)) {
      this.set({ error: this.ctx.locale.bind('settings.agentPreset')('standardUnavailable') })
      return
    }
    await this.save(() => writeDefaultPreset(this.ctx, 'standard', settings.revision))
  }

  private async save(write: () => Promise<string | undefined>, sync?: (id: string) => Promise<string | undefined>): Promise<void> {
    if (this.store.getSnapshot().saving) return
    const completion = Promise.withResolvers<void>()
    this.pendingSave = completion.promise
    this.set({ saving: true, error: null })
    try {
      const error = await write()
      await this.load()
      if (error !== undefined) throw new Error(error)
      const selected = this.store.getSnapshot().rows.find(row => row.isDefault)
      if (selected !== undefined) {
        const error = await sync?.(selected.id)
        if (error !== undefined) throw new Error(error)
      }
    } catch (error) { this.set({ error: message(error) }) }
    finally {
      this.pendingSave = undefined
      this.set({ saving: false })
      completion.resolve()
    }
  }
}
