/** Project-scoped specialist selection and admission for coordinator tools. */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@ocean/ocean-agent'
import type { SessionId } from '@ocean/ocean-session'
import type { SubagentActivation } from '@ocean/ocean-subagent'
import { ToolArgsError, ToolContextUnavailableError } from '@ocean/ocean-tools'
import type {} from '@ocean/ocean-workspace'
import type { WorkspaceId, WorkspaceTeamSettings } from '@ocean/ocean-workspace/types'
import { hasDelegationModelRequest, type DelegationModelRequest } from './model-selection.ts'

/** One project selection captured before asynchronous provider checks. */
export interface TeamProject {
  readonly id: WorkspaceId
  readonly settings: WorkspaceTeamSettings | undefined
}

/**
 * Find the workspace attached to the Lead, even when a child changes directory.
 * @param ctx - delegation tool context.
 * @param caller - active tool caller.
 * @returns current project, or undefined for a session outside a workspace.
 */
export function teamProject(ctx: Context, caller: Agent): TeamProject | undefined {
  const registry = ctx.get('workspaceRegistry')
  if (!registry) throw new ToolContextUnavailableError('Project team settings are unavailable')
  const root = ctx.subagents.rootOf(caller)
  const workspace = registry.list().find(item => item.sessionIds.includes(root.id))
  if (!workspace) return undefined
  return { id: workspace.id, settings: registry.getTeamSettings(workspace.id) }
}

/**
 * Select a default only when the caller supplied no route. A fallback is explicit.
 * @param settings - committed project policy.
 * @param preset - selected specialist.
 * @param request - model-facing route fields.
 * @returns route subject to the ordinary session allowlist and provider preflight.
 */
export function specialistRoute(
  settings: WorkspaceTeamSettings | undefined,
  preset: string | undefined,
  request: DelegationModelRequest,
): DelegationModelRequest {
  if (!settings) return request
  const role = settings.roles.find(item => item.preset === preset)
  if (!role) throw new ToolArgsError(['Choose a specialist enabled for this project with list_agent_presets'])
  if (!role.primary) return request
  const selected = hasDelegationModelRequest(request)
    ? [role.primary, role.fallback].find(route => route && route.provider === request.provider && route.model === request.model
      && (request.reasoning_effort === undefined || route.reasoningEffort === request.reasoning_effort))
    : role.primary
  if (!selected) throw new ToolArgsError(['Choose the approved primary or fallback profile for this specialist'])
  return {
    provider: selected.provider, model: selected.model,
    ...selected.reasoningEffort === undefined ? {} : { reasoning_effort: selected.reasoningEffort },
  }
}

// Shared across preset recompositions. Each slot spans admission through activation teardown.
const slots = new WeakMap<Context, Map<WorkspaceId, Map<symbol, SessionId | undefined>>>()

/**
 * Reserve a project slot synchronously and release it on failure or teardown.
 * @param host - shared Host root.
 * @param project - project selected before model preflight.
 * @param current - selection after preflight.
 * @param start - activation that owns this slot.
 * @param replacing - writer whose shutdown must complete inside start before the successor runs.
 * @returns admitted activation.
 */
export async function startInProject(
  host: Context, project: TeamProject | undefined, current: TeamProject | undefined, start: () => Promise<SubagentActivation>,
  replacing?: SessionId,
): Promise<SubagentActivation> {
  if (project?.id !== current?.id || project?.settings?.revision !== current?.settings?.revision) {
    throw new ToolContextUnavailableError('The project team changed. Read the available specialists again.')
  }
  if (!project) return start()
  const counts = slots.get(host) ?? new Map<WorkspaceId, Map<symbol, SessionId | undefined>>()
  const active = counts.get(project.id) ?? new Map<symbol, SessionId | undefined>()
  const transfer = replacing !== undefined && [...active.values()].includes(replacing)
  if (project.settings && active.size - Number(transfer) >= project.settings.maxParallel) {
    throw new ToolContextUnavailableError('The project team is at its parallel limit. Wait for a specialist to finish.')
  }
  slots.set(host, counts)
  const reservation = Symbol()
  active.set(reservation, undefined)
  counts.set(project.id, active)
  const release = () => {
    active.delete(reservation)
    if (!active.size) counts.delete(project.id)
  }
  try {
    const activation = await start()
    active.set(reservation, activation.childId)
    void activation.result.then(release, release)
    return activation
  } catch (error) {
    release()
    throw error
  }
}
