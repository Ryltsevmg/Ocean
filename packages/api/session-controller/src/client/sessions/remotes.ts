/**
 * Remote namespaces the Session cluster calls. One parameter for one concept:
 * the generated surface a Session and its manager reach the Host through.
 *
 * @module @ocean/ocean-api-session-controller/client/sessions/remotes
 */

import type { ClientRemote } from '@ocean/ocean-api-gateway/client'
import type { CommandSubmitAttachment } from '@ocean/ocean-commands/types'
import type { MessageId } from '@ocean/ocean-llm/brand'
import type { SessionId } from '@ocean/ocean-session/types'
import type {
  SubagentDelivery, SubagentInterruptReceipt, SubagentPromptOperationId, SubagentPromptReceipt,
  SubagentPromptRequest,
} from '@ocean/ocean-subagent/client'
import type { RemoteResult } from '@ocean/ocean-typert-protocol'
import type { SessionRemote } from '../transport.ts'

/** Narrow Commands namespace consumed by a Client Session. */
export interface SessionCommandsRemote {
  execute(
    agentId: SessionId,
    line: string,
    attachments: readonly CommandSubmitAttachment[],
    signal?: AbortSignal,
  ): Promise<RemoteResult<object | undefined>>
}

/** Narrow subagent namespace consumed by a Client Session and its manager. */
export interface SessionSubagentsRemote {
  prompt(
    request: SubagentPromptRequest,
    signal?: AbortSignal,
  ): Promise<RemoteResult<SubagentPromptReceipt>>
  interruptByUser(
    childSessionId: SessionId,
  ): Promise<RemoteResult<SubagentInterruptReceipt>>
}

/**
 * Narrow Agent Teams namespace consumed by a Client Session. The relay
 * request/result restates the domain's `sendUserMessage` vocabulary instead of
 * importing `@ocean/ocean-agent-team/types`: that outlet reaches the
 * `@ocean/ocean-subagent` package root, whose declarations carry the
 * host-face `Context.sessions` merge that cannot coexist with this client
 * face's own `sessions` declaration. `TeamOperationId` is that package's
 * alias of `SubagentPromptOperationId`, so the shapes stay identical.
 */
export interface SessionAgentTeamsRemote {
  sendUserMessage(
    agentId: SessionId,
    request: {
      /** Session id of the addressed Team member. */
      readonly childId: SessionId
      /** Bounded user text carried to the member. */
      readonly text: string
      /** Inbox destination at the member. */
      readonly delivery: SubagentDelivery
      /** Operation identity of an earlier attempt whose outcome was unknown; absent to mint a new one. */
      readonly operationId?: SubagentPromptOperationId
    },
    signal?: AbortSignal,
  ): Promise<RemoteResult<{
    /** Host-minted operation identity; a repeat of the operation repeats it. */
    readonly operationId: SubagentPromptOperationId
    readonly delivery:
      | { readonly kind: 'accepted'; readonly messageId: MessageId }
      | { readonly kind: 'refused'; readonly reason: 'unavailable' | 'unauthorized' }
  }>>
}

/** Generated Remote namespaces consumed by the Client Session object layer. */
export interface SessionRemotes {
  readonly $stream: ClientRemote['$stream']
  readonly commands: SessionCommandsRemote
  readonly session: SessionRemote
  readonly subagents: SessionSubagentsRemote
  readonly agentTeams: SessionAgentTeamsRemote
}
