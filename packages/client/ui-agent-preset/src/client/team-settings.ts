/** Project team editor data. The Host still enforces each Session's recorded route policy at launch. */
import type { Context } from '@deepseek-ai/cordis'
import type {
  WorkspaceKnowledge, WorkspaceKnowledgeChange, WorkspaceId, WorkspaceSetTeamSettingsRequest, WorkspaceTeamRoute, WorkspaceTeamSettings,
} from '@ocean/ocean-api-remotes/client'

/** A project policy and the choices available for an explicit replacement. */
export interface ProjectTeam {
  saved: WorkspaceTeamSettings | null
  limit: number | undefined
  specialists: readonly { preset: string; name: string }[]
  profiles: readonly { route: WorkspaceTeamRoute; name: string }[]
  unavailable: boolean
}

/** Settings actions shared by the project selector and the editor. */
export interface ProjectTeamActions {
  loadTeam: (workspaceId: WorkspaceId) => Promise<ProjectTeam>
  saveTeam: (request: WorkspaceSetTeamSettingsRequest) => Promise<void>
}

/** Owner-only project memory operations. */
export interface KnowledgeActions {
  loadKnowledge: (id: WorkspaceId) => Promise<WorkspaceKnowledge | null>
  changeKnowledge: (request: WorkspaceKnowledgeChange) => Promise<WorkspaceKnowledge>
}

/** Bind project-scoped reads and revision-checked writes to the current Host.
 * @param ctx - Preset settings context.
 * @returns Editor actions that reject refused reads and writes.
 */
export function projectTeamActions(ctx: Context): ProjectTeamActions & KnowledgeActions {
  return {
    async loadKnowledge(workspaceId) {
      const result = await ctx.remote.workspace.getKnowledge({ workspaceId })
      if (!result.ok) throw new Error(result.error.message)
      return result.value
    },
    async changeKnowledge(request) {
      const result = await ctx.remote.workspace.changeKnowledge(request)
      if (result.ok) return result.value
      const t = ctx.locale.bind('settings.agentPreset')
      if (result.error.code === 'workspace/team-conflict') throw new Error(t('noteConflict'))
      if (result.error.code === 'gateway/bad-request') throw new Error(t('noteInvalid'))
      throw new Error(result.error.message)
    },
    async loadTeam(workspaceId) {
      const [saved, roster] = await Promise.all([
        ctx.remote.workspace.getTeamSettings({ workspaceId }),
        ctx.remote.agentPresets.list(),
      ])
      if (!saved.ok) throw new Error(saved.error.message)
      if (!roster.ok) throw new Error(roster.error.message)
      const specialists = roster.value.presets
        .filter(row => row.hidden && row.id.startsWith('teamwork-') && row.broken === undefined)
        .map(row => ({ preset: row.id, name: row.name ?? row.id }))
      const limit = ctx.configForms.get<{ maxActiveSubagents: number }>('subagent').getSnapshot().value?.maxActiveSubagents
      const selection = ctx.configForms.get<{
        enabled: boolean
        allowedModels: { provider: string; model: string }[]
      }>('subagent-model-selection-settings').getSnapshot().value
      const base = { saved: saved.value, limit, specialists }
      if (!selection?.enabled) return { ...base, profiles: [], unavailable: false }
      const catalog = await ctx.remote.session.modelCatalog()
      if (!catalog.ok) throw new Error(catalog.error.message)
      const profiles = selection.allowedModels.flatMap(({ provider, model }) => {
        const group = catalog.value.groups.find(item => item.id === provider)
        const entry = group?.models.find(item => item.id === model)
        if (!group || !entry) return []
        const name = `${group.name} · ${entry.name}`
        return [
          { route: { provider, model }, name },
          ...entry.reasoning?.efforts.map(effort => ({
            route: { provider, model, reasoningEffort: effort.id }, name: `${name} · ${effort.name}`,
          })) ?? [],
        ]
      })
      return { ...base, profiles, unavailable: catalog.value.failures.length > 0 }
    },
    async saveTeam(request) {
      const result = await ctx.remote.workspace.setTeamSettings(request)
      if (!result.ok) {
        if (result.error.code === 'workspace/team-conflict') throw new Error(ctx.locale.bind('settings.agentPreset')('teamConflict'))
        throw new Error(result.error.message)
      }
    },
  }
}
