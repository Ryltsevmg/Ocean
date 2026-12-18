/**
 * The controller's admission gate for archived Sessions: an archived
 * Session, a subagent descendant of one, or a side chat beneath one must not
 * run a model step until it is restored. The work a Session still runs is
 * reported and stopped by its owners — the Agent registry (`turn`), the job
 * registry seam (`job`), the Subagent runtime (`subagent`), the Schedule
 * plugin (`schedule`), and this controller for its side chats (`side-chat`) —
 * through the Workspace registry's archive-admission events. The Subagent
 * runtime also checks its retained ancestry before each step, so a released
 * intermediate Session cannot hide an archived ancestor.
 */

import type { Context, Plugin } from '@deepseek-ai/cordis'
import type { Agent } from '@ocean/ocean-agent'
import type { Session, SessionId } from '@ocean/ocean-session'
import type {} from '@ocean/ocean-workspace'

/**
 * The gate as a plugin for `ctx.plugin(...)`: it loads once the Agent
 * registry, Session store, and Workspace registry are available and unwinds
 * with the plugin's fiber. A late waking delivery to an archived Session — a
 * subagent settlement, a queued follow-up — proposes a step the gate rejects,
 * which the loop ends as `blocked` without a request; unarchiving lifts the
 * gate for the whole lineage.
 */
export const ArchivedSessionGate: Plugin.Object<void> = {
  name: 'archived-session-gate',
  inject: ['agents', 'sessions', 'workspaceRegistry'],
  apply(ctx: Context): void {
    ctx.on('agent/pre-step', (payload, next) =>
      underArchivedSession(ctx, payload.agent)
        ? Promise.resolve({ kind: 'reject' as const })
        : next())
  },
}

/**
 * The controller's archive-admission owner for side chats: a side chat of the
 * archived Session that is still inside a turn is reported as `side-chat`
 * activity and cancelled as its parent would be. Loaded with the gate; the
 * gate then rejects any later step beneath the archived parent.
 */
export const SideChatArchiveAdmission: Plugin.Object<void> = {
  name: 'side-chat-archive-admission',
  inject: ['agents', 'sessions', 'workspaceRegistry'],
  apply(ctx: Context): void {
    ctx.on('workspace/session-activity', async ({ sessionId }, next) => {
      const running = runningSideChats(ctx, sessionId)
      const rest = await next()
      if (running.length === 0) return rest
      const items = running.map((agent) => {
        const label = ctx.get('sessionTitle')?.get(agent.session)?.title
        return { id: agent.id, ...(label === undefined ? {} : { label }) }
      })
      return [{ kind: 'side-chat', items }, ...rest]
    })
    ctx.on('workspace/session-stop', ({ sessionId }) => {
      for (const child of runningSideChats(ctx, sessionId)) {
        try {
          child.cancel({ kind: 'parent' })
        } catch (error: unknown) {
          // One side chat refusing its cancel must not keep its siblings running for an archived parent.
          ctx.logger.warn(`session-controller: cancelling side chat "${child.id}" for an archived Session failed: ${String(error)}`)
        }
      }
    })
  },
}

/** Running side chats whose side-chat ancestry, followed through live Sessions, names `sessionId`. */
function runningSideChats(ctx: Context, sessionId: SessionId): Agent[] {
  return ctx.agents.list().filter(agent => agent.status === 'running' && sideChatAncestors(ctx, agent.session).includes(sessionId))
}

/**
 * Side-chat ancestors of one Session through live headers: the source of the
 * side chat, then that source's own side-chat ancestors. An ordinary Session,
 * a subagent child, or an unlinked fork ends the chain; a source that is not
 * live ends it as well, since a cold header cannot be read here.
 */
function sideChatAncestors(ctx: Context, session: Session): SessionId[] {
  const ancestors: SessionId[] = []
  const visited = new Set<SessionId>([session.id])
  let header = session.header
  while (header.origin === 'side-chat' && header.parentSession !== undefined && !visited.has(header.parentSession)) {
    const parent = header.parentSession
    ancestors.push(parent)
    visited.add(parent)
    const live = ctx.sessions.get(parent)
    if (live === undefined) break
    header = live.header
  }
  return ancestors
}

/**
 * Whether the Agent's Session, or a Session above it in its subagent or
 * side-chat lineage, is archived. This header-only check follows the durable
 * fields through linked origins only: an unlinked fork of an archived Session
 * is an independent conversation. The Subagent runtime separately checks
 * managed ancestry when an intermediate Session is unavailable here.
 * @param ctx - Host context.
 * @param agent - the Agent proposing a step.
 * @returns whether an archived Session owns the step.
 */
export function underArchivedSession(ctx: Context, agent: Agent): boolean {
  const archived = ctx.workspaceRegistry.archivedSessionIds
  let header = agent.session.header
  const visited = new Set<SessionId>()
  while (!visited.has(header.id)) {
    if (archived.includes(header.id)) return true
    visited.add(header.id)
    if (header.origin === undefined || header.parentSession === undefined) return false
    const parent = ctx.sessions.get(header.parentSession)
    if (parent === undefined) return archived.includes(header.parentSession)
    header = parent.header
  }
  return false
}
