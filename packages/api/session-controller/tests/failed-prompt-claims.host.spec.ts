/** Failure eligibility across checkpoint cuts, mixed inbox destinations and forked input. */
import { createAssistantMessage, createUserMessage } from '@ocean/ocean-llm'
import { interruptedTurnClosers, Session, SessionId, SessionLogOffset } from '@ocean/ocean-session'
import { expect, it } from 'vitest'
import { failedPromptClaimsDefinition as projection } from '../src/failed-prompt-claims.ts'
import type { SessionRequestId } from '../src/types.ts'

it('recovers the same original insertions after an interrupted proposal at every checkpoint cut', () => {
  const session = Session.create(SessionId('interrupted'))
  const first = createUserMessage({ content: [{ type: 'text', text: 'steering' }], source: { kind: 'user', rpcId: 'a' as SessionRequestId } })
  const second = createUserMessage({ content: [{ type: 'text', text: 'queued' }], source: { kind: 'user', rpcId: 'b' as SessionRequestId } })
  session.append('agent/inbox/spliced', { target: 'next-step', start: 0, inserted: [first] })
  session.append('agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: [second] })
  session.append('turn/start', { turn: 1 })
  for (const target of ['next-step', 'next-turn'] as const) {
    session.append('agent/inbox/spliced', { target, start: 0, removedCount: 1, inserted: [] })
  }
  session.append('turn/end', { turn: 1, reason: { kind: 'interrupted' } })
  const log = session.snapshotEvents()
  const init = projection.init(session.header, SessionLogOffset(0))
  const complete = log.reduce(projection.apply, init)
  expect(complete.ids).toEqual(['a', 'b'])
  expect(complete.failed).toMatchObject([{ target: 'next-step', messageId: first.id }, { target: 'next-turn', messageId: second.id }])
  expect(JSON.stringify(complete)).not.toContain('steering')
  for (let cut = 0; cut <= log.length; cut++) {
    const prefix = log.slice(0, cut).reduce(projection.apply, init)
    const restored = projection.stateSchema.parse(JSON.parse(JSON.stringify(prefix)))
    expect(log.slice(cut).reduce(projection.apply, restored)).toEqual(complete)
  }
  expect(log.reduce(projection.apply, projection.init(session.header, SessionLogOffset(log.length))).ids).toEqual([])
})

it.each([
  { scenario: 'selected', retryable: ['missing'], unknown: ['saved'] },
  { scenario: 'legacy', retryable: [], unknown: ['saved', 'missing', 'omitted'] },
  { scenario: 'answered', retryable: [], unknown: [] },
])('recovers an interrupted $scenario step across all checkpoint cuts', ({ scenario, retryable, unknown }) => {
  const messages = ['saved', 'missing', 'omitted'].map(id => createUserMessage({
    content: [{ type: 'text', text: id }], source: { kind: 'user', rpcId: id as SessionRequestId },
  }))
  const session = Session.create(SessionId('opened-step'))
  session.append('agent/inbox/spliced', { target: 'next-step', start: 0, inserted: messages })
  session.append('turn/start', { turn: 1 })
  session.append('agent/inbox/spliced', { target: 'next-step', start: 0, removedCount: 3, inserted: [] })
  session.append('step/start', {
    turn: 1, step: 1, ...scenario === 'legacy' ? {} : { inputMessageIds: messages.slice(0, 2).map(m => m.id) },
  })
  session.append('user/message', messages[0]!, { surfaceOp: 'append' })
  if (scenario === 'answered') {
    session.append('user/message', messages[1]!, { surfaceOp: 'append' })
    session.append('assistant/message', { turn: 1, step: 1, stream: [], message: createAssistantMessage({
      source: { provider: 'local', model: 'mock' }, content: [{ type: 'text', text: 'answered' }],
    }) }, { surfaceOp: 'append' })
  }
  const prefix = session.snapshotEvents()
  const log = [...prefix, ...interruptedTurnClosers(prefix)]
  const init = projection.init(session.header, SessionLogOffset(0))
  const complete = log.reduce(projection.apply, init)
  expect(complete.ids).toEqual(retryable)
  expect(complete.unknown).toEqual(unknown)
  for (let cut = 0; cut <= log.length; cut++) {
    const state = log.slice(0, cut).reduce(projection.apply, init)
    const restored = projection.stateSchema.parse(JSON.parse(JSON.stringify(state)))
    expect(log.slice(cut).reduce(projection.apply, restored)).toEqual(complete)
  }
  const inherited = log.reduce(projection.apply, projection.init(session.header, SessionLogOffset(prefix.length)))
  expect(inherited.unknown).toEqual([])
  expect(inherited.ids).toEqual([])
})

it('forgets a failed claim once its message is admitted or its request is re-spliced', () => {
  const first = createUserMessage({ content: [{ type: 'text', text: 'first' }], source: { kind: 'user', rpcId: 'a' as SessionRequestId } })
  const second = createUserMessage({ content: [{ type: 'text', text: 'second' }], source: { kind: 'user', rpcId: 'b' as SessionRequestId } })
  const third = createUserMessage({ content: [{ type: 'text', text: 'third' }], source: { kind: 'user', rpcId: 'c' as SessionRequestId } })
  const session = Session.create(SessionId('retired-claims'))
  const fold = () => session.snapshotEvents().reduce(projection.apply, projection.init(session.header, SessionLogOffset(0)))
  session.append('agent/inbox/spliced', { target: 'next-step', start: 0, inserted: [first, second, third] })
  session.append('turn/start', { turn: 1 })
  session.append('agent/inbox/spliced', { target: 'next-step', start: 0, removedCount: 3, inserted: [] })
  session.append('turn/end', { turn: 1, reason: { kind: 'interrupted' } })
  expect(fold()).toMatchObject({ failed: [{ requestId: 'a' }, { requestId: 'b' }, { requestId: 'c' }], ids: ['a', 'b', 'c'], unknown: [] })
  session.append('user/message', second, { surfaceOp: 'append' })
  expect(fold()).toMatchObject({ failed: [{ requestId: 'a' }, { requestId: 'c' }], ids: ['a', 'c'], unknown: [] })
  session.append('agent/inbox/spliced', { target: 'next-step', start: 0, inserted: [first] })
  expect(fold()).toMatchObject({ failed: [{ requestId: 'c' }], ids: ['c'], unknown: [] })
  session.append('user/message', third, { surfaceOp: 'append' })
  expect(fold()).toMatchObject({ failed: [], ids: [], unknown: [] })
})

it('records an inherited admitted message by id', () => {
  const message = createUserMessage({ content: [{ type: 'text', text: 'inherited' }], source: { kind: 'user', rpcId: 'a' as SessionRequestId } })
  const session = Session.create(SessionId('inherited-admission'))
  session.append('user/message', message, { surfaceOp: 'append' })
  session.append('turn/start', { turn: 1 })
  const log = session.snapshotEvents()
  const inherited = log.reduce(projection.apply, projection.init(session.header, SessionLogOffset(log.length)))
  expect(inherited).toMatchObject({ inheritedIds: [message.id], failed: [], ids: [] })
})
