import { Context } from '@deepseek-ai/cordis'
import { Peer } from '@ocean/ocean-client-connection'
import TypertGatewayService, {
  type PendingInteractionInfo,
  type TypertRemoteEventDispatch,
  type TypertRemoteEventInvocation,
  type TypertRemoteEventOutcome,
} from '@ocean/ocean-api-gateway'
import RemoteAccessService, { type RemoteAccessCondition } from '@ocean/ocean-api-remote-access'
import { brandString } from '@ocean/ocean-brand'
import type { SessionId } from '@ocean/ocean-session/types'
import type { PeerScope, Principal, RemoteInvocation } from '@ocean/ocean-typert-protocol'
import TypertRegistry from '@ocean/ocean-typert-registry'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PendingInteractionsService } from '../src/pending-interactions.ts'
import type { PendingInteractionFrame } from '../src/types.ts'

declare module '@ocean/ocean-typert-protocol' {
  interface PrincipalMap {
    'test-pending': { readonly kind: 'test-pending'; readonly name: string }
  }
}

const roots: Context[] = []
afterEach(async () => { await Promise.all(roots.splice(0).map(ctx => ctx.fiber.dispose())) })
const REMOTE_HOST = { home: '/home/fixture' } as const
const agentId = (id: string): string => id
function ownerPeer(ctx: Context): PeerScope { return new Peer(ctx, { principal: { kind: 'owner' } }) }
function peerFor(ctx: Context, principal: Principal): PeerScope { return new Peer(ctx, { principal }) }
async function *toAsync<T>(values: readonly T[]): AsyncIterable<T> { yield *values }

class RemoteEventSourceProbe {
  private readonly pending: TypertRemoteEventDispatch[] = []
  private wake: (() => void) | undefined
  readonly source = async function *(this: RemoteEventSourceProbe, signal: AbortSignal): AsyncIterable<TypertRemoteEventDispatch> {
    const abort = (): void => { this.wake?.() }
    signal.addEventListener('abort', abort, { once: true })
    try {
      while (!signal.aborted) {
        while (this.pending.length) yield this.pending.shift()!
        if (signal.aborted) return
        await new Promise<void>((resolve) => { this.wake = resolve })
        this.wake = undefined
      }
    } finally { signal.removeEventListener('abort', abort) }
  }.bind(this)
  push(event: TypertRemoteEventDispatch): void { this.pending.push(event); this.wake?.() }
}

function pendingInvocation(context: Context, signal?: AbortSignal, prompt = 'private', identity = 's1') {
  const subject = { ctx: context }
  const result = Promise.withResolvers<TypertRemoteEventOutcome>()
  const dispatch: TypertRemoteEventInvocation = {
    event: 'fixture/approval', request: { prompt, agent: subject, ...(signal === undefined ? {} : { signal }) },
    context: { value: context, subject, agentId: identity }, resolve: result.resolve, reject: result.reject,
  }
  return { dispatch, outcome: result.promise }
}

async function setup(_transport: boolean): Promise<{ ctx: Context }> {
  const ctx = new Context()
  roots.push(ctx)
  await ctx.plugin(TypertRegistry)
  await ctx.plugin(RemoteAccessService)
  await ctx.plugin(TypertGatewayService)
  await ctx.plugin(PendingInteractionsService)
  return { ctx }
}

