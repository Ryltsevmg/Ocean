/**
 * Child-side record of host-relayed prompt operations, folded from the
 * durable conversation for delivery dedup.
 *
 * @module @ocean/ocean-subagent/prompt-operations
 */

import { brandString } from '@ocean/ocean-brand'
import type { MessageId } from '@ocean/ocean-llm/brand'
import type { ProjectionDefinition } from '@ocean/ocean-session-projection'
import { z } from 'zod'
import type { SubagentPromptOperationId } from './control-types.ts'

/** One accepted host-relayed prompt operation and the message it produced. */
export interface AcceptedPromptOperation {
  readonly operationId: SubagentPromptOperationId
  readonly messageId: MessageId
}

/**
 * Consumed host-relayed prompt operations on this Session, in consumption
 * order. Pending-but-unconsumed messages are not recorded here; delivery
 * checks the live inbox for those before admitting a repeat.
 */
export interface PromptOperationsState {
  readonly accepted: readonly AcceptedPromptOperation[]
}

const operationIdSchema = z.string().min(1)
  .transform(value => brandString<SubagentPromptOperationId>(value))
const messageIdSchema = z.string().min(1).transform(value => brandString<MessageId>(value))

const acceptedOperationSchema = z.object({
  operationId: operationIdSchema,
  messageId: messageIdSchema,
}).strict()

const promptOperationsStateSchema: z.ZodType<PromptOperationsState> = z.object({
  accepted: z.array(acceptedOperationSchema),
}).strict()

/**
 * Host-only fold of consumed host-relayed prompts into the accepted-operation
 * record. A message persists exactly once, so re-recording one operation with
 * a second message identity means damaged log order and fails the projection;
 * the same identity re-recorded is tolerated as idempotent.
 */
export const subagentPromptOperationsProjectionDefinition = {
  key: 'subagentPromptOperations',
  stateSchema: promptOperationsStateSchema,
  init: () => ({ accepted: [] }),
  apply: (state, event) => {
    if (event.type !== 'user/message') return state
    const { source, id } = event.data
    if (source.kind !== 'user' || !('operationId' in source) || source.operationId === undefined) return state
    const prior = state.accepted.find(entry => entry.operationId === source.operationId)
    if (prior !== undefined) {
      if (prior.messageId !== id) {
        throw new Error(`relay operation "${source.operationId}" is recorded with two different messages`)
      }
      return state
    }
    return { ...state, accepted: [...state.accepted, { operationId: source.operationId, messageId: id }] }
  },
  stateVersion: 1,
} satisfies ProjectionDefinition<'subagentPromptOperations', PromptOperationsState>
