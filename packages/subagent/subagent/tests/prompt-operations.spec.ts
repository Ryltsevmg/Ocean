import { describe, expect, it } from 'vitest'
import { brandString } from '@ocean/ocean-brand'
import type { MessageId } from '@ocean/ocean-llm/brand'
import { SessionSeq } from '@ocean/ocean-session'
import type { SessionEvent } from '@ocean/ocean-session'
import {
  subagentPromptOperationsProjectionDefinition,
} from '../src/prompt-operations.ts'
import type { PromptOperationsState } from '../src/prompt-operations.ts'
import type { SubagentPromptOperationId } from '../src/control-types.ts'

const OP = brandString<SubagentPromptOperationId>('relay-op-1')
const OTHER_OP = brandString<SubagentPromptOperationId>('relay-op-2')

function state(): PromptOperationsState {
  return subagentPromptOperationsProjectionDefinition.init()
}

function apply(state: PromptOperationsState, event: SessionEvent): PromptOperationsState {
  return subagentPromptOperationsProjectionDefinition.apply(state, event)
}

function relayMessage(operationId: SubagentPromptOperationId, messageId: string, seq: number): SessionEvent {
  return {
    type: 'user/message',
    data: {
      id: brandString<MessageId>(messageId),
      content: [{ type: 'text' as const, text: 'relay text' }],
      source: { kind: 'user', operationId },
    },
    seq: SessionSeq(seq),
    time: seq,
  } as unknown as SessionEvent
}

function directMessage(messageId: string, seq: number): SessionEvent {
  return {
    type: 'user/message',
    data: {
      id: brandString<MessageId>(messageId),
      content: [{ type: 'text' as const, text: 'direct input' }],
      source: { kind: 'user' },
    },
    seq: SessionSeq(seq),
    time: seq,
  } as unknown as SessionEvent
}

describe('Subagent prompt operations projection', () => {
  it('starts empty and ignores non-message events and plain user messages', () => {
    const empty = state()
    expect(empty.accepted).toEqual([])
    const afterTurn = apply(empty, {
      type: 'turn/start', data: {}, seq: SessionSeq(0), time: 0,
    } as unknown as SessionEvent)
    expect(afterTurn).toBe(empty)
    const afterDirect = apply(empty, directMessage('m-1', 0))
    expect(afterDirect).toBe(empty)
  })

  it('records consumed relay operations with their message identities', () => {
    let current = state()
    current = apply(current, relayMessage(OP, 'm-1', 0))
    current = apply(current, relayMessage(OTHER_OP, 'm-2', 1))
    expect(current.accepted).toEqual([
      { operationId: OP, messageId: 'm-1' },
      { operationId: OTHER_OP, messageId: 'm-2' },
    ])
  })

  it('tolerates a re-recorded operation with the same message and rejects a second identity', () => {
    const once = apply(state(), relayMessage(OP, 'm-1', 0))
    expect(apply(once, relayMessage(OP, 'm-1', 1))).toBe(once)
    expect(() => apply(once, relayMessage(OP, 'm-2', 2)))
      .toThrow(/recorded with two different messages/)
  })

  it('validates recorded state through the schema, branding raw identities', () => {
    const parsed = subagentPromptOperationsProjectionDefinition.stateSchema.parse({
      accepted: [{ operationId: 'raw-op', messageId: 'raw-message' }],
    })
    expect(parsed.accepted).toEqual([{ operationId: 'raw-op', messageId: 'raw-message' }])
    expect(() => subagentPromptOperationsProjectionDefinition.stateSchema.parse({
      accepted: [{ operationId: 'raw-op', messageId: 'raw-message', extra: true }],
    })).toThrow()
    expect(() => subagentPromptOperationsProjectionDefinition.stateSchema.parse({
      accepted: [{ operationId: '', messageId: 'raw-message' }],
    })).toThrow()
    expect(() => subagentPromptOperationsProjectionDefinition.stateSchema.parse({
      accepted: [{ operationId: 'raw-op', messageId: '' }],
    })).toThrow()
    expect(() => subagentPromptOperationsProjectionDefinition.stateSchema.parse({ accepted: [], unexpected: 1 })).toThrow()
  })
})