describe('pending interactions', () => {
  it('streams a passive pending interaction baseline through the in-process Gateway', async () => {
    const { ctx } = await setup(false)
    const source = new RemoteEventSourceProbe()
    const unregister = ctx.typertGateway.registerRemoteEvents(source.source, REMOTE_HOST)
    const abort = new AbortController()
    try {
      const stream = await ctx.typertGateway.stream({ namespace: 'pendingInteractions', method: 'observe', args: {}, peer: ownerPeer(ctx), signal: abort.signal })
      const iterator = stream[Symbol.asyncIterator]()
      try {
        await expect(iterator.next()).resolves.toEqual({ done: false, value: { type: 'baseline', entries: [] } })
      } finally { abort.abort(); await iterator.return?.() }
    } finally { abort.abort(); await unregister() }
  })

  it('streams passive identities for added and settled interactions without request data', async () => {
    const { ctx } = await setup(false)
    const source = new RemoteEventSourceProbe()
    const unregister = ctx.typertGateway.registerRemoteEvents(source.source, REMOTE_HOST)
    const streamAbort = new AbortController()
    const interactionAbort = new AbortController()
    const pending = pendingInvocation(ctx.extend(), interactionAbort.signal, 'private prompt', agentId('s1'))
    const outcome = pending.outcome.catch(() => undefined)
    try {
      const stream = await ctx.typertGateway.stream({ namespace: 'pendingInteractions', method: 'observe', args: {}, peer: ownerPeer(ctx), signal: streamAbort.signal })
      const iterator = stream[Symbol.asyncIterator]()
      try {
        expect((await iterator.next()).value).toEqual({ type: 'baseline', entries: [] })
        source.push({ ...pending.dispatch, event: 'approval/request' })
        const added = await iterator.next()
        const id = ctx.typertGateway.getPendingInteractions()[0]?.id
        expect(added.value).toEqual({ type: 'added', entry: { id, sessionId: 's1', kind: 'approval' } })
        interactionAbort.abort()
        await outcome
        expect((await iterator.next()).value).toEqual({ type: 'removed', id })
      } finally { streamAbort.abort(); await iterator.return?.() }
    } finally { interactionAbort.abort(); streamAbort.abort(); await unregister(); await outcome }
  })

  it('filters pending metadata per session and suppresses denied tombstones', async () => {
    const { ctx } = await setup(false)
    const source = new RemoteEventSourceProbe()
    const unregister = ctx.typertGateway.registerRemoteEvents(source.source, REMOTE_HOST)
    const streamAbort = new AbortController()
    const firstAbort = new AbortController()
    const secondAbort = new AbortController()
    const first = pendingInvocation(ctx.extend(), firstAbort.signal, 'private-1', agentId('s1'))
    const second = pendingInvocation(ctx.extend(), secondAbort.signal, 'private-2', agentId('s2'))
    const outcomes = Promise.all([first.outcome.catch(() => undefined), second.outcome.catch(() => undefined)])
    const peer = peerFor(ctx, { kind: 'test-pending', name: 'pending' })
    let allowFirst = true
    let allowSecond = false
    ctx.remoteAccess.registerPolicy('test-pending', {
      bindings: () => [
        { role: { name: 'observe', resource: 'global', actions: ['pendingInteractions/observe'] }, resource: { kind: 'global' } },
        { role: { name: 'observe-session', resource: 'session', actions: ['pendingInteractions/observe'] },
          resource: { kind: 'session', id: brandString<SessionId>('s1') },
          condition: () => allowFirst ? { kind: 'allow' as const } : { kind: 'deny' as const, reason: 'no-allow' } },
        { role: { name: 'observe-session', resource: 'session', actions: ['pendingInteractions/observe'] },
          resource: { kind: 'session', id: brandString<SessionId>('s2') },
          condition: () => allowSecond ? { kind: 'allow' as const } : { kind: 'deny' as const, reason: 'no-allow' } },
      ],
    })
    try {
      source.push({ ...first.dispatch, event: 'approval/request' })
      source.push({ ...second.dispatch, event: 'user-questions/request' })
      await vi.waitFor(() => { expect(ctx.typertGateway.getPendingInteractions()).toHaveLength(2) })
      const firstId = ctx.typertGateway.getPendingInteractions()[0]!.id
      const stream = await ctx.typertGateway.wireStream.open('pendingInteractions/observe', { args: {} }, toAsync([]), peer, streamAbort.signal)
      const iterator = stream[Symbol.asyncIterator]()
      try {
        expect((await iterator.next()).value).toEqual({ type: 'baseline', entries: [{ id: firstId, sessionId: 's1', kind: 'approval' }] })
        allowFirst = false
        firstAbort.abort()
        await first.outcome.catch(() => undefined)
        const third = pendingInvocation(ctx.extend(), undefined, 'private-3', agentId('s2'))
        allowSecond = true
        source.push({ ...third.dispatch, event: 'user-questions/request' })
        try {
          const added = await iterator.next()
          expect(added.value).toMatchObject({ type: 'added', entry: { sessionId: 's2', kind: 'question' } })
          expect(added.value).not.toHaveProperty('id', firstId)
        } finally { await unregister(); await third.outcome.catch(() => undefined) }
      } finally { streamAbort.abort(); await iterator.return?.() }
    } finally { firstAbort.abort(); secondAbort.abort(); streamAbort.abort(); await unregister(); await outcomes }
  })

  it('bounds reentrant pending inventory changes without yielding stale metadata', async () => {
    const { ctx } = await setup(false)
    const source = new RemoteEventSourceProbe()
    const unregister = ctx.typertGateway.registerRemoteEvents(source.source, REMOTE_HOST)
    const abort = new AbortController()
    const pending = pendingInvocation(ctx.extend(), abort.signal, 'private', agentId('s1'))
    const outcome = pending.outcome.catch(() => undefined)
    source.push({ ...pending.dispatch, event: 'approval/request' })
    await vi.waitFor(() => { expect(ctx.typertGateway.getPendingInteractions()).toHaveLength(1) })
    const original = ctx.typertGateway.getPendingInteractions.bind(ctx.typertGateway)
    const inventory = vi.spyOn(ctx.typertGateway, 'getPendingInteractions').mockImplementation(() => {
      const items = original()
      abort.abort()
      return items
    })
    const guest = peerFor(ctx, { kind: 'test-pending', name: 'unstable' })
    ctx.remoteAccess.registerPolicy('test-pending', { globalActions: new Set(['pendingInteractions/observe']), bindings: () => [] })
    const control = new AbortController()
    try {
      const stream = await ctx.typertGateway.wireStream.open('pendingInteractions/observe', { args: {} }, toAsync([]), guest, control.signal)
      const iterator = stream[Symbol.asyncIterator]()
      try {
        expect((await iterator.next()).value).toEqual({ type: 'baseline', entries: [] })
        expect(inventory.mock.calls.length).toBeGreaterThan(1)
      } finally { control.abort(); await iterator.return?.() }
    } finally { inventory.mockRestore(); abort.abort(); control.abort(); await unregister(); await outcome }
  })

  it('uses the exact Peer for each session authorization', async () => {
    const { ctx } = await setup(false)
    const source = new RemoteEventSourceProbe()
    const unregister = ctx.typertGateway.registerRemoteEvents(source.source, REMOTE_HOST)
    const eventAbort = new AbortController()
    const pending = pendingInvocation(ctx.extend(), eventAbort.signal, 'private', agentId('s1'))
    const outcome = pending.outcome.catch(() => undefined)
    source.push({ ...pending.dispatch, event: 'approval/request' })
    await vi.waitFor(() => { expect(ctx.typertGateway.getPendingInteractions()).toHaveLength(1) })
    const principal = { kind: 'test-pending', name: 'same' } as const
    const first = peerFor(ctx, principal)
    const second = peerFor(ctx, principal)
    ctx.remoteAccess.registerPolicy('test-pending', {
      bindings: (_principal, peer) => [
        { role: { name: 'observe', resource: 'global', actions: ['pendingInteractions/observe'] }, resource: { kind: 'global' } },
        ...(peer === first ? [{ role: { name: 'session', resource: 'session' as const, actions: ['pendingInteractions/observe' as const] },
          resource: { kind: 'session' as const, id: brandString<SessionId>('s1') } }] : []),
      ],
    })
    const abort = new AbortController()
    try {
      const open = async (peer: PeerScope) => (await ctx.typertGateway.wireStream.open('pendingInteractions/observe', { args: {} }, toAsync([]), peer, abort.signal))[Symbol.asyncIterator]()
      const a = await open(first)
      const b = await open(second)
      try {
        expect((await a.next()).value).toMatchObject({ type: 'baseline', entries: [{ sessionId: 's1', kind: 'approval' }] })
        expect((await b.next()).value).toEqual({ type: 'baseline', entries: [] })
      } finally { abort.abort(); await a.return?.(); await b.return?.() }
    } finally { abort.abort(); eventAbort.abort(); await unregister(); await outcome }
  })

  it('rechecks earlier baseline grants after a later policy callback revokes them', async () => {
    const { ctx } = await setup(false)
    const source = new RemoteEventSourceProbe()
    const unregister = ctx.typertGateway.registerRemoteEvents(source.source, REMOTE_HOST)
    const abort = new AbortController()
    const pending = ['s1', 's2'].map((id) => {
      const item = pendingInvocation(ctx.extend(), abort.signal, 'private', agentId(id))
      source.push({ ...item.dispatch, event: 'approval/request' })
      return item.outcome.catch(() => undefined)
    })
    await vi.waitFor(() => { expect(ctx.typertGateway.getPendingInteractions()).toHaveLength(2) })
    const guest = peerFor(ctx, { kind: 'test-pending', name: 'reentrant' })
    let allowFirst = true
    ctx.remoteAccess.registerPolicy('test-pending', { bindings: () => [
      { role: { name: 'observe', resource: 'global', actions: ['pendingInteractions/observe'] }, resource: { kind: 'global' } },
      { role: { name: 'observe-session', resource: 'session', actions: ['pendingInteractions/observe'] },
        resource: { kind: 'session', id: brandString<SessionId>('s1') },
        condition: () => allowFirst ? { kind: 'allow' as const } : { kind: 'deny' as const, reason: 'no-allow' } },
      { role: { name: 'observe-session', resource: 'session', actions: ['pendingInteractions/observe'] },
        resource: { kind: 'session', id: brandString<SessionId>('s2') },
        condition: () => { allowFirst = false; return { kind: 'allow' as const } } },
    ] })
    const control = new AbortController()
    try {
      const stream = await ctx.typertGateway.wireStream.open('pendingInteractions/observe', { args: {} }, toAsync([]), guest, control.signal)
      const iterator = stream[Symbol.asyncIterator]()
      try { expect((await iterator.next()).value).toMatchObject({ type: 'baseline', entries: [{ sessionId: 's2' }] }) }
      finally { control.abort(); await iterator.return?.() }
    } finally { control.abort(); abort.abort(); await unregister(); await Promise.all(pending) }
  })

  it('terminates after sixteen synchronous inventory changes during pending reads', async () => {
    const { ctx } = await setup(false)
    const source = new RemoteEventSourceProbe()
    const unregister = ctx.typertGateway.registerRemoteEvents(source.source, REMOTE_HOST)
    const pending = Array.from({ length: 16 }, () => {
      const abort = new AbortController()
      const event = pendingInvocation(ctx.extend(), abort.signal, 'private', agentId('s1'))
      source.push({ ...event.dispatch, event: 'approval/request' })
      return { abort, event, outcome: event.outcome.catch(() => undefined) }
    })
    await vi.waitFor(() => { expect(ctx.typertGateway.getPendingInteractions()).toHaveLength(16) })
    const guest = peerFor(ctx, { kind: 'test-pending', name: 'unstable' })
    let reads = 0
    ctx.remoteAccess.registerPolicy('test-pending', { globalActions: new Set(['pendingInteractions/observe']), bindings: () => [] })
    const original = ctx.typertGateway.getPendingInteractions.bind(ctx.typertGateway)
    const spy = vi.spyOn(ctx.typertGateway, 'getPendingInteractions').mockImplementation(() => {
      const result = original()
      pending[reads++]?.abort.abort()
      return result
    })
    const abort = new AbortController()
    try {
      const stream = await ctx.typertGateway.wireStream.open('pendingInteractions/observe', { args: {} }, toAsync([]), guest, abort.signal)
      const iterator = stream[Symbol.asyncIterator]()
      try {
        await expect(iterator.next()).rejects.toMatchObject({ code: 'pending-interactions/snapshot-unstable',
          details: { endpoint: 'pendingInteractions/observe' } })
        expect(reads).toBe(16)
      } finally { abort.abort(); await iterator.return?.() }
    } finally {
      spy.mockRestore(); abort.abort(); for (const item of pending) item.abort.abort()
      await unregister(); await Promise.all(pending.map(item => item.outcome))
    }
  })

  it('closes a pending interaction stream when its exact Peer is disposed', async () => {
    const { ctx } = await setup(false)
    const peer = peerFor(ctx, { kind: 'owner' })
    const abort = new AbortController()
    const stream = await ctx.typertGateway.wireStream.open('pendingInteractions/observe', { args: {} }, toAsync([]), peer, abort.signal)
    const iterator = stream[Symbol.asyncIterator]()
    try {
      expect((await iterator.next()).value).toEqual({ type: 'baseline', entries: [] })
      const waiting = iterator.next()
      await peer.dispose()
      await expect(waiting).rejects.toMatchObject({ code: 'gateway/cancelled' })
    } finally { abort.abort(); await iterator.return?.() }
  })

  it('ends a pending interaction stream when its owning service unloads', async () => {
    const ctx = new Context()
    roots.push(ctx)
    await ctx.plugin(TypertRegistry)
    await ctx.plugin(RemoteAccessService)
    await ctx.plugin(TypertGatewayService)
    const service = ctx.plugin(PendingInteractionsService)
    await service
    const abort = new AbortController()
    const stream = await ctx.typertGateway.wireStream.open('pendingInteractions/observe', { args: {} }, toAsync([]), ownerPeer(ctx), abort.signal)
    const iterator = stream[Symbol.asyncIterator]()
    try {
      expect((await iterator.next()).value).toEqual({ type: 'baseline', entries: [] })
      const waiting = iterator.next()
      await service.dispose()
      await expect(waiting).resolves.toEqual({ done: true, value: undefined })
    } finally { abort.abort(); await iterator.return?.() }
  })

})

