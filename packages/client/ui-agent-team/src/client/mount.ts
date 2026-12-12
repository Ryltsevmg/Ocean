/** Source-safe task-board browser registration. */

import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { TeamBoardActions } from './TeamBoard.tsx'
import type { TeamTaskId } from '@ocean/ocean-agent-team/client'
import type { SubagentAddress } from '@ocean/ocean-subagent/client'
import { subagentChatAddress } from '@ocean/ocean-subagent/client'
import type {} from '@ocean/ocean-api-session-controller/client'
import type {} from '@ocean/ocean-client-ui-subagent/client'
import type {} from '@ocean/ocean-client-ui-conversation/client'
import type {} from '@ocean/ocean-client-locale/client'
import type {} from '@ocean/ocean-client-ui-renderer/client'
import type {} from '@ocean/ocean-api-remotes/client'
import type {} from '@ocean/ocean-client-ui-model-selection/client'
import type {} from '@ocean/ocean-client-ui-sidebar-right/client'
import { createSnapshotStore } from '@ocean/ocean-client-store'
import type { SessionId } from '@ocean/ocean-session/types'
import { TeamDisableConfirmation, type TeamDisableConfirmationInjected, type TeamDisableRequest } from './TeamDisableConfirmation.tsx'
import { TeamModeToggle, type TeamModeToggleInjected } from './TeamModeToggle.tsx'
import { TeamBoard } from './TeamBoard.tsx'
import { TeamCommandRow } from './TeamCommandRow.tsx'
import { TeamDelegationStrip, type TeamStripActions } from './TeamDelegationStrip.tsx'
import { en, ja, es, fr, de, ru, pt, NS, zh, type TeamKey } from './locales.ts'

declare module '@ocean/ocean-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Shared task-board copy. */
    'agent-team': TeamKey
  }
}

/** Required browser services for slots, localized copy, and the right Sidebar. */
export const inject = ['slots', 'locale', 'sidebarRight']

/**
 * Register the task-board dictionaries and the Team sections beside the composer,
 * in the model menu, and under the subagent catalog.
 * The panel and strip read the root Session’s `agentTeam` projection through standard Session hooks.
 * @param ctx - Client Context carrying the injected locale, slot, and Sidebar services.
 */
export function registerAgentTeamUi(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en, ja, es, fr, de, ru, pt }), 'client-ui-agent-team: dictionaries')
  ctx.slots.inject('conversation.chat.commandview', () => ctx.slots.register({
    name: 'conversation.chat.commandview', key: 'team', locale: NS,
  }, TeamCommandRow))
  ctx.inject(['remote', 'remote.agentTeams'], (scope) => {
    scope.slots.inject('shell.overlay', function* () {
      const disableRequest = createSnapshotStore<TeamDisableRequest | null>(null)
      const selectTeamMode = async (sessionId: SessionId, enabled: boolean): Promise<string | null> => {
        const response = await scope.remote.agentTeams.setEnabled(sessionId, enabled)
        return response.ok ? null : response.error.message
      }
      yield () => { disableRequest.set(null) }
      yield scope.slots.register({
        name: 'shell.overlay', id: 'agent-team.disable', locale: NS,
        inject: (): TeamDisableConfirmationInjected => ({
          hooks: { disableRequest },
          cancelDisable: (sessionId) => {
            if (disableRequest.getSnapshot()?.sessionId === sessionId) disableRequest.set(null)
          },
          disableTeam: sessionId => selectTeamMode(sessionId, false),
        }),
      }, TeamDisableConfirmation)
      yield scope.slots.inject('conversation.input.model.options', () => scope.slots.register({
        name: 'conversation.input.model.options',
        id: 'agent-team',
        locale: NS,
        inject: (sessionId): TeamModeToggleInjected => ({
          selectTeamMode: enabled => selectTeamMode(sessionId, enabled),
          requestDisableConfirmation: () => { disableRequest.set({ sessionId }) },
        }),
      }, TeamModeToggle))
    })
    scope.slots.inject('conversation.input.dock', () => scope.slots.register({
      name: 'conversation.input.dock',
      id: 'agent-team',
      order: 10,
      locale: NS,
      inject: (sessionId): TeamStripActions => ({
        enqueue: async (request) => {
          const response = await scope.remote.agentTeams.enqueueTask(sessionId, request)
          return response.ok ? null : response.error.message
        },
        prioritize: async (task, priority) => {
          const response = await scope.remote.agentTeams.updateTask(sessionId, {
            taskId: task.id, action: 'edit', priority, expectedRevision: task.revision,
          })
          return response.ok ? null : response.error.message
        },
        stopTeam: async () => {
          const response = await scope.remote.agentTeams.stopTeam(sessionId)
          return response.ok ? null : response.error.message
        },
        pauseTeam: async (paused) => {
          const response = await scope.remote.agentTeams.setPaused(sessionId, { paused })
          return response.ok ? null : response.error.message
        },
        openOwnerChat: (address: SubagentAddress) => {
          ctx.sidebarRight.openResource(subagentChatAddress(address), {
            kind: 'subagentchat',
            preferNewPane: true,
          })
        },
      }),
    }, TeamDelegationStrip))
    scope.slots.inject('conversation.session.header.actions.subagent.footer', () => scope.slots.register({
      name: 'conversation.session.header.actions.subagent.footer',
      id: 'agent-team',
      locale: NS,
      inject: (sessionId): TeamBoardActions => ({
        reconcileCommit: async (taskId, revision) => {
          const response = await scope.remote.agentTeams.reconcileCommit(sessionId, taskId, revision)
          return response.ok ? null : response.error.message
        },
        launchSpecialist: async (request) => {
          const response = await scope.remote.agentTeams.launchSpecialist(sessionId, request)
          return response.ok ? null : response.error.message
        },
        stopWriter: async (taskId, revision) => {
          const response = await scope.remote.agentTeams.stopWriter(sessionId, taskId, revision)
          return response.ok ? null : response.error.message
        },
        pullRequest: async (request) => {
          const response = await scope.remote.agentTeams.pullRequest(sessionId, request)
          return response.ok ? response.value : response.error.message
        },
        reassignTask: async (taskId, owner, expectedRevision) => {
          const response = await scope.remote.agentTeams.updateTask(sessionId, {
            taskId, expectedRevision, action: 'reassign', owner,
          })
          return response.ok ? null : response.error.message
        },
        editTaskCriterion: async (taskId, description, expectedRevision) => {
          const response = await scope.remote.agentTeams.updateTask(sessionId, {
            taskId, expectedRevision, action: 'edit', description,
          })
          return response.ok ? null : response.error.message
        },
        readGoalReport: async () => {
          const response = await scope.remote.agentTeams.getGoalReport(sessionId)
          return response.ok ? response.value ?? null : null
        },
        readRecovery: async () => {
          const response = await scope.remote.agentTeams.getRecovery(sessionId)
          return response.ok ? response.value : null
        },
        readUsage: async () => {
          const response = await scope.remote.agentTeams.getUsage(sessionId)
          return response.ok ? response.value : null
        },
        readHistory: async (taskId) => {
          const response = await scope.remote.agentTeams.getTaskHistory(sessionId, taskId)
          return response.ok ? response.value : null
        },
        readTaskDraft: async (taskId: TeamTaskId) => {
          const response = await scope.remote.agentTeams.getDraft(sessionId, taskId)
          return response.ok ? response.value : null
        },
      }),
    }, TeamBoard))
  })
}
