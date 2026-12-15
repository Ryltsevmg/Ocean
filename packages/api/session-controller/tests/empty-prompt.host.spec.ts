/** Empty prompt admission over the real AgentLoop and the Session Remote owner. */
import { Context } from '@deepseek-ai/cordis'
import AgentLoop from '@ocean/ocean-agent-loop'
import { mountAgentLoopTestDependencies } from '@ocean/ocean-agent-loop-testkit'
import { createUserMessage, LlmError } from '@ocean/ocean-llm'
import { SessionId } from '@ocean/ocean-session'
import { expect, it, onTestFinished, vi } from 'vitest'
import { MockAdapter, textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import type { SessionPromptRequest, SessionRequestId } from '../src/types.ts'
import { createSessionTestRemote, testSessionPersistence } from './test-remote.ts'

async function setup(success = false) {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(AgentLoop, { agents: [] })
  const fail = (): never => { throw new LlmError('busy', 'SERVER') }
  const adapter = new MockAdapter(success ? [textResponse('first'), textResponse('second')] : [fail, fail, textResponse('done')])
  ctx.effect(() => ctx.llm.registerAdapter(['mock'], adapter))
  const remote = await createSessionTestRemote(ctx, { defaultModelSelection: () => ({ provider: 'mock', model: 'mock' }), cwd: '/workspace' })
  const agent = await ctx.agentLoop.create(SessionId('empty-prompt'), { provider: 'mock', model: 'mock' })
  const request = (id: string, mode: SessionPromptRequest['mode'] = 'queue'): SessionPromptRequest => ({
    sessionId: agent.id, requestId: id as SessionRequestId, content: [], mode,
  })
  return { ctx, remote, agent, adapter, request }
}

it('wakes a saved human queue explicitly and preserves its original FIFO and identities', async () => {
  const { remote, agent, adapter, request } = await setup(true)
  const rows = ['first', 'second'].map(text => createUserMessage({
    content: [{ type: 'text', text }], source: { kind: 'user', rpcId: request(text).requestId },
  }))
  for (const message of rows) agent.send(message, 'next-turn', false)
  expect(adapter.requests).toHaveLength(0)
  const resume = { sessionId: agent.id, itemId: rows[1]!.id, action: { kind: 'resume' as const } }
  expect(await remote.updateQueue(resume)).toMatchObject({ ok: true, value: { accepted: true } })
  await agent.whenIdle()
  const events = agent.session.snapshotEvents()
  const users = events.flatMap(event => event.type === 'user/message' ? [event.data.id] : [])
  expect(users).toEqual(rows.map(row => row.id))
  const inserted = events.flatMap(event => event.type === 'agent/inbox/spliced' ? event.data.inserted.map(row => row.id) : [])
  expect(inserted).toEqual(users)
  expect(adapter.requests).toHaveLength(2)
  await expect(remote.updateQueue(resume)).resolves.toMatchObject({ ok: false })
  expect(adapter.requests).toHaveLength(2)
})

it('records empty retry user messages without duplicate requests', async () => {
  const { remote, agent, adapter, request } = await setup()
  agent.followup(createUserMessage({ content: [{ type: 'text', text: 'original task' }], source: { kind: 'user' } }))
  await agent.whenIdle()
  const first = request('continue-1')
  expect((await remote.prompt(first)).ok).toBe(true)
  await agent.whenIdle()
  expect(adapter.requests).toHaveLength(2)
  expect((await remote.prompt(first)).ok).toBe(true)
  await agent.whenIdle()
  expect(adapter.requests).toHaveLength(2)
  expect((await remote.prompt(request('continue-2'))).ok).toBe(true)
  await agent.whenIdle()
  expect(adapter.requests).toHaveLength(3)
  const events = agent.session.snapshotEvents()
  const messages = events.flatMap(event => event.type === 'user/message' && event.data.source.kind === 'user' ? [event.data] : [])
  expect(messages).toHaveLength(1)
  const retries = events.flatMap(event => event.type === 'user/message' && event.data.source.kind === 'retry' ? [event.data] : [])
  expect(retries).toHaveLength(2)
  expect(retries).toMatchObject([
    { content: [], source: { kind: 'retry', rpcId: 'continue-1' } },
    { content: [], source: { kind: 'retry', rpcId: 'continue-2' } },
  ])
  const controls = events.flatMap(event => event.type === 'agent/inbox/spliced' ? event.data.inserted : [])
    .filter(message => message.source.kind === 'retry')
  expect(retries.map(retry => retry.id)).toEqual(controls.map(control => control.id))
  expect(adapter.requests[1]!.messages.filter(message => message.role === 'user').map(message => message.content))
    .toEqual([[{ type: 'text', text: 'original task' }], []])
  expect(adapter.requests[2]!.messages.filter(message => message.role === 'user').map(message => message.content))
    .toEqual([[{ type: 'text', text: 'original task' }], [], []])
  expect(events.flatMap(event => event.type === 'turn/end' ? [event.data.reason.kind] : [])).toEqual(['error', 'error', 'completed'])
  expect(events.filter(event => event.type === 'turn/start')).toHaveLength(3)
  expect((await remote.prompt(request('after-completion'))).ok).toBe(false)
})

it('refuses empty fresh sessions, steering, queued human input and maintenance without waking work', async () => {
  const { remote, agent, adapter, request } = await setup()
  expect((await remote.prompt(request('empty-fresh'))).ok).toBe(false)
  expect(adapter.requests).toHaveLength(0)
  agent.followup(createUserMessage({ content: [{ type: 'text', text: 'original task' }], source: { kind: 'user' } }))
  await agent.whenIdle()
  expect((await remote.prompt(request('empty-steer', 'steer'))).ok).toBe(false)
  const pending = createUserMessage({ content: [{ type: 'text', text: 'queued' }], source: { kind: 'user' } })
  agent.inbox.append('next-turn', pending)
  expect((await remote.prompt(request('empty-queued'))).ok).toBe(false)
  agent.inbox.clear()
  agent.inject(pending)
  expect((await remote.prompt(request('empty-steering'))).ok).toBe(false)
  agent.inbox.clear()
  await agent.runMaintenance(async () => {
    expect((await remote.prompt(request('empty-maintenance'))).ok).toBe(false)
  })
  expect(adapter.requests).toHaveLength(1)
})

it('consumes injected context with the empty prompt', async () => {
  const { ctx, remote, agent, adapter, request } = await setup()
  agent.followup(createUserMessage({ content: [{ type: 'text', text: 'original task' }], source: { kind: 'user' } }))
  await agent.whenIdle()
  agent.inject(createUserMessage({ content: [{ type: 'text', text: 'approval context' }], source: { kind: 'user-approval' } }))
  agent.model.select({ provider: 'mock', model: 'changed' })
  expect((await remote.prompt(request('empty-context'))).ok).toBe(true)
  await agent.whenIdle()
  expect(adapter.requests).toHaveLength(2)
  expect(JSON.stringify(adapter.requests[1]!.messages)).toContain('approval context')
  expect(adapter.requests[1]!.model).toBe('changed')
  expect(agent.inbox.nextStep).toHaveLength(0)
  expect(ctx.sessionProjections.snapshot(agent.session).values.conversationContinuation).not.toBeNull()
})

it('deduplicates empty continuation after claim and before user-message admission', async () => {
  const { ctx, remote, agent, adapter, request } = await setup()
  agent.followup(createUserMessage({ content: [{ type: 'text', text: 'original task' }], source: { kind: 'user' } }))
  await agent.whenIdle()
  const claimed = Promise.withResolvers<undefined>()
  const release = Promise.withResolvers<undefined>()
  onTestFinished(() => { release.resolve(undefined) })
  ctx.on('agent/pre-step', async ({ messages }, next) => {
    if (messages.some(message => message.source.kind === 'retry')) {
      claimed.resolve(undefined)
      await release.promise
    }
    return next()
  })
  const continuation = request('continue-once')
  expect((await remote.prompt(continuation)).ok).toBe(true)
  await claimed.promise
  expect(agent.inbox.nextTurn).toEqual([])
  expect(agent.session.snapshotEvents().some(event => event.type === 'user/message' && event.data.source.kind === 'retry')).toBe(false)
  expect((await remote.prompt(continuation)).ok).toBe(true)
  release.resolve(undefined)
  await agent.whenIdle()
  expect(adapter.requests).toHaveLength(2)
  expect(agent.session.snapshotEvents().flatMap(event => event.type === 'agent/inbox/spliced' ? event.data.inserted : [])
    .filter(message => message.source.kind === 'retry')).toHaveLength(1)
})

it('waits for the checkpoint on initial admission and on replay after a failed write', async () => {
  const { ctx, remote, agent, request } = await setup()
  const entered = Promise.withResolvers<undefined>()
  const gate = Promise.withResolvers<undefined>()
  let flushes = 0
  ctx.on('session/flush', async () => {
    flushes++
    if (flushes === 1) throw new Error('disk unavailable')
    entered.resolve(undefined)
    await gate.promise
  })
  const input = { ...request('durable-input'), content: [{ type: 'text' as const, text: 'keep this message' }] }
  expect(await remote.prompt(input)).toMatchObject({ ok: false, error: { code: 'session/prompt-checkpoint-failed' } })
  let acknowledged = false
  const replay = remote.prompt(input).then((result) => { acknowledged = result.ok })
  await entered.promise
  expect(acknowledged).toBe(false)
  gate.resolve(undefined)
  await replay
  expect(acknowledged).toBe(true)
  expect(flushes).toBe(2)
  expect(agent.session.snapshotEvents().filter(event => event.type === 'agent/inbox/spliced'
    && event.data.inserted.some(message => message.source.kind === 'user' && 'rpcId' in message.source && message.source.rpcId === input.requestId))).toHaveLength(1)
})

it('reports an unconfirmed prompt when the configured store has no checkpoint listener', async () => {
  const { ctx, remote, request } = await setup()
  ctx.provide('sessionPersistence', testSessionPersistence(ctx, {}) as never)
  const input = { ...request('missing-writer'), content: [{ type: 'text' as const, text: 'save this' }] }
  expect(await remote.prompt(input)).toMatchObject({
    ok: false, error: { code: 'session/prompt-checkpoint-failed', details: { requestId: input.requestId } },
  })
})

it('retries the saved prompt exactly once after failed step preparation', async () => {
  const { ctx, remote, agent, adapter, request } = await setup()
  const entered = Promise.withResolvers<undefined>()
  const release = Promise.withResolvers<undefined>()
  const dispose = ctx.on('agent/pre-step', async () => {
    entered.resolve(undefined)
    await release.promise
    throw new Error('workspace unavailable')
  })
  onTestFinished(() => { release.resolve(undefined) })
  const input = { ...request('saved'), content: [{ type: 'text' as const, text: 'original' }] }
  expect((await remote.prompt(input)).ok).toBe(true)
  await entered.promise
  expect((await remote.prompt(input)).ok).toBe(true)
  release.resolve(undefined)
  await agent.whenIdle()
  dispose()
  const ids = () => ctx.sessionProjections.snapshot(agent.session, ['failedPromptClaims']).values.failedPromptClaims
  expect(ids()).toEqual([input.requestId])
  expect(adapter.requests).toHaveLength(0)
  const read = ctx.sessionQuery.readEvent.bind(ctx.sessionQuery)
  vi.spyOn(ctx.sessionQuery, 'readEvent').mockImplementationOnce(async (address) => {
    const window = await read(address)
    if (window.target.type !== 'agent/inbox/spliced') throw new Error('Expected the original insertion')
    return { ...window, target: { ...window.target, data: { ...window.target.data, inserted: [] } } }
  })
  expect(await remote.prompt(input)).toMatchObject({ ok: false, error: { code: 'gateway/internal' } })
  expect(ids()).toEqual([input.requestId])
  const changed = { ...input, content: [{ type: 'text' as const, text: 'replacement' }], mode: 'steer' as const }
  expect((await Promise.all([remote.prompt(changed), remote.prompt(request('saved'))])).every(result => result.ok)).toBe(true)
  await agent.whenIdle()
  expect((await remote.prompt(input)).ok).toBe(true)
  await agent.whenIdle()
  expect(ids()).toEqual([])
  expect(adapter.requests).toHaveLength(1)
  expect(adapter.requests[0]!.messages.filter(m => m.role === 'user').map(m => m.content)).toEqual([input.content])
  expect(agent.session.snapshotEvents().filter(e => e.type === 'user/message' && e.data.source.kind === 'user')).toHaveLength(1)
})

it('recovers an opened step when request preparation fails before admitting its user message', async () => {
  const { ctx, remote, agent, adapter, request } = await setup()
  const stop = ctx.on('agent/request', async () => { throw new Error('could not prepare request') })
  const input = { ...request('before-admission'), content: [{ type: 'text' as const, text: 'original' }] }
  expect((await remote.prompt(input)).ok).toBe(true)
  await agent.whenIdle()
  stop()
  expect(ctx.sessionProjections.snapshot(agent.session, ['failedPromptClaims']).values.failedPromptClaims).toEqual([input.requestId])
  expect(adapter.requests).toHaveLength(0)
  expect((await remote.prompt({ ...input, content: [] })).ok).toBe(true)
  await agent.whenIdle()
  expect(adapter.requests).toHaveLength(1)
  expect(adapter.requests[0]!.messages.filter(m => m.role === 'user').map(m => m.content)).toEqual([input.content])
})

it('reports an interrupted admitted request without dispatching a second model request', async () => {
  const { remote, agent, adapter, request } = await setup()
  const input = request('outcome-unknown')
  const message = createUserMessage({
    content: [{ type: 'text', text: 'saved' }], source: { kind: 'user', rpcId: input.requestId },
  })
  agent.session.append('agent/inbox/spliced', { target: 'next-turn', inserted: [message], start: 0 })
  agent.session.append('turn/start', { turn: 1 })
  agent.session.append('agent/inbox/spliced', { target: 'next-turn', inserted: [], start: 0, removedCount: 1 })
  agent.session.append('step/start', { turn: 1, step: 1, inputMessageIds: [message.id] })
  agent.session.append('user/message', message, { surfaceOp: 'append' })
  agent.session.append('step/end', { turn: 1, step: 1 })
  agent.session.append('turn/end', { turn: 1, reason: { kind: 'interrupted' } })
  const before = agent.session.seq
  for (const result of await Promise.all([remote.prompt(input), remote.prompt(input)])) {
    expect(result).toMatchObject({ ok: false, error: { code: 'session/prompt-outcome-unknown', details: { requestId: input.requestId } } })
  }
  expect(agent.session.seq).toBe(before)
  expect(adapter.requests).toEqual([])
})

it.each(['reject', 'cancel'] as const)('keeps an explicit %s final for repeated prompt IDs', async (outcome) => {
  const { ctx, remote, agent, adapter, request } = await setup()
  const entered = Promise.withResolvers<undefined>()
  const release = Promise.withResolvers<undefined>()
  onTestFinished(() => { release.resolve(undefined) })
  const stop = ctx.on('agent/pre-step', async () => {
    entered.resolve(undefined)
    await release.promise
    return { kind: 'reject' } as const
  })
  const input = { ...request('final'), content: [{ type: 'text' as const, text: 'do not replay' }] }
  expect((await remote.prompt(input)).ok).toBe(true)
  await entered.promise
  if (outcome === 'cancel') agent.cancel({ kind: 'user' })
  release.resolve(undefined)
  await agent.whenIdle()
  stop()
  expect((await remote.prompt(input)).ok).toBe(true)
  await agent.whenIdle()
  expect(adapter.requests).toEqual([])
  expect(ctx.sessionProjections.snapshot(agent.session, ['failedPromptClaims']).values.failedPromptClaims).toEqual([])
  expect(agent.session.snapshotEvents().filter(e => e.type === 'turn/start')).toHaveLength(1)
})

it('requeues a failed steering claim into the next step', async () => {
  const { remote, agent, adapter, request } = await setup(true)
  const input = request('steer-claim')
  const message = createUserMessage({ content: [{ type: 'text', text: 'steer' }], source: { kind: 'user', rpcId: input.requestId } })
  agent.session.append('agent/inbox/spliced', { target: 'next-step', inserted: [message], start: 0 })
  agent.session.append('turn/start', { turn: 1 })
  agent.session.append('agent/inbox/spliced', { target: 'next-step', inserted: [], start: 0, removedCount: 1 })
  agent.session.append('turn/end', { turn: 1, reason: { kind: 'interrupted' } })
  expect((await remote.prompt(input)).ok).toBe(true)
  await agent.whenIdle()
  expect(adapter.requests.at(-1)?.messages.filter(m => m.role === 'user').map(m => m.content)).toEqual([message.content])
  expect(agent.session.snapshotEvents().flatMap(event => event.type === 'user/message' ? [event.data.id] : [])).toEqual([message.id])
})

it('resumes a failed steering claim whose message is already pending in the next-step inbox', async () => {
  const { remote, agent, adapter, request } = await setup(true)
  const input = request('pending-steer')
  const message = createUserMessage({ content: [{ type: 'text', text: 'steer' }], source: { kind: 'user', rpcId: input.requestId } })
  agent.session.append('agent/inbox/spliced', { target: 'next-step', start: 0, inserted: [message] })
  agent.session.append('turn/start', { turn: 1 })
  agent.session.append('agent/inbox/spliced', { target: 'next-step', start: 0, removedCount: 1, inserted: [] })
  agent.session.append('agent/inbox/spliced', { target: 'next-step', start: 0, inserted: [message] })
  agent.session.append('turn/end', { turn: 1, reason: { kind: 'error', error: { message: 'prep failed', code: 'UNKNOWN' } } })
  expect(agent.inbox.nextStep.map(entry => entry.id)).toEqual([message.id])

  expect((await remote.prompt(input)).ok).toBe(true)
  await agent.whenIdle()

  expect(adapter.requests).toHaveLength(1)
  expect(agent.session.snapshotEvents().filter(event => event.type === 'user/message').map(event => event.data.id))
    .toEqual([message.id])
})

it('drops a retry whose failed claim was admitted while its original insertion was read', async () => {
  const { ctx, remote, agent, request } = await setup()
  const stop = ctx.on('agent/pre-step', async () => { throw new Error('pre-step failed') })
  const input = { ...request('retired-while-reading'), content: [{ type: 'text' as const, text: 'original' }] }
  expect((await remote.prompt(input)).ok).toBe(true)
  await agent.whenIdle()
  stop()
  let admittedMessage: ReturnType<typeof createUserMessage> | undefined
  const read = ctx.sessionQuery.readEvent.bind(ctx.sessionQuery)
  vi.spyOn(ctx.sessionQuery, 'readEvent').mockImplementationOnce(async (address) => {
    const window = await read(address)
    if (window.target.type !== 'agent/inbox/spliced') throw new Error('Expected the original insertion')
    admittedMessage = window.target.data.inserted[0]!
    agent.session.append('user/message', admittedMessage, { surfaceOp: 'append' })
    return window
  })

  expect((await remote.prompt({ ...input, content: [] })).ok).toBe(true)
  expect(agent.session.snapshotEvents().filter(event => event.type === 'user/message').map(event => event.data.id))
    .toEqual([admittedMessage!.id])
  expect(agent.inbox.nextTurn.filter(entry => entry.id === admittedMessage!.id)).toHaveLength(1)
})

it('reports a Session disposed while its failed claim was recovered', async () => {
  const { ctx, remote, agent, request } = await setup()
  const input = { ...request('disposed'), content: [{ type: 'text' as const, text: 'original' }] }
  const stop = ctx.on('agent/request', async () => { throw new Error('could not prepare request') })
  expect((await remote.prompt(input)).ok).toBe(true)
  await agent.whenIdle()
  stop()
  const read = ctx.sessionQuery.readEvent.bind(ctx.sessionQuery)
  vi.spyOn(ctx.sessionQuery, 'readEvent').mockImplementationOnce(async (address) => {
    vi.spyOn(ctx.agents, 'get').mockReturnValueOnce(undefined)
    return read(address)
  })
  expect(await remote.prompt({ ...input, content: [] }))
    .toMatchObject({ ok: false, error: { code: 'session/not-found', details: { sessionId: agent.id } } })
})

it('refuses to resume a queued input that no Remote prompt submitted', async () => {
  const { remote, agent } = await setup(true)
  const pending = createUserMessage({ content: [{ type: 'text', text: 'queued' }], source: { kind: 'user' } })
  agent.inbox.append('next-turn', pending)
  expect(await remote.updateQueue({ sessionId: agent.id, itemId: pending.id, action: { kind: 'resume' } }))
    .toMatchObject({ ok: false, error: { code: 'session/queue-resume-unavailable', details: { itemId: pending.id } } })
})

it('refuses to resume a queued input while its Agent runs maintenance', async () => {
  const { remote, agent, request } = await setup(true)
  const row = createUserMessage({ content: [{ type: 'text', text: 'queued' }], source: { kind: 'user', rpcId: request('maintenance').requestId } })
  agent.send(row, 'next-turn', false)
  await agent.runMaintenance(async () => {
    expect(await remote.updateQueue({ sessionId: agent.id, itemId: row.id, action: { kind: 'resume' } }))
      .toMatchObject({ ok: false, error: { code: 'session/queue-resume-unavailable', details: { itemId: row.id } } })
  })
  expect(agent.inbox.nextTurn.map(item => item.id)).toEqual([row.id])
})

it('refuses to resume a queued input consumed while its checkpoint was flushed', async () => {
  const { ctx, remote, agent, request } = await setup(true)
  const row = createUserMessage({ content: [{ type: 'text', text: 'queued' }], source: { kind: 'user', rpcId: request('flushed').requestId } })
  agent.send(row, 'next-turn', false)
  const flush = ctx.sessions.flush.bind(ctx.sessions)
  vi.spyOn(ctx.sessions, 'flush').mockImplementationOnce(async (session) => { agent.inbox.clear(); return flush(session) })
  expect(await remote.updateQueue({ sessionId: agent.id, itemId: row.id, action: { kind: 'resume' } }))
    .toMatchObject({ ok: false, error: { code: 'session/queue-resume-unavailable', details: { itemId: row.id } } })
})

it('reports a failed claim whose insertion no longer targets its queue', async () => {
  const { ctx, remote, agent, request } = await setup()
  const input = { ...request('retargeted'), content: [{ type: 'text' as const, text: 'original' }] }
  const stop = ctx.on('agent/request', async () => { throw new Error('could not prepare request') })
  expect((await remote.prompt(input)).ok).toBe(true)
  await agent.whenIdle()
  stop()
  const read = ctx.sessionQuery.readEvent.bind(ctx.sessionQuery)
  vi.spyOn(ctx.sessionQuery, 'readEvent').mockImplementationOnce(async (address) => {
    const window = await read(address)
    if (window.target.type !== 'agent/inbox/spliced') throw new Error('Expected the original insertion')
    return { ...window, target: { ...window.target, data: { ...window.target.data, target: 'next-step' } } }
  })
  expect(await remote.prompt({ ...input, content: [] })).toMatchObject({ ok: false, error: { code: 'gateway/internal' } })
})