const GENERATION: Principal = { kind: 'test-pending', name: 'generation' }
const NEVER = new AbortController().signal
type Observe = AsyncIterator<PendingInteractionFrame>

/** Allow the observe action on every fixture session; `condition` decides per session. */
function allowSessions(ctx: Context, condition?: RemoteAccessCondition<'session'>): void {
  ctx.remoteAccess.registerPolicy('test-pending', { bindings: () => [
    { role: { name: 'observe', resource: 'global', actions: ['pendingInteractions/observe'] }, resource: { kind: 'global' } },
    ...['s1', 's2', 's3'].map(id => ({
      role: { name: 'observe-session', resource: 'session' as const, actions: ['pendingInteractions/observe'] as const },
      resource: { kind: 'session' as const, id: brandString<SessionId>(id) }, ...(condition === undefined ? {} : { condition }),
    })),
  ] })
}

interface Fixture {
  readonly ctx: Context
  /** Queue one approval for `id`; aborting the result settles the interaction. */
  readonly push: (id: string) => AbortController
  readonly observe: (signal?: AbortSignal) => Observe
  /** Wait until the Host reports exactly `count` pending interactions. */
  readonly ready: (count: number) => Promise<void>
  readonly close: () => Promise<void>
}

async function generationFixture(): Promise<Fixture> {
  const { ctx } = await setup(false)
  const source = new RemoteEventSourceProbe()
  const unregister = ctx.typertGateway.registerRemoteEvents(source.source, REMOTE_HOST)
  const pending = new Map<AbortController, Promise<unknown>>()
  const real = ctx.typertGateway.getPendingInteractions.bind(ctx.typertGateway)
  return {
    ctx,
    push(id) {
      const abort = new AbortController()
      const item = pendingInvocation(ctx.extend(), abort.signal, 'private', agentId(id))
      pending.set(abort, item.outcome.catch(() => undefined))
      source.push({ ...item.dispatch, event: 'approval/request' })
      return abort
    },
    observe(signal = NEVER) {
      const invocation: RemoteInvocation = {
        request: { namespace: 'pendingInteractions', method: 'observe', args: {} },
        service: 'pendingInteractions', peer: peerFor(ctx, GENERATION), signal,
        uplink: <In>(): AsyncIterable<In> => ({ [Symbol.asyncIterator]: () => ({ next: async () => ({ done: true, value: undefined }) }) }),
      }
      return ctx.extend({ invocation }).pendingInteractions.observe(signal)[Symbol.asyncIterator]()
    },
    ready: count => vi.waitFor(() => { expect(real()).toHaveLength(count) }),
    close: async () => {
      for (const abort of pending.keys()) abort.abort()
      await unregister()
      await Promise.all(pending.values())
    },
  }
}

