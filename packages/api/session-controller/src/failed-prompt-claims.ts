/** Recovery of ordinary RPC inputs claimed by an unfinished turn. */
import { brandNumber, brandString } from '@ocean/ocean-brand'
import type { MessageId } from '@ocean/ocean-llm'
import type { SessionHeader, SessionLogOffset, SessionSeq } from '@ocean/ocean-session'
import type { ProjectionDefinition } from '@ocean/ocean-session-projection'
import { z } from 'zod'
import type { SessionRequestId } from './types.ts'

const requestIdSchema = z.string().transform(brandString<SessionRequestId>)
const claimSchema = z.object({
  requestId: requestIdSchema,
  target: z.enum(['next-turn', 'next-step']),
  insertion: z.number().int().nonnegative().transform(brandNumber<SessionSeq>),
  messageId: z.string().transform(brandString<MessageId>),
})
const claims = z.array(claimSchema)
const stateSchema = z.object({
  inheritedCount: z.number().int().nonnegative(),
  inheritedIds: z.array(z.string()),
  turnOpen: z.boolean(),
  'next-turn': z.array(claimSchema.nullable()),
  'next-step': z.array(claimSchema.nullable()),
  preparing: claims,
  awaitingResponse: z.array(requestIdSchema),
  failed: claims,
  ids: z.array(requestIdSchema),
  unknown: z.array(requestIdSchema),
})

/** Original inbox positions, retryable input and interrupted requests with an unknown outcome. */
export type FailedPromptClaims = z.infer<typeof stateSchema>

/** Reconstructs preparation failures without executing or scheduling a retry during replay. */
export const failedPromptClaimsDefinition = {
  key: 'failedPromptClaims',
  stateVersion: 2,
  stateSchema,
  init: (_header: SessionHeader, inheritedCount: SessionLogOffset): FailedPromptClaims => ({
    inheritedCount, inheritedIds: [], turnOpen: false, 'next-turn': [], 'next-step': [],
    preparing: [], awaitingResponse: [], failed: [], ids: [], unknown: [],
  }),
  apply: (state, event) => {
    switch (event.type) {
      case 'turn/start':
        return { ...state, turnOpen: event.seq >= state.inheritedCount, preparing: [], awaitingResponse: [] }
      case 'agent/inbox/spliced': {
        const { target, start, removedCount = 0, inserted, outcome } = event.data
        const inheritedIds = event.seq < state.inheritedCount
          ? [...state.inheritedIds, ...inserted.filter(m => m.source.kind === 'user' && 'rpcId' in m.source).map(m => m.id)]
          : state.inheritedIds
        const entries = inserted.map((message) => {
          const { source } = message
          return source.kind === 'user' && 'rpcId' in source && !inheritedIds.includes(message.id)
            ? { requestId: source.rpcId, target, insertion: event.seq, messageId: message.id } : null
        })
        const queue = state[target].slice()
        const removed = queue.splice(start, removedCount, ...entries)
        const preparing = state.turnOpen && outcome === undefined && removedCount > 0 && !inserted.length
          ? [...state.preparing, ...removed.filter(entry => entry !== null)] : state.preparing
        const remaining = state.failed.filter(claim => !entries.some(entry => entry?.requestId === claim.requestId))
        return { ...state, inheritedIds, [target]: queue, preparing,
          ...(remaining.length === state.failed.length ? {} : { failed: remaining, ids: remaining.map(c => c.requestId) }),
        }
      }
      case 'user/message': {
        const { source, id } = event.data
        const requestId = source.kind === 'user' && 'rpcId' in source ? source.rpcId : undefined
        if (event.seq < state.inheritedCount) {
          return requestId !== undefined && !state.inheritedIds.includes(id)
            ? { ...state, inheritedIds: [...state.inheritedIds, id] } : state
        }
        if (event.surfaceOp !== 'append' || state.inheritedIds.includes(id)) return state
        const admittedIds = new Set(state.preparing.filter(c => c.messageId === id).map(c => c.requestId))
        if (requestId !== undefined) admittedIds.add(requestId)
        if (!admittedIds.size) return state
        const failed = state.failed.filter(c => !admittedIds.has(c.requestId))
        return {
          ...state,
          preparing: state.preparing.filter(c => !admittedIds.has(c.requestId)),
          awaitingResponse: state.turnOpen
            ? [...new Set([...state.awaitingResponse, ...admittedIds])]
            : state.awaitingResponse,
          failed, ids: failed.length === state.failed.length ? state.ids : failed.map(c => c.requestId),
        }
      }
      case 'step/start': {
        const selected = event.data.inputMessageIds
        // Older steps did not record whether pre-step hooks retained a claimed input.
        if (selected === undefined) {
          return { ...state, awaitingResponse: state.preparing.map(c => c.requestId), preparing: [] }
        }
        return { ...state, preparing: state.preparing.filter(c => selected.includes(c.messageId)), awaitingResponse: [] }
      }
      case 'assistant/message':
        return event.surfaceOp === 'append' && (state.preparing.length || state.awaitingResponse.length)
          ? { ...state, preparing: [], awaitingResponse: [] } : state
      case 'turn/end': {
        const kind = event.data.reason.kind
        const failed = (kind === 'error' || kind === 'interrupted') && state.preparing.length
          ? [...state.failed, ...state.preparing] : state.failed
        return {
          ...state, turnOpen: false, preparing: [], awaitingResponse: [], failed,
          ids: failed === state.failed ? state.ids : failed.map(c => c.requestId),
          unknown: kind === 'interrupted' && state.awaitingResponse.length
            ? [...new Set([...state.unknown, ...state.awaitingResponse])] : state.unknown,
        }
      }
      default:
        return state
    }
  },
  wire: {
    summary: false,
    viewSchema: z.array(requestIdSchema).readonly(),
    view: (state: FailedPromptClaims) => state.ids,
  },
} satisfies ProjectionDefinition<'failedPromptClaims', FailedPromptClaims>