const added = (sessionId: string) => ({ done: false, value: { type: 'added', entry: { sessionId, kind: 'approval' } } })
const ENDED = { done: true, value: undefined }

/** Count decideForPeer calls per session; `onDecision` runs before a session's Nth decision. */
function decisionsBySession(
  ctx: Context, onDecision: (session: string, count: number) => void,
): { readonly denied: Set<string>; restore: () => void } {
  const decide = ctx.remoteAccess.decideForPeer.bind(ctx.remoteAccess)
  const counts = new Map<string, number>()
  const denied = new Set<string>()
  const spy = vi.spyOn(ctx.remoteAccess, 'decideForPeer').mockImplementation((peer, request) => {
    const resource = request.resources[0]
    const session = resource?.kind === 'session' ? String(resource.id) : ''
    const count = (counts.get(session) ?? 0) + 1
    counts.set(session, count)
    onDecision(session, count)
    return denied.has(session) ? { kind: 'deny', reason: 'withdrawn' } : decide(peer, request)
  })
  return { denied, restore: () => { spy.mockRestore() } }
}

describe('pending interaction generations', () => {
  it('refuses a stream opened outside a Remote invocation', async () => {
    const { ctx } = await setup(false)
    await expect(ctx.pendingInteractions.observe(NEVER)[Symbol.asyncIterator]().next())
      .rejects.toThrow('pending interactions require an invocation Peer')
  })

  it('ends without a baseline for a Peer disposed before the stream opened', async () => {
    const f = await generationFixture()
    try {
      const peer = peerFor(f.ctx, GENERATION)
      await peer.dispose()
      const invocation: RemoteInvocation = {
        request: { namespace: 'pendingInteractions', method: 'observe', args: {} },
        service: 'pendingInteractions', peer, signal: NEVER,
        uplink: <In>(): AsyncIterable<In> => ({ [Symbol.asyncIterator]: () => ({ next: async () => ({ done: true, value: undefined }) }) }),
      }
      expect(await f.ctx.extend({ invocation }).pendingInteractions.observe(NEVER)[Symbol.asyncIterator]().next()).toEqual(ENDED)
    } finally { await f.close() }
  })

  it('ends after a change once the generation is cancelled while the changed inventory is read', async () => {
    const f = await generationFixture()
    allowSessions(f.ctx)
    const control = new AbortController()
    const original = f.ctx.typertGateway.getPendingInteractions.bind(f.ctx.typertGateway)
    let cancelOnRead = false
    const inventory = vi.spyOn(f.ctx.typertGateway, 'getPendingInteractions').mockImplementation(() => {
      if (cancelOnRead) control.abort()
      return original()
    })
    f.push('s1')
    const stream = f.observe(control.signal)
    try {
      await f.ready(1)
      expect((await stream.next()).value).toMatchObject({ type: 'baseline', entries: [{ sessionId: 's1' }] })
      cancelOnRead = true
      f.push('s2')
      expect(await stream.next()).toEqual(ENDED)
    } finally { inventory.mockRestore(); control.abort(); await stream.return?.(); await f.close() }
  })

  it('ends without a baseline once the generation is cancelled while the current identities are read', async () => {
    const f = await generationFixture()
    allowSessions(f.ctx)
    const control = new AbortController()
    const original = f.ctx.typertGateway.getPendingInteractions.bind(f.ctx.typertGateway)
    let reads = 0
    const inventory = vi.spyOn(f.ctx.typertGateway, 'getPendingInteractions').mockImplementation(() => {
      if (++reads === 2) control.abort()
      return original()
    })
    f.push('s1')
    const stream = f.observe(control.signal)
    try {
      await f.ready(1)
      expect(await stream.next()).toEqual(ENDED)
    } finally { inventory.mockRestore(); control.abort(); await stream.return?.(); await f.close() }
  })

  it('ends without a baseline once the generation is cancelled while its grants are rechecked', async () => {
    const f = await generationFixture()
    allowSessions(f.ctx)
    const control = new AbortController()
    const { restore } = decisionsBySession(f.ctx, (_session, count) => { if (count === 2) control.abort() })
    f.push('s1')
    const stream = f.observe(control.signal)
    try {
      await f.ready(1)
      expect(await stream.next()).toEqual(ENDED)
    } finally { restore(); control.abort(); await stream.return?.(); await f.close() }
  })

  it('omits an interaction that settles while the current identities are confirmed', async () => {
    const f = await generationFixture()
    allowSessions(f.ctx)
    const original = f.ctx.typertGateway.getPendingInteractions.bind(f.ctx.typertGateway)
    let reads = 0
    f.push('s1')
    const second = f.push('s2')
    const inventory = vi.spyOn(f.ctx.typertGateway, 'getPendingInteractions').mockImplementation(() => {
      if (++reads === 2) second.abort()
      return original()
    })
    const stream = f.observe()
    try {
      await f.ready(2)
      expect((await stream.next()).value).toMatchObject({ type: 'baseline', entries: [{ sessionId: 's1' }] })
    } finally { inventory.mockRestore(); await stream.return?.(); await f.close() }
  })

  it('ignores pending interactions of other event kinds', async () => {
    const f = await generationFixture()
    allowSessions(f.ctx)
    const original = f.ctx.typertGateway.getPendingInteractions.bind(f.ctx.typertGateway)
    // A Host plugin may forward an interactive event kind this service does not project.
    const inventory = vi.spyOn(f.ctx.typertGateway, 'getPendingInteractions').mockImplementation(() => {
      const items = original()
      return items.length === 0 ? items : [...items, { ...items[0]!, event: 'fixture/other' } satisfies PendingInteractionInfo]
    })
    f.push('s1')
    const stream = f.observe()
    try {
      await f.ready(1)
      expect((await stream.next()).value).toEqual({ type: 'baseline', entries: [expect.objectContaining({ sessionId: 's1', kind: 'approval' })] })
    } finally { inventory.mockRestore(); await stream.return?.(); await f.close() }
  })

  it('ends between added frames once the generation is cancelled', async () => {
    const f = await generationFixture()
    allowSessions(f.ctx)
    const control = new AbortController()
    f.push('s1')
    f.push('s2')
    const stream = f.observe(control.signal)
    try {
      expect((await stream.next()).value).toMatchObject({ type: 'baseline', entries: [] })
      await f.ready(2)
      expect(await stream.next()).toMatchObject(added('s1'))
      control.abort()
      expect(await stream.next()).toEqual(ENDED)
    } finally { control.abort(); await stream.return?.(); await f.close() }
  })

  it('ends between removed frames once the generation is cancelled', async () => {
    const f = await generationFixture()
    allowSessions(f.ctx)
    const control = new AbortController()
    const first = f.push('s1')
    const second = f.push('s2')
    const stream = f.observe(control.signal)
    try {
      await f.ready(2)
      expect((await stream.next()).value).toMatchObject({ type: 'baseline', entries: [{ sessionId: 's1' }, { sessionId: 's2' }] })
      first.abort()
      second.abort()
      expect((await stream.next()).value).toMatchObject({ type: 'removed' })
      control.abort()
      expect(await stream.next()).toEqual(ENDED)
    } finally { control.abort(); await stream.return?.(); await f.close() }
  })

  it('rereads after another interaction settles while an added frame is in flight, keeping the frames already sent', async () => {
    const f = await generationFixture()
    allowSessions(f.ctx)
    f.push('s1')
    const second = f.push('s2')
    const stream = f.observe()
    try {
      expect((await stream.next()).value).toMatchObject({ type: 'baseline', entries: [] })
      await f.ready(2)
      expect(await stream.next()).toMatchObject(added('s1'))
      second.abort()
      const pending = stream.next()
      f.push('s3')
      await expect(pending).resolves.toMatchObject(added('s3'))
    } finally { await stream.return?.(); await f.close() }
  })

  it.each([['re-authorized', 3], ['confirmed', 4], ['rechecked', 5]] as const)(
    'rereads after another interaction settles while an added entry is %s', async (_step, decision) => {
      const f = await generationFixture()
      allowSessions(f.ctx)
      const first = f.push('s1')
      f.push('s2')
      const { restore } = decisionsBySession(f.ctx, (session, count) => { if (session === 's2' && count === decision) first.abort() })
      const stream = f.observe()
      try {
        expect((await stream.next()).value).toMatchObject({ type: 'baseline', entries: [] })
        await f.ready(2)
        expect(await stream.next()).toMatchObject(added('s1'))
        expect(await stream.next()).toMatchObject(added('s2'))
        expect((await stream.next()).value).toMatchObject({ type: 'removed' })
        const pending = stream.next()
        f.push('s3')
        await expect(pending).resolves.toMatchObject(added('s3'))
      } finally { restore(); await stream.return?.(); await f.close() }
    })

  it('skips an added entry whose grant a policy callback revoked while an added frame was in flight', async () => {
    const f = await generationFixture()
    const revoked = new Set<string>()
    allowSessions(f.ctx, request => revoked.has(String(request.resource.id)) ? { kind: 'deny', reason: 'no-allow' } : { kind: 'allow' })
    f.push('s1')
    f.push('s2')
    const stream = f.observe()
    try {
      expect((await stream.next()).value).toMatchObject({ type: 'baseline', entries: [] })
      await f.ready(2)
      expect(await stream.next()).toMatchObject(added('s1'))
      revoked.add('s2')
      f.push('s2')
      const skipped = stream.next()
      f.push('s3')
      await expect(skipped).resolves.toMatchObject(added('s3'))
    } finally { await stream.return?.(); await f.close() }
  })

  it('skips an added entry whose grant the check after its presence read withdraws', async () => {
    const f = await generationFixture()
    allowSessions(f.ctx)
    const { denied, restore } = decisionsBySession(f.ctx, (session, count) => { if (session === 's2' && count === 5) denied.add(session) })
    f.push('s1')
    f.push('s2')
    const stream = f.observe()
    try {
      expect((await stream.next()).value).toMatchObject({ type: 'baseline', entries: [] })
      await f.ready(2)
      expect(await stream.next()).toMatchObject(added('s1'))
      const skipped = stream.next()
      f.push('s3')
      await expect(skipped).resolves.toMatchObject(added('s3'))
    } finally { restore(); await stream.return?.(); await f.close() }
  })

  it('skips an added entry whose grant the second check withdraws', async () => {
    const f = await generationFixture()
    allowSessions(f.ctx)
    const { denied, restore } = decisionsBySession(f.ctx, (session, count) => { if (session === 's2' && count === 4) denied.add(session) })
    // The fourth decision of s2 is its second check in the added loop.
    f.push('s1')
    const stream = f.observe()
    try {
      expect((await stream.next()).value).toMatchObject({ type: 'baseline', entries: [] })
      expect(await stream.next()).toMatchObject(added('s1'))
      f.push('s2')
      const skipped = stream.next()
      f.push('s3')
      await expect(skipped).resolves.toMatchObject(added('s3'))
    } finally { restore(); await stream.return?.(); await f.close() }
  })

  it.each([
    { change: 'gone', step: 'confirmed', read: 3 },
    { change: 'gone', step: 'rechecked', read: 4 },
    { change: 'settled', step: 'confirmed', read: 3 },
    { change: 'settled', step: 'rechecked', read: 4 },
  ] as const)('rereads after the added entry is $change while its presence is $step', async ({ change, read }) => {
    const f = await generationFixture()
    allowSessions(f.ctx)
    const original = f.ctx.typertGateway.getPendingInteractions.bind(f.ctx.typertGateway)
    let reads = 0
    let armed = false
    let second: AbortController | undefined
    const inventory = vi.spyOn(f.ctx.typertGateway, 'getPendingInteractions').mockImplementation(() => {
      const items = original()
      if (!armed || second === undefined) return items
      if (++reads === read && change === 'settled') { second.abort(); return items }
      return change === 'gone' && reads >= read ? items.filter(item => item.sessionId !== 's2') : items
    })
    f.push('s1')
    const stream = f.observe()
    try {
      expect((await stream.next()).value).toMatchObject({ type: 'baseline', entries: [] })
      expect(await stream.next()).toMatchObject(added('s1'))
      armed = true
      second = f.push('s2')
      const skipped = stream.next()
      f.push('s3')
      await expect(skipped).resolves.toMatchObject(added('s3'))
    } finally { inventory.mockRestore(); await stream.return?.(); await f.close() }
  })

  it('rereads after another interaction settles while a removed frame is in flight', async () => {
    const f = await generationFixture()
    allowSessions(f.ctx)
    const first = f.push('s1')
    const second = f.push('s2')
    const stream = f.observe()
    try {
      await f.ready(2)
      expect((await stream.next()).value).toMatchObject({ type: 'baseline', entries: [{ sessionId: 's1' }, { sessionId: 's2' }] })
      first.abort()
      expect((await stream.next()).value).toMatchObject({ type: 'removed' })
      second.abort()
      expect((await stream.next()).value).toMatchObject({ type: 'removed' })
      f.push('s3')
      expect(await stream.next()).toMatchObject(added('s3'))
    } finally { await stream.return?.(); await f.close() }
  })

  it('rereads after another interaction settles while a removed entry is re-authorized', async () => {
    const f = await generationFixture()
    allowSessions(f.ctx)
    const first = f.push('s1')
    const second = f.push('s2')
    const { restore } = decisionsBySession(f.ctx, (session, count) => { if (session === 's1' && count === 3) second.abort() })
    const stream = f.observe()
    try {
      await f.ready(2)
      expect((await stream.next()).value).toMatchObject({ type: 'baseline', entries: [{ sessionId: 's1' }, { sessionId: 's2' }] })
      first.abort()
      expect((await stream.next()).value).toMatchObject({ type: 'removed' })
      expect((await stream.next()).value).toMatchObject({ type: 'removed' })
      f.push('s3')
      expect(await stream.next()).toMatchObject(added('s3'))
    } finally { restore(); await stream.return?.(); await f.close() }
  })

  it('suppresses the removal of an entry whose grant was revoked before it settled', async () => {
    const f = await generationFixture()
    const revoked = new Set<string>()
    allowSessions(f.ctx, request => revoked.has(String(request.resource.id)) ? { kind: 'deny', reason: 'no-allow' } : { kind: 'allow' })
    const first = f.push('s1')
    f.push('s2')
    const stream = f.observe()
    try {
      await f.ready(2)
      expect((await stream.next()).value).toMatchObject({ type: 'baseline', entries: [{ sessionId: 's1' }, { sessionId: 's2' }] })
      revoked.add('s1')
      first.abort()
      const pending = stream.next()
      f.push('s3')
      await expect(pending).resolves.toMatchObject(added('s3'))
    } finally { await stream.return?.(); await f.close() }
  })
})
