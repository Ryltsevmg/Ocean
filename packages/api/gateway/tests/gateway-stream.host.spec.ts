import type { Principal } from '@ocean/ocean-typert-protocol'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import type { IncomingMessage } from 'node:http'
import { queryObjects } from 'node:v8'
import { afterEach, describe, expect, it, vi } from 'vitest'
import WebSocket, { type RawData } from 'ws'
import { Context, symbols } from '@deepseek-ai/cordis'
import { apply as applyConnection, inject as connectionInject, serverResponseSchema, type ConnectionConfig, type DeviceScope } from '@ocean/ocean-client-connection'
import { DeviceTokens } from '@ocean/ocean-client-connection/src/device-tokens.ts'
import { DEVICE_SCOPES } from '@ocean/ocean-client-connection/device'
import WebServer from '@ocean/ocean-host-webserver'
import { MAX_TIMER_DELAY_MS } from '@ocean/ocean-timeout'
import type { AppReady } from '@ocean/ocean-cmdline'
import {
  Remote,
  remoteErrorOf,
  TypertRemoteService,
  type InvocationDescriptor,
  type PeerScope,
  type RemoteInvocation,
  type RemoteStream,
  type TypertContextMap,
  type TypertContextWire,
  RemoteError,
} from '@ocean/ocean-typert-protocol'
import TypertRegistry from '@ocean/ocean-typert-registry'
import RemoteAccessService from '@ocean/ocean-api-remote-access'

declare module '@ocean/ocean-typert-protocol' {
  interface RemoteErrorDetailsMap {
    'fixture/rejected': { readonly retryable: boolean }
    'fixture/broken': { readonly count: bigint }
  }
}
import { browserCookie, provideBrowserCredentials } from './browser-credentials.ts'
import TypertGatewayService, {
  TypertGatewayError,
  type Config as GatewayConfig,
  type TypertRemoteEventDispatch,
  type TypertRemoteEventInvocation,
  type TypertRemoteEventOutcome,
} from '@ocean/ocean-api-gateway'
import { z } from 'zod'
import { brandString } from '@ocean/ocean-brand'
import type {
  RemoteEventAgentId,
  RemoteEventClientId,
  RemoteEventDownlinkFrame,
  RemoteEventInvocationFrame,
} from '../src/stream-protocol.ts'
import { ownerPeer, peerFor } from './peer.ts'

vi.mock('node:crypto', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:crypto')>()
  return { ...actual, randomUUID: vi.fn(actual.randomUUID) }
})

const randomUuid = vi.mocked(randomUUID)
const REMOTE_HOST = { home: '/home/fixture' } as const
type AgentWireId = TypertContextWire<TypertContextMap['agent']>
const agentId = (value: string): AgentWireId => value as AgentWireId

class FeedService extends TypertRemoteService {
  readonly signals: AbortSignal[] = []
  readonly peeked: unknown[] = []
  readonly peers: PeerScope[] = []
  readonly windows: RemoteInvocation['uplinkWindow'][] = []
  leftover: AsyncIterator<string> | undefined
  source: Iterable<string> = []
  returns = 0

  constructor(ctx: Context) {
    super(ctx, 'feed')
  }

  @Remote({ mode: 'stream' })
  async *follow(label: string, signal: AbortSignal): AsyncIterable<string> {
    this.signals.push(signal)
    try {
      yield `${label}:ready`
      await new Promise<void>((resolve) => {
        if (signal.aborted) resolve()
        else signal.addEventListener('abort', () => { resolve() }, { once: true })
      })
    } finally {
      this.returns += 1
    }
  }

  @Remote({ mode: 'stream' })
  *sync(label: string): Iterable<string> {
    yield `${label}:one`
    yield `${label}:two`
  }

  @Remote({ mode: 'stream' })
  items(): Iterable<string> {
    return this.source
  }

  @Remote({ mode: 'stream' })
  *invalid(): Iterable<string> {
    yield 42 as unknown as string
  }

  @Remote({ mode: 'stream' })
  *nonJson(): Iterable<unknown> {
    yield 1n
  }

  @Remote({ mode: 'stream' })
  missing(): Iterable<string> {
    return null as unknown as Iterable<string>
  }

  @Remote({ mode: 'stream' })
  *src(label: string): Iterable<string> {
    yield `${label}:src`
  }

  @Remote({ mode: 'stream' })
  abortBeforeOpen(signal: AbortSignal): Iterable<string> {
    if (signal.aborted) throw new Error('fixture observed pre-open cancellation')
    return []
  }

  @Remote({ mode: 'stream' })
  reject(): Iterable<string> {
    throw new RemoteError('fixture/rejected', 'fixture rejected the stream', { retryable: false })
  }

  @Remote({ mode: 'stream' })
  rejectWithNonJsonDetails(): Iterable<string> {
    throw new RemoteError('fixture/broken', 'fixture emitted invalid details', { count: 1n })
  }

  @Remote({ mode: 'stream' })
  async *echo(prefix: string, signal: AbortSignal): RemoteStream<string, string> {
    this.signals.push(signal)
    const invocation = this.invocation()
    this.peers.push(invocation.peer)
    this.windows.push(invocation.uplinkWindow)
    try {
      for await (const item of invocation.uplink<string>()) yield `${prefix}${item}`
    } finally {
      this.returns += 1
    }
  }

  /** Hides the uplink failure so the test proves the Gateway still fails the stream. */
  @Remote({ mode: 'stream' })
  async *swallow(signal: AbortSignal): RemoteStream<string, string> {
    try {
      for await (const item of this.invocation().uplink<string>()) yield item
    } catch {
      // The fixture keeps yielding after the rejected item on purpose.
    }
    yield 'swallowed'
    await abortOf(signal)
  }

  /** Never takes its uplink. */
  @Remote({ mode: 'stream' })
  async *ignore(prefix: string): RemoteStream<string, string> {
    yield `${prefix}:one`
    yield `${prefix}:two`
  }

  /** Keeps the downlink open without reading, and retains the uplink iterator for post-stream reads. */
  @Remote({ mode: 'stream' })
  async *hold(signal: AbortSignal): RemoteStream<string, string> {
    this.leftover = this.invocation().uplink<string>()[Symbol.asyncIterator]()
    yield 'held'
    await abortOf(signal)
  }

  /** Reads before yielding so cancellation races the pending read, then reads once more after the abort. */
  @Remote({ mode: 'stream' })
  async *peek(signal: AbortSignal): RemoteStream<string, string> {
    const iterator = this.invocation().uplink<string>()[Symbol.asyncIterator]()
    const pending = iterator.next().then(result => result, (error: unknown) => error)
    yield 'ready'
    await abortOf(signal)
    this.peeked.push(await pending, await iterator.next().then(result => result, (error: unknown) => error))
  }

  /** Yields once, then blocks on the uplink until the Gateway closes it. */
  @Remote({ mode: 'stream' })
  async *drain(): RemoteStream<string, string> {
    yield 'ready'
    for await (const item of this.invocation().uplink<string>()) yield item
  }

  /** Reads the uplink to its end and then again: an ended uplink reports done on every later read. */
  @Remote({ mode: 'stream' })
  async *rereads(): RemoteStream<string, string> {
    const uplink = this.invocation().uplink<string>()
    for await (const item of uplink) yield item
    for await (const item of uplink) yield `again:${item}`
    yield 'done'
  }

  /** Reports the call context; its descriptor declares no uplink codec, so items arrive as `unknown`. */
  @Remote({ mode: 'stream' })
  async *context(label: string): RemoteStream<string> {
    const invocation = this.invocation()
    this.peers.push(invocation.peer)
    const { namespace, method, args } = invocation.request
    yield `${namespace}/${method}:${invocation.service}:${JSON.stringify(args)}:${label}`
    for await (const item of invocation.uplink()) yield `raw:${JSON.stringify(item)}`
    try {
      invocation.uplink()
    } catch (error) {
      yield error instanceof Error ? error.message : String(error)
    }
  }

  /** SRC-discovered: no descriptor, so uplink items arrive as `unknown`. */
  @Remote({ mode: 'stream' })
  async *srcEcho(prefix: string, signal: AbortSignal): RemoteStream<string, string> {
    void signal
    for await (const item of this.invocation().uplink()) yield `${prefix}${String(item)}`
  }

  unary(label: string): string {
    return label
  }

  /** Reads the uplink inside a unary call: items arrive only while the method runs. */
  async unaryUplink(): Promise<string[]> {
    const items: string[] = []
    for await (const item of this.invocation().uplink<string>()) items.push(item)
    return items
  }

  /** What `ctx.invocation` reads on the Service's own Context, outside any Remote call. */
  invocationOutsideCall(): RemoteInvocation | undefined {
    return this.ctx.invocation
  }

  private invocation(): RemoteInvocation {
    const invocation = this.ctx.invocation
    if (invocation === undefined) throw new Error('fixture method ran outside a Remote call')
    return invocation
  }
}

const roots: Context[] = []

class StartupProbe implements AppReady {
  private ready = false
  private readonly listeners = new Set<() => void>()
  lastListener: (() => void) | undefined

  get pending(): number { return this.listeners.size }

  onReady(listener: () => void): () => void {
    this.lastListener = listener
    if (this.ready) {
      listener()
      return () => {}
    }
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  commit(): void {
    this.ready = true
    for (const listener of this.listeners) listener()
    this.listeners.clear()
  }
}

class RemoteEventSourceProbe {
  readonly source = (signal: AbortSignal): AsyncIterable<TypertRemoteEventDispatch> => {
    this.signal = signal
    return this.iterate(signal)
  }

  signal: AbortSignal | undefined
  private readonly dispatches: TypertRemoteEventDispatch[] = []
  private wake: (() => void) | undefined

  push(dispatch: TypertRemoteEventDispatch): void {
    this.dispatches.push(dispatch)
    this.wake?.()
    this.wake = undefined
  }

  private async *iterate(signal: AbortSignal): AsyncGenerator<TypertRemoteEventDispatch> {
    const aborted = (): void => {
      this.wake?.()
      this.wake = undefined
    }
    signal.addEventListener('abort', aborted, { once: true })
    try {
      while (!signal.aborted) {
        while (this.dispatches.length > 0) {
          yield this.dispatches.shift() as TypertRemoteEventDispatch
        }
        if (signal.aborted) return
        await new Promise<void>((resolve) => { this.wake = resolve })
        this.wake = undefined
      }
    } finally {
      signal.removeEventListener('abort', aborted)
    }
  }
}

interface PendingInvocationProbe {
  readonly dispatch: TypertRemoteEventInvocation
  readonly outcome: Promise<TypertRemoteEventOutcome>
  readonly resolve: (outcome: TypertRemoteEventOutcome) => void
  readonly reject: (reason: unknown) => void
}

function pendingInvocation(
  context: Context,
  signal?: AbortSignal,
  prompt = 'ship',
  identity: unknown = agentId('agent-1'),
): PendingInvocationProbe {
  const subject = { ctx: context }
  const settled = Promise.withResolvers<TypertRemoteEventOutcome>()
  const resolve = vi.fn((outcome: TypertRemoteEventOutcome) => {
    settled.resolve(outcome)
  })
  const reject = vi.fn((reason: unknown) => {
    settled.reject(reason)
  })
  return {
    dispatch: {
      event: 'fixture/approval',
      request: { prompt, agent: subject, ...(signal === undefined ? {} : { signal }) },
      context: { value: context, subject, agentId: identity as string },
      resolve,
      reject,
    },
    outcome: settled.promise,
    resolve,
    reject,
  }
}

afterEach(async () => {
  randomUuid.mockClear()
  await Promise.all(roots.splice(0).map(ctx => ctx.fiber.dispose()))
})

declare module '@ocean/ocean-typert-protocol' {
  interface PrincipalMap {
    /** Test-only non-owner caller that cannot answer forwarded interactions. */
    'test-reader': { readonly kind: 'test-reader'; readonly reader: string }
  }
}

describe('Typert Remote streams', () => {
  it('reports Client event streams without counting a bare WebSocket', async () => {
    const { ctx } = await setup(true)
    const source = new RemoteEventSourceProbe()
    const unregister = ctx.effect(() => ctx.typertGateway.registerRemoteEvents(source.source, REMOTE_HOST))
    expect(ctx.typertGateway.hasLiveClient()).toBe(false)
    expect(await acceptsSocket(ctx)).toBe(true)
    expect(ctx.typertGateway.hasLiveClient()).toBe(false)
    const first = await openEventClient(ctx, 'first-live')
    const second = await openEventClient(ctx, 'second-live')
    expect(ctx.typertGateway.hasLiveClient()).toBe(true)
    const firstClosed = once(first.socket, 'close')
    first.socket.close()
    await firstClosed
    expect(ctx.typertGateway.hasLiveClient()).toBe(true)
    const secondClosed = once(second.socket, 'close')
    second.socket.close()
    await secondClosed
    await vi.waitFor(() => { expect(ctx.typertGateway.hasLiveClient()).toBe(false) })
    await unregister()
  })

  it('ignores cancelled event streams before their paused consumers finish cleanup', async () => {
    const { ctx } = await setup(false)
    const source = new RemoteEventSourceProbe()
    const unregister = ctx.effect(() => ctx.typertGateway.registerRemoteEvents(source.source, REMOTE_HOST))
    const abort = new AbortController()
    const empty = (async function* () {})()
    const events = await ctx.typertGateway.wireStream.open('$events', { args: {} }, empty, ownerPeer(ctx), abort.signal)
    const first = events[Symbol.asyncIterator]()
    await first.next()
    expect(ctx.typertGateway.hasLiveClient()).toBe(true)
    abort.abort()
    expect(ctx.typertGateway.hasLiveClient()).toBe(false)
    const replacement = await ctx.typertGateway.wireStream.open('$events', { args: {} }, empty, ownerPeer(ctx), new AbortController().signal)
    const second = replacement[Symbol.asyncIterator]()
    try {
      await second.next()
      expect(ctx.typertGateway.hasLiveClient()).toBe(true)
      await first.return?.()
      expect(ctx.typertGateway.hasLiveClient()).toBe(true)
      await unregister()
      expect(ctx.typertGateway.hasLiveClient()).toBe(false)
    } finally {
      await unregister()
      await first.return?.()
      await second.return?.()
    }
  })

  it.each([false, true])('accepts WebSockets only after application readiness (already ready: %s)', async (alreadyReady) => {
    const startup = new StartupProbe()
    if (alreadyReady) startup.commit()
    const { ctx } = await setup(true, {}, startup)
    if (!alreadyReady) {
      expect(startup.pending).toBe(1)
      expect(await acceptsSocket(ctx)).toBe(false)
      startup.commit()
    }
    expect(await acceptsSocket(ctx)).toBe(true)
    expect(startup.pending).toBe(0)
  })

  it('withdraws a pending WebSocket startup subscription when the Gateway unloads', async () => {
    const startup = new StartupProbe()
    const { ctx } = await setup(true, {}, startup)
    expect(startup.pending).toBe(1)
    await ctx.fiber.dispose()
    expect(startup.pending).toBe(0)
    // A launcher commit can already hold a copy of the cancelled listener.
    expect(() => { startup.lastListener?.() }).not.toThrow()
    expect(() => { startup.commit() }).not.toThrow()
  })

  it('validates the WebSocket heartbeat timer range, the stream inbox bound, and the compression mode', () => {
    expect(TypertGatewayService.Config({})).toEqual({
      approvalTimeoutMs: 0,
      websocketHeartbeatIntervalMs: 2_000,
      streamInboxBytes: 262_144,
      maxStreamsPerSocket: 256,
      websocketCompression: 'deflate',
    })
    expect(TypertGatewayService.Config({
      websocketHeartbeatIntervalMs: MAX_TIMER_DELAY_MS,
      streamInboxBytes: 1,
      maxStreamsPerSocket: 1,
      websocketCompression: 'none',
    })).toEqual({
      approvalTimeoutMs: 0,
      websocketHeartbeatIntervalMs: MAX_TIMER_DELAY_MS,
      streamInboxBytes: 1,
      maxStreamsPerSocket: 1,
      websocketCompression: 'none',
    })
    for (const websocketHeartbeatIntervalMs of [0, 1.5, MAX_TIMER_DELAY_MS + 1]) {
      expect(() => TypertGatewayService.Config({ websocketHeartbeatIntervalMs })).toThrow()
    }
    for (const streamInboxBytes of [0, 1.5]) {
      expect(() => TypertGatewayService.Config({ streamInboxBytes })).toThrow()
    }
    for (const websocketCompression of ['gzip', 'DEFLATE', '', 1]) {
      expect(() => TypertGatewayService.Config({ websocketCompression } as never)).toThrow()
    }
  })

  it('applies the configured compression mode to the Remote stream carrier', async () => {
    const { ctx } = await setup(true)
    const negotiating = new WebSocket(`ws://127.0.0.1:${String(ctx.webServer.port)}/api/remote.mux`, {
      headers: { cookie: browserCookie(ctx) },
    })
    await once(negotiating, 'open')
    expect(negotiating.extensions).toContain('permessage-deflate')
    negotiating.close()
    await once(negotiating, 'close')

    const plain = await setup(true, { websocketCompression: 'none' })
    const unnegotiated = new WebSocket(`ws://127.0.0.1:${String(plain.ctx.webServer.port)}/api/remote.mux`, {
      headers: { cookie: browserCookie(plain.ctx) },
    })
    await once(unnegotiated, 'open')
    expect(unnegotiated.extensions).toBe('')
    unnegotiated.close()
    await once(unnegotiated, 'close')
  })

  it('opens decoded carrier payloads through the in-process wire adapter', async () => {
    const { ctx } = await setup(false)
    const source = await ctx.typertGateway.wireStream.open(
      'feed/sync',
      { args: { label: 'wire' } },
      toAsync([]),
      ownerPeer(ctx),
      new AbortController().signal,
    )
    await expect(collect(source)).resolves.toEqual(['wire:one', 'wire:two'])

    const echoed = await ctx.typertGateway.wireStream.open(
      'feed/echo',
      { args: { prefix: 'wire:' } },
      toAsync(['a', 'b']),
      ownerPeer(ctx),
      new AbortController().signal,
    )
    await expect(collect(echoed)).resolves.toEqual(['wire:a', 'wire:b'])
  })

  it('delivers uplink items through the in-process carrier and ends on half-close', async () => {
    const { ctx, service } = await setup(false)
    await expect(collect(await ctx.typertGateway.stream({
      peer: ownerPeer(ctx),
      namespace: 'feed', method: 'echo', args: { prefix: '> ' }, uplink: toAsync(['a', 'b']),
    }))).resolves.toEqual(['> a', '> b'])
    expect(service.returns).toBe(1)
    await expect(collect(await ctx.typertGateway.stream({
      peer: ownerPeer(ctx),
      namespace: 'feed', method: 'echo', args: { prefix: 'x' },
    }))).resolves.toEqual([])
    await expect(ctx.typertGateway.invoke({
      peer: ownerPeer(ctx),
      namespace: 'feed', method: 'echo', args: { prefix: 'x' },
    })).rejects.toMatchObject({
      code: 'gateway/signature-invalid',
      message: 'typert gateway: feed/echo: stream Remote methods must be opened through the stream carrier',
    })

    // The caller's iterator is released even when its own return() rejects.
    const returned = vi.fn(async (): Promise<IteratorResult<string>> => {
      throw new Error('fixture release failure')
    })
    const unread: AsyncIterable<string> = {
      [Symbol.asyncIterator]: () => ({
        next: () => new Promise<IteratorResult<string>>(() => {}),
        return: returned,
      }),
    }
    await expect(collect(await ctx.typertGateway.stream({
      peer: ownerPeer(ctx),
      namespace: 'feed', method: 'ignore', args: { prefix: 'i' }, uplink: unread,
    }))).resolves.toEqual(['i:one', 'i:two'])
    await vi.waitFor(() => { expect(returned).toHaveBeenCalledOnce() })
  })

  it('fails a stream whose uplink item fails its codec, even when the method swallows the failure', async () => {
    const { ctx, service } = await setup(false)
    const rejected = await ctx.typertGateway.stream({
      peer: ownerPeer(ctx),
      namespace: 'feed', method: 'echo', args: { prefix: '' }, uplink: toAsync<unknown>(['ok', 1]),
    })
    const iterator = rejected[Symbol.asyncIterator]()
    await expect(iterator.next()).resolves.toEqual({ done: false, value: 'ok' })
    await expect(iterator.next()).rejects.toMatchObject({
      code: 'gateway/input-invalid',
      details: { endpoint: 'feed/echo', field: 'uplink' },
    })
    const signal = service.signals.at(-1)
    expect(signal?.aborted).toBe(true)
    expect(remoteErrorOf(signal?.reason)?.code).toBe('gateway/input-invalid')
    expect(service.returns).toBe(1)

    await expect(collect(await ctx.typertGateway.stream({
      peer: ownerPeer(ctx),
      namespace: 'feed', method: 'swallow', args: {}, uplink: toAsync<unknown>([1]),
    }))).rejects.toMatchObject({ code: 'gateway/input-invalid' })
  })

  it('ends a pending uplink read on cancellation and reports later reads as cancelled', async () => {
    const { ctx, service } = await setup(false)
    const abort = new AbortController()
    const source = await ctx.typertGateway.stream({
      peer: ownerPeer(ctx),
      namespace: 'feed', method: 'peek', args: {}, uplink: neverYielding(), signal: abort.signal,
    })
    const iterator = source[Symbol.asyncIterator]()
    await expect(iterator.next()).resolves.toEqual({ done: false, value: 'ready' })
    const pending = iterator.next()
    abort.abort(new Error('fixture cancellation'))
    await expect(pending).rejects.toThrow('Remote invocation "feed/peek" was aborted')
    await vi.waitFor(() => { expect(service.peeked).toHaveLength(2) })
    expect(service.peeked.map(outcome => remoteErrorOf(outcome)?.code))
      .toEqual(['gateway/cancelled', 'gateway/cancelled'])
  })

  it('drops unread uplink items once the method finishes', async () => {
    const { ctx, service } = await setup(false)
    const abort = new AbortController()
    const source = await ctx.typertGateway.stream({
      peer: ownerPeer(ctx),
      namespace: 'feed', method: 'hold', args: {}, uplink: toAsync(['unread']), signal: abort.signal,
    })
    const iterator = source[Symbol.asyncIterator]()
    await expect(iterator.next()).resolves.toEqual({ done: false, value: 'held' })
    const pending = iterator.next()
    abort.abort(new Error('fixture cancellation'))
    await expect(pending).rejects.toThrow('Remote invocation "feed/hold" was aborted')
    const leftover = service.leftover
    if (leftover === undefined) throw new Error('fixture did not retain its uplink iterator')
    // The unread item is gone; a cancelled stream reports the cancellation on every later read.
    await expect(leftover.next()).rejects.toMatchObject({ code: 'gateway/cancelled' })
    await expect(leftover.return?.()).resolves.toEqual({ done: true, value: undefined })
  })

  it('exposes the call as ctx.invocation, delivers codec-less uplink items as unknown, and hands the uplink out once', async () => {
    const { ctx, service } = await setup(false)
    const caller = peerFor(ctx, { kind: 'owner' })
    await expect(collect(await ctx.typertGateway.stream({
      peer: caller,
      namespace: 'feed', method: 'context', args: { label: 'ctx' }, uplink: toAsync<unknown>([1, { nested: true }]),
    }))).resolves.toEqual([
      'feed/context:feed:{"label":"ctx"}:ctx',
      'raw:1',
      'raw:{"nested":true}',
      'typert gateway: feed/context: invocation.uplink() is available once per call',
    ])
    expect(service.peers.at(-1)?.id).toMatch(/^[0-9a-f-]{36}$/)
    expect(service.invocationOutsideCall()).toBeUndefined()
    await expect(collect(await ctx.typertGateway.stream({
      peer: caller,
      namespace: 'feed', method: 'context', args: { label: 'again' },
    }))).resolves.toHaveLength(2)
    expect(service.peers.at(-1)).toBe(caller)
    expect(service.peers.at(-1)).toBe(service.peers.at(-2))
    await expect(service.peers.at(-1)?.dispose()).resolves.toBeUndefined()

    // Items sent to a method that never takes its uplink wait in the carrier and are dropped when the downlink ends.
    await expect(collect(await ctx.typertGateway.stream({
      peer: ownerPeer(ctx),
      namespace: 'feed', method: 'sync', args: { label: 'closed' }, uplink: toAsync(['unread']),
    }))).resolves.toEqual(['closed:one', 'closed:two'])

    // Without a codec an item still has to be a JSON-safe value.
    await expect(collect(await ctx.typertGateway.stream({
      peer: ownerPeer(ctx),
      namespace: 'feed', method: 'context', args: { label: 'bad' }, uplink: toAsync<unknown>([1n]),
    }))).rejects.toMatchObject({
      code: 'gateway/input-invalid',
      details: { endpoint: 'feed/context', field: 'uplink' },
    })
  })

  it('releases a taken uplink source even when its return() rejects', async () => {
    const { ctx } = await setup(false)
    const abort = new AbortController()
    const returned = vi.fn(async (): Promise<IteratorResult<string>> => {
      throw new Error('fixture release failure')
    })
    const stuck: AsyncIterable<string> = {
      [Symbol.asyncIterator]: () => ({
        next: () => new Promise<IteratorResult<string>>(() => {}),
        return: returned,
      }),
    }
    const source = await ctx.typertGateway.stream({
      peer: ownerPeer(ctx),
      namespace: 'feed', method: 'hold', args: {}, uplink: stuck, signal: abort.signal,
    })
    const iterator = source[Symbol.asyncIterator]()
    await expect(iterator.next()).resolves.toEqual({ done: false, value: 'held' })
    const pending = iterator.next()
    abort.abort(new Error('fixture cancellation'))
    await expect(pending).rejects.toThrow('Remote invocation "feed/hold" was aborted')
    await vi.waitFor(() => { expect(returned).toHaveBeenCalledOnce() })
  })

  it('closes the uplink before returning a method blocked on it', async () => {
    const { ctx } = await setup(false)
    const source = await ctx.typertGateway.stream({
      peer: ownerPeer(ctx),
      namespace: 'feed', method: 'drain', args: {}, uplink: neverYielding(),
    })
    const iterator = source[Symbol.asyncIterator]()
    await expect(iterator.next()).resolves.toEqual({ done: false, value: 'ready' })
    await expect(iterator.return?.()).resolves.toEqual({ done: true, value: undefined })
  })

  it('finishes every pending uplink read when the downlink returns', async () => {
    const { ctx, service } = await setup(false)
    const reads = [
      Promise.withResolvers<IteratorResult<string>>(),
      Promise.withResolvers<IteratorResult<string>>(),
    ]
    let index = 0
    const returned = vi.fn(async (): Promise<IteratorResult<string>> => ({ done: true, value: undefined }))
    const source = await ctx.typertGateway.stream({
      peer: ownerPeer(ctx),
      namespace: 'feed', method: 'hold', args: {},
      uplink: { [Symbol.asyncIterator]: () => ({ next: () => reads[index++]!.promise, return: returned }) },
    })
    const iterator = source[Symbol.asyncIterator]()
    const completed: IteratorResult<string>[] = []
    const pending: Promise<void>[] = []
    try {
      await expect(iterator.next()).resolves.toEqual({ done: false, value: 'held' })
      const uplink = service.leftover!
      pending.push(...reads.map(() => uplink.next().then((result) => { completed.push(result) })))
      await iterator.return?.()
      expect(completed).toEqual([
        { done: true, value: undefined },
        { done: true, value: undefined },
      ])
      expect(returned).toHaveBeenCalledOnce()
    } finally {
      for (const read of reads) read.resolve({ done: true, value: undefined })
      await Promise.all(pending)
      await iterator.return?.()
    }
  })

  it.each(['downlink', 'uplink'] as const)('releases consumed %s read results while the stream stays open', async (direction) => {
    class ReadResult implements IteratorYieldResult<string> {
      readonly done = false
      readonly value = 'item'
    }
    const { ctx, service } = await setup(false)
    service.source = { [Symbol.iterator]: () => ({ next: () => new ReadResult() }) }
    const source = await ctx.typertGateway.stream(direction === 'downlink'
      ? { peer: ownerPeer(ctx), namespace: 'feed', method: 'items', args: {} }
      : {
        peer: ownerPeer(ctx), namespace: 'feed', method: 'echo', args: { prefix: '' },
        uplink: { [Symbol.asyncIterator]: () => ({ next: async () => new ReadResult() }) },
      })
    const iterator = source[Symbol.asyncIterator]()
    try {
      for (const count of [64, 256]) {
        for (let index = 0; index < count; index++) {
          await expect(iterator.next()).resolves.toEqual({ done: false, value: 'item' })
        }
        // queryObjects collects garbage; the suspended read can retain its last result, not the history.
        expect(queryObjects(ReadResult, { format: 'count' })).toBeLessThanOrEqual(2)
      }
    } finally {
      await iterator.return?.()
    }
  })

  it('does not read another downlink item after cancellation between reads', async () => {
    const { ctx, service } = await setup(false)
    const abort = new AbortController()
    const next = vi.fn((): IteratorResult<string> => ({ done: false, value: 'item' }))
    service.source = { [Symbol.iterator]: () => ({ next }) }
    const source = await ctx.typertGateway.stream({
      peer: ownerPeer(ctx),
      namespace: 'feed', method: 'items', args: {}, signal: abort.signal,
    })
    const iterator = source[Symbol.asyncIterator]()
    try {
      await expect(iterator.next()).resolves.toEqual({ done: false, value: 'item' })
      abort.abort(new Error('caller cancelled between reads'))
      await expect(iterator.next()).rejects.toMatchObject({ code: 'gateway/cancelled' })
      expect(next).toHaveBeenCalledOnce()
    } finally {
      await iterator.return?.()
    }
  })

  it.each(['downlink', 'uplink'] as const)('handles a synchronous %s read that aborts and throws', async (direction) => {
    const { ctx, service } = await setup(false)
    const abort = new AbortController()
    const failure = new Error('source aborted and threw')
    const next = (): never => {
      abort.abort(failure)
      throw failure
    }
    service.source = { [Symbol.iterator]: () => ({ next }) }
    const source = await ctx.typertGateway.stream(direction === 'downlink'
      ? { peer: ownerPeer(ctx), namespace: 'feed', method: 'items', args: {}, signal: abort.signal }
      : {
        peer: ownerPeer(ctx), namespace: 'feed', method: 'hold', args: {}, signal: abort.signal,
        uplink: { [Symbol.asyncIterator]: () => ({ next }) },
      })
    const iterator = source[Symbol.asyncIterator]()
    try {
      if (direction === 'uplink') {
        await expect(iterator.next()).resolves.toEqual({ done: false, value: 'held' })
      }
      await expect((direction === 'downlink' ? iterator : service.leftover!).next()).rejects.toBe(failure)
    } finally {
      await iterator.return?.()
    }
  })

  it('reports done on every read after the uplink ended', async () => {
    const { ctx } = await setup(false)
    await expect(collect(await ctx.typertGateway.stream({
      peer: ownerPeer(ctx),
      namespace: 'feed', method: 'rereads', args: {}, uplink: toAsync(['a', 'b']),
    }))).resolves.toEqual(['a', 'b', 'done'])
  })

  it('accepts a top-level undefined uplink item where no codec applies and rejects it where one does', async () => {
    const { ctx } = await setup(false)
    await expect(collect(await ctx.typertGateway.stream({
      peer: ownerPeer(ctx),
      namespace: 'feed', method: 'context', args: { label: 'absent' }, uplink: toAsync<unknown>([undefined, 'x']),
    }))).resolves.toEqual([
      'feed/context:feed:{"label":"absent"}:absent',
      'raw:undefined',
      'raw:"x"',
      'typert gateway: feed/context: invocation.uplink() is available once per call',
    ])
    await expect(collect(await ctx.typertGateway.stream({
      peer: ownerPeer(ctx),
      namespace: 'feed', method: 'echo', args: { prefix: '' }, uplink: toAsync<unknown>([undefined]),
    }))).rejects.toMatchObject({ code: 'gateway/input-invalid', details: { endpoint: 'feed/echo', field: 'uplink' } })
  })

  it('releases the uplink when a unary method is opened through the stream carrier', async () => {
    const { ctx } = await setup(false)
    const returned = vi.fn(async (): Promise<IteratorResult<string>> => ({ value: undefined, done: true }))
    const unread: AsyncIterable<string> = {
      [Symbol.asyncIterator]: () => ({ next: () => new Promise<IteratorResult<string>>(() => {}), return: returned }),
    }
    await expect(ctx.typertGateway.stream({
      peer: ownerPeer(ctx),
      namespace: 'feed', method: 'unary', args: { label: 'a' }, uplink: unread,
    })).rejects.toMatchObject({ code: 'gateway/signature-invalid' })
    await vi.waitFor(() => { expect(returned).toHaveBeenCalledOnce() })
  })

  it('lets a unary method read uplink items while it runs', async () => {
    const { ctx } = await setup(false)
    await expect(ctx.typertGateway.invoke({
      peer: ownerPeer(ctx),
      namespace: 'feed', method: 'unaryUplink', args: {}, uplink: toAsync(['a', 'b']),
    })).resolves.toEqual(['a', 'b'])
  })

  it('derives SRC descriptors whose uplink arrives without a codec', async () => {
    const { ctx } = await setup(false)
    await expect(collect(await ctx.typertGateway.stream({
      peer: ownerPeer(ctx),
      namespace: 'feed', method: 'srcEcho', args: { prefix: 's:' }, uplink: toAsync<unknown>(['a', 2]),
    }))).resolves.toEqual(['s:a', 's:2'])
  })

  it('passes carrier capacity to the invocation and leaves unlimited carriers without a window', async () => {
    const { ctx, service } = await setup(false)
    const window = { maxBytes: 512, frameOverheadBytes: 40 }
    for (const uplinkWindow of [undefined, window]) {
      await expect(collect(await ctx.typertGateway.stream({
        peer: ownerPeer(ctx),
        namespace: 'feed', method: 'echo', args: { prefix: '' }, uplink: toAsync(['a']), uplinkWindow,
      }))).resolves.toEqual(['a'])
    }
    expect(service.windows).toEqual([undefined, window])
  })

  it('reports configured frame capacity and the encoded envelope size for the current stream id', async () => {
    const { ctx, service } = await setup(true, { streamInboxBytes: 512 })
    const socket = new WebSocket(`ws://127.0.0.1:${String(ctx.webServer.port)}/api/remote.mux`, { headers: { cookie: browserCookie(ctx) } })
    await once(socket, 'open')
    try {
      const streamId = '界"window'
      sendOpen(socket, streamId, 'feed/echo', { prefix: '' })
      socket.send(JSON.stringify({ type: 'end', streamId }))
      await vi.waitFor(() => { expect(service.windows).toHaveLength(1) })
      const value = 'line\n界'
      const complete = JSON.stringify({ type: 'item', streamId, value })
      expect(service.windows[0]).toEqual({
        maxBytes: 512, frameOverheadBytes: Buffer.byteLength(complete, 'utf8') - Buffer.byteLength(JSON.stringify(value), 'utf8'),
      })
    } finally {
      socket.close()
      await once(socket, 'close')
    }
  })

  it('echoes uplink frames over the WebSocket carrier and fails misused uplinks per stream', async () => {
    const { ctx, service } = await setup(true)
    const socket = new WebSocket(`ws://127.0.0.1:${String(ctx.webServer.port)}/api/remote.mux`, {
      headers: { cookie: browserCookie(ctx) },
    })
    await once(socket, 'open')
    const frames: Record<string, unknown>[] = []
    socket.on('message', (data) => { frames.push(JSON.parse(rawText(data)) as Record<string, unknown>) })

    sendOpen(socket, 'echo', 'feed/echo', { prefix: '> ' })
    socket.send(JSON.stringify({ type: 'item', streamId: 'echo', value: 'a' }))
    socket.send(JSON.stringify({ type: 'item', streamId: 'echo', value: 'b' }))
    socket.send(JSON.stringify({ type: 'end', streamId: 'echo' }))
    await vi.waitFor(() => {
      expect(frames.filter(frame => frame.streamId === 'echo')).toEqual([
        { type: 'item', streamId: 'echo', value: '> a' },
        { type: 'item', streamId: 'echo', value: '> b' },
        { type: 'end', streamId: 'echo' },
      ])
    })
    expect(service.returns).toBe(1)
    expect(service.peers.at(-1)).toBe(ctx.connection.browserPeer)

    sendOpen(socket, 'rejected', 'feed/echo', { prefix: '' })
    socket.send(JSON.stringify({ type: 'item', streamId: 'rejected', value: 1 }))
    await vi.waitFor(() => {
      expect(frames.find(frame => frame.streamId === 'rejected')).toMatchObject({
        type: 'error',
        error: { code: 'gateway/input-invalid', details: { endpoint: 'feed/echo', field: 'uplink' } },
      })
    })

    // An item frame without value is a top-level undefined item.
    sendOpen(socket, 'absent', 'feed/context', { label: 'w' })
    socket.send(JSON.stringify({ type: 'item', streamId: 'absent' }))
    await vi.waitFor(() => {
      expect(frames).toContainEqual({ type: 'item', streamId: 'absent', value: 'raw:undefined' })
    })

    sendOpen(socket, 'late', 'feed/hold', {})
    await vi.waitFor(() => { expect(frames).toContainEqual({ type: 'item', streamId: 'late', value: 'held' }) })
    socket.send(JSON.stringify({ type: 'end', streamId: 'late' }))
    socket.send(JSON.stringify({ type: 'item', streamId: 'late', value: 'after end' }))
    await vi.waitFor(() => {
      expect(frames.find(frame => frame.streamId === 'late' && frame.type === 'error')).toMatchObject({
        error: { code: 'gateway/protocol', details: { endpoint: 'feed/hold' } },
      })
    })
    expect(socket.readyState).toBe(WebSocket.OPEN)
    socket.close()
    await once(socket, 'close')
  })

  it('fails a stream whose buffered uplink exceeds the configured inbox bytes', async () => {
    const { ctx } = await setup(true, { streamInboxBytes: 64 })
    const socket = new WebSocket(`ws://127.0.0.1:${String(ctx.webServer.port)}/api/remote.mux`, {
      headers: { cookie: browserCookie(ctx) },
    })
    await once(socket, 'open')
    const frames: Record<string, unknown>[] = []
    socket.on('message', (data) => { frames.push(JSON.parse(rawText(data)) as Record<string, unknown>) })

    sendOpen(socket, 'big', 'feed/hold', {})
    await vi.waitFor(() => { expect(frames).toContainEqual({ type: 'item', streamId: 'big', value: 'held' }) })
    socket.send(JSON.stringify({ type: 'item', streamId: 'big', value: 'x'.repeat(128) }))
    await vi.waitFor(() => {
      expect(frames.find(frame => frame.streamId === 'big' && frame.type === 'error')).toMatchObject({
        error: { code: 'gateway/uplink-overflow', details: { endpoint: 'feed/hold' } },
      })
    })
    socket.close()
    await once(socket, 'close')
  })

  it('passes Iterable and AsyncIterable items through and returns the iterator on cancellation', async () => {
    const { ctx, service } = await setup(false)
    const abort = new AbortController()
    const source = await ctx.typertGateway.stream({
      peer: ownerPeer(ctx),
      namespace: 'feed',
      method: 'follow',
      args: { label: 'a' },
      signal: abort.signal,
    })
    const iterator = source[Symbol.asyncIterator]()
    await expect(iterator.next()).resolves.toEqual({ done: false, value: 'a:ready' })
    const pending = iterator.next()
    abort.abort(new Error('fixture cancellation'))
    await expect(pending).rejects.toThrow('Remote invocation "feed/follow" was aborted')
    // A stream's method signal also ends with its Peer, so it follows the caller's signal rather than being it.
    expect(service.signals).toHaveLength(1)
    expect(service.signals[0]?.reason).toBe(abort.signal.reason)
    expect(service.returns).toBe(1)

    await expect(collect(await ctx.typertGateway.stream({
      peer: ownerPeer(ctx),
      namespace: 'feed', method: 'sync', args: { label: 'b' },
    }))).resolves.toEqual(['b:one', 'b:two'])
    await expect(collect(await ctx.typertGateway.stream({
      peer: ownerPeer(ctx),
      namespace: 'feed', method: 'invalid', args: {},
    }))).resolves.toEqual([42])
    await expect(collect(await ctx.typertGateway.stream({
      peer: ownerPeer(ctx),
      namespace: 'feed', method: 'nonJson', args: {},
    }))).resolves.toEqual([1n])
    await expect(ctx.typertGateway.stream({
      peer: ownerPeer(ctx),
      namespace: 'feed', method: 'missing', args: {},
    })).rejects.toMatchObject({ code: 'gateway/result-invalid' })

    await expect(collect(await ctx.typertGateway.stream({
      peer: ownerPeer(ctx),
      namespace: 'feed', method: 'src', args: { label: 'c' },
    }))).resolves.toEqual(['c:src'])

    const abortedBeforeOpen = new AbortController()
    abortedBeforeOpen.abort(new Error('cancelled before open'))
    await expect(ctx.typertGateway.stream({
      peer: ownerPeer(ctx),
      namespace: 'feed', method: 'abortBeforeOpen', args: {}, signal: abortedBeforeOpen.signal,
    })).rejects.toThrow('Remote invocation "feed/abortBeforeOpen" was aborted')

    const abortedBeforeIteration = new AbortController()
    abortedBeforeIteration.abort(new Error('cancelled before iteration'))
    const preCancelled = await ctx.typertGateway.stream({
      peer: ownerPeer(ctx),
      namespace: 'feed', method: 'sync', args: { label: 'ignored' }, signal: abortedBeforeIteration.signal,
    })
    await expect(collect(preCancelled)).rejects.toThrow('Remote invocation "feed/sync" was aborted')
  })

  it('keeps unary and stream invocation modes distinct', async () => {
    const { ctx } = await setup(false)
    await expect(ctx.typertGateway.invoke({
      peer: ownerPeer(ctx),
      namespace: 'feed', method: 'sync', args: { label: 'a' },
    })).rejects.toMatchObject({ code: 'gateway/signature-invalid' } satisfies Partial<TypertGatewayError>)
    await expect(ctx.typertGateway.stream({
      peer: ownerPeer(ctx),
      namespace: 'feed', method: 'unary', args: { label: 'a' },
    })).rejects.toMatchObject({ code: 'gateway/signature-invalid' } satisfies Partial<TypertGatewayError>)
  })

  it('uses the configured WebSocket heartbeat interval', { timeout: 1_000 }, async () => {
    const { ctx } = await setup(true, { websocketHeartbeatIntervalMs: 20 })
    const socket = new WebSocket(`ws://127.0.0.1:${String(ctx.webServer.port)}/api/remote.mux`, {
      headers: { cookie: browserCookie(ctx) },
    })
    const ping = once(socket, 'ping')
    await once(socket, 'open')
    expect((await ping)[0]).toEqual(Buffer.alloc(0))

    socket.close()
    await once(socket, 'close')
  })

  it('multiplexes independent streams over one WebSocket and propagates cancellation', async () => {
    const { ctx, service } = await setup(true)
    const socket = new WebSocket(`ws://127.0.0.1:${String(ctx.webServer.port)}/api/remote.mux`, {
      headers: { cookie: browserCookie(ctx) },
    })
    await once(socket, 'open')
    const frames: Record<string, unknown>[] = []
    socket.on('message', (data) => { frames.push(JSON.parse(rawText(data)) as Record<string, unknown>) })

    sendOpen(socket, 'a', 'feed/follow', { label: 'a' })
    sendOpen(socket, 'b', 'feed/follow', { label: 'b' })
    await vi.waitFor(() => {
      expect(frames).toEqual(expect.arrayContaining([
        { type: 'item', streamId: 'a', value: 'a:ready' },
        { type: 'item', streamId: 'b', value: 'b:ready' },
      ]))
    })
    expect(service.signals.map(signal => signal.aborted)).toEqual([false, false])
    expect(service.returns).toBe(0)

    socket.send(JSON.stringify({ type: 'cancel', streamId: 'a' }))
    await vi.waitFor(() => { expect(service.returns).toBe(1) })
    expect(service.signals[0]?.aborted).toBe(true)
    expect(service.signals[1]?.aborted).toBe(false)

    sendOpen(socket, 'sync', 'feed/sync', { label: 's' })
    sendOpen(socket, 'invalid', 'feed/invalid', {})
    sendOpen(socket, 'non-json', 'feed/nonJson', {})
    sendOpen(socket, 'rejected', 'feed/reject', {})
    await vi.waitFor(() => {
      expect(frames.filter(frame => frame.streamId === 'sync')).toEqual([
        { type: 'item', streamId: 'sync', value: 's:one' },
        { type: 'item', streamId: 'sync', value: 's:two' },
        { type: 'end', streamId: 'sync' },
      ])
      expect(frames.filter(frame => frame.streamId === 'invalid')).toEqual([
        { type: 'item', streamId: 'invalid', value: 42 },
        { type: 'end', streamId: 'invalid' },
      ])
      expect(frames.find(frame => frame.streamId === 'non-json')).toMatchObject({
        type: 'error', error: { code: 'gateway/internal' },
      })
      expect(frames.find(frame => frame.streamId === 'rejected')).toEqual({
        type: 'error',
        streamId: 'rejected',
        error: {
          code: 'fixture/rejected',
          message: 'fixture rejected the stream',
          details: { retryable: false },
        },
      })
    })

    const closed = once(socket, 'close')
    sendOpen(socket, 'broken-error', 'feed/rejectWithNonJsonDetails', {})
    const closeEvent = await closed
    expect(closeEvent[0]).toBe(1011)
    expect(String(closeEvent[1])).toBe('Remote stream failure could not be delivered')
    await vi.waitFor(() => { expect(service.returns).toBe(2) })
    expect(service.signals[1]?.aborted).toBe(true)
  })

  it('keeps uplink frames to a Gateway-owned stream out of the bounded inbox', async () => {
    const { ctx } = await setup(true, { streamInboxBytes: 64 })
    const source = (signal: AbortSignal): AsyncIterable<{ event: string; args: readonly unknown[] }> => (async function *() {
      await new Promise<void>((resolve) => {
        if (signal.aborted) resolve()
        else signal.addEventListener('abort', () => { resolve() }, { once: true })
      })
    })()
    ctx.typertGateway.registerRemoteEvents(source, REMOTE_HOST)

    // An in-process carrier's uplink is returned as soon as the Gateway-owned stream opens.
    const returned = vi.fn(async (): Promise<IteratorResult<unknown>> => ({ value: undefined, done: true }))
    const idle: AsyncIterable<unknown> = {
      [Symbol.asyncIterator]: () => ({ next: () => new Promise<IteratorResult<unknown>>(() => {}), return: returned }),
    }
    const events = await ctx.typertGateway.wireStream.open('$events', { args: {} }, idle, ownerPeer(ctx), new AbortController().signal)
    await vi.waitFor(() => { expect(returned).toHaveBeenCalledOnce() })
    await events[Symbol.asyncIterator]().return?.()

    const socket = new WebSocket(`ws://127.0.0.1:${String(ctx.webServer.port)}/api/remote.mux`, {
      headers: { cookie: browserCookie(ctx) },
    })
    await once(socket, 'open')
    const frames: Record<string, unknown>[] = []
    socket.on('message', (data) => { frames.push(JSON.parse(rawText(data)) as Record<string, unknown>) })
    sendOpen(socket, 'events', '$events', {})
    await vi.waitFor(() => { expect(frames.filter(frame => frame.streamId === 'events')).toHaveLength(1) })
    for (let index = 0; index < 4; index += 1) {
      socket.send(JSON.stringify({ type: 'item', streamId: 'events', value: 'x'.repeat(40) }))
    }
    // A Remote stream opened afterwards on the same socket shows the flood was processed and harmed nothing.
    sendOpen(socket, 'after', 'feed/sync', { label: 'after' })
    await vi.waitFor(() => { expect(frames).toContainEqual({ type: 'end', streamId: 'after' }) })
    expect(frames.filter(frame => frame.streamId === 'events').map(frame => frame.type)).toEqual(['item'])
    socket.close()
    await once(socket, 'close')
  })

  it('carries the registered Remote event source and withdraws its active stream', async () => {
    const { ctx } = await setup(true)
    let sourceSignal: AbortSignal | undefined
    const sourceClosed = vi.fn()
    const publish = Promise.withResolvers<undefined>()
    const source = (signal: AbortSignal): AsyncIterable<{ event: string; args: readonly unknown[] }> => {
      sourceSignal = signal
      return (async function *() {
        try {
          await publish.promise
          yield { event: 'fixture/changed', args: ['settings'] }
          await new Promise<void>((resolve) => {
            if (signal.aborted) resolve()
            else signal.addEventListener('abort', () => { resolve() }, { once: true })
          })
        } finally {
          sourceClosed()
        }
      })()
    }
    const unregister = ctx.typertGateway.registerRemoteEvents(source, REMOTE_HOST)
    expect(() => { ctx.typertGateway.registerRemoteEvents(source, REMOTE_HOST) })
      .toThrow('forwarded Remote event source is already registered')

    const socket = new WebSocket(`ws://127.0.0.1:${String(ctx.webServer.port)}/api/remote.mux`, {
      headers: { cookie: browserCookie(ctx) },
    })
    await once(socket, 'open')
    const frames: Record<string, unknown>[] = []
    socket.on('message', (data) => { frames.push(JSON.parse(rawText(data)) as Record<string, unknown>) })
    sendOpen(socket, 'events', '$events', {})

    await vi.waitFor(() => {
      const eventFrames = frames.filter(frame => frame.streamId === 'events')
      expect(eventFrames).toHaveLength(1)
      expect(eventFrames[0]).toMatchObject({
        type: 'item', streamId: 'events', value: { type: 'ready', host: REMOTE_HOST },
      })
      expect(typeof Reflect.get(eventFrames[0]!.value as object, 'clientId')).toBe('string')
    })
    publish.resolve(undefined)
    await vi.waitFor(() => {
      const eventFrames = frames.filter(frame => frame.streamId === 'events').slice(0, 2)
      expect(eventFrames).toHaveLength(2)
      expect(eventFrames[0]).toMatchObject({
        type: 'item', streamId: 'events', value: { type: 'ready', host: REMOTE_HOST },
      })
      expect(typeof Reflect.get(eventFrames[0]!.value as object, 'clientId')).toBe('string')
      expect(eventFrames[1]).toEqual({
        type: 'item', streamId: 'events', value: {
          type: 'emit', event: 'fixture/changed', args: ['settings'],
        },
      })
    })
    expect(sourceSignal?.aborted).toBe(false)

    await unregister()
    expect(sourceClosed).toHaveBeenCalledOnce()
    await vi.waitFor(() => {
      expect(sourceSignal?.aborted).toBe(true)
      expect(frames).toContainEqual({ type: 'end', streamId: 'events' })
    })

    const unregisterReplacement = ctx.typertGateway.registerRemoteEvents(source, REMOTE_HOST)
    await unregister()
    expect(() => { ctx.typertGateway.registerRemoteEvents(source, REMOTE_HOST) })
      .toThrow('forwarded Remote event source is already registered')
    await unregisterReplacement()
    socket.close()
  })

  it('rejects a scoped dispatch yielded after its Remote event source is withdrawn', async () => {
    const { ctx } = await setup(false)
    const publish = Promise.withResolvers<undefined>()
    const agent = ctx.extend()
    const pending = pendingInvocation(agent)
    const source = (): AsyncIterable<TypertRemoteEventDispatch> => (async function* () {
      await publish.promise
      yield pending.dispatch
    })()
    const unregister = ctx.typertGateway.registerRemoteEvents(source, REMOTE_HOST)
    const rejected = expect(pending.outcome).rejects.toThrow(
      'forwarded Remote event source was removed',
    )

    publish.resolve(undefined)
    await unregister()

    await rejected
    expect(pending.reject).toHaveBeenCalledTimes(1)
    expect(pending.resolve).not.toHaveBeenCalled()
  })

  it('cancels a pending waterfall when its source rejects during removal', async () => {
    const { ctx } = await setup(true)
    const agent = ctx.extend()
    const pending = pendingInvocation(agent, undefined, 'ship', agentId('agent-removal'))
    const rejected = expect(pending.outcome).rejects.toThrow(
      'forwarded Remote event source was removed',
    )
    const unregister = ctx.typertGateway.registerRemoteEvents(signal => (async function* () {
      yield pending.dispatch
      await new Promise<void>((resolve) => {
        if (signal.aborted) resolve()
        else signal.addEventListener('abort', () => { resolve() }, { once: true })
      })
      throw new Error('fixture source rejected during removal')
    })(), REMOTE_HOST)
    const client = await openEventClient(ctx, 'events-removal')
    await vi.waitFor(() => { expect(deliveredInvocation(client)).toBeDefined() })

    await unregister()
    await rejected
    expect(pending.reject).toHaveBeenCalledTimes(1)
    expect(pending.resolve).not.toHaveBeenCalled()
    await vi.waitFor(() => {
      expect(client.frames).toContainEqual({ type: 'end', streamId: client.streamId })
    })
    client.socket.close()
  })

  it('rejects malformed scoped invocations and delegates a released Context', async () => {
    const { ctx } = await setup(false)
    const source = new RemoteEventSourceProbe()
    const unregister = ctx.typertGateway.registerRemoteEvents(source.source, REMOTE_HOST)

    for (const event of [42, ''] as const) {
      const invalidName = pendingInvocation(ctx)
      const rejected = expect(invalidName.outcome).rejects.toThrow(
        'Remote event name must be a nonempty string',
      )
      source.push({
        ...invalidName.dispatch,
        event: event as unknown as string,
      })
      await rejected
    }

    let selected = ctx.extend()
    const nonJsonIdentity = pendingInvocation(selected, undefined, 'ship', 1n)
    const nonJsonRejected = expect(nonJsonIdentity.outcome).rejects.toThrow(
      'require a non-empty Agent identity',
    )
    source.push(nonJsonIdentity.dispatch)
    await nonJsonRejected

    const invalidRequest = pendingInvocation(selected, undefined, 'ship', agentId('agent-invalid-request'))
    const invalidRequestRejected = expect(invalidRequest.outcome).rejects.toThrow(
      'must carry its scoped Agent directly',
    )
    source.push({
      ...invalidRequest.dispatch,
      request: {},
    })
    await invalidRequestRejected

    const staleFiber = ctx.plugin(() => {})
    await staleFiber
    selected = staleFiber.ctx
    await staleFiber.dispose()
    const stale = pendingInvocation(selected, undefined, 'ship', agentId('agent-stale'))
    source.push(stale.dispatch)
    await expect(stale.outcome).resolves.toEqual({ kind: 'next' })
    expect(stale.reject).not.toHaveBeenCalled()

    selected = ctx.extend()
    const abort = new AbortController()
    abort.abort('fixture non-error cancellation')
    const cancelled = pendingInvocation(selected, abort.signal, 'ship', agentId('agent-cancelled'))
    const cancelledOutcome = expect(cancelled.outcome).rejects.toMatchObject({
      message: 'typert gateway: Remote event was cancelled',
      cause: 'fixture non-error cancellation',
    })
    source.push(cancelled.dispatch)
    await cancelledOutcome

    await unregister()
  })

  it('rejects notification arguments that are not lossless JSON arrays', async () => {
    const { ctx } = await setup(false)
    const frames = [
      { event: 'fixture/changed', args: {} },
      { event: 'fixture/changed', args: [1n] },
    ]
    for (const frame of frames) {
      let sourceSignal: AbortSignal | undefined
      const unregister = ctx.typertGateway.registerRemoteEvents((signal) => {
        sourceSignal = signal
        return (async function* () {
          yield frame as unknown as TypertRemoteEventDispatch
        })()
      }, REMOTE_HOST)
      await vi.waitFor(() => { expect(sourceSignal?.aborted).toBe(true) })
      const reason: unknown = sourceSignal?.reason
      if (!(reason instanceof Error)) throw new Error('Remote event source did not fail with an Error')
      expect(reason.message).toContain('arguments are not lossless JSON data')
      await unregister()
    }
  })

  it('retries a colliding Remote event id before publishing the second waterfall', async () => {
    const { ctx } = await setup(false)
    const source = new RemoteEventSourceProbe()
    const unregister = ctx.typertGateway.registerRemoteEvents(source.source, REMOTE_HOST)
    const agent = ctx.extend()
    const firstId = '00000000-0000-4000-8000-000000000001' as ReturnType<typeof randomUUID>
    const secondId = '00000000-0000-4000-8000-000000000002' as ReturnType<typeof randomUUID>
    randomUuid.mockReturnValueOnce(firstId).mockReturnValueOnce(firstId).mockReturnValueOnce(secondId)
    const firstAbort = new AbortController()
    const secondAbort = new AbortController()
    const first = pendingInvocation(agent, firstAbort.signal, 'first', agentId('agent-collision'))
    const second = pendingInvocation(agent, secondAbort.signal, 'second', agentId('agent-collision'))

    source.push(first.dispatch)
    await vi.waitFor(() => { expect(randomUuid).toHaveBeenCalledTimes(1) })
    source.push(second.dispatch)
    await vi.waitFor(() => { expect(randomUuid).toHaveBeenCalledTimes(3) })

    const firstReason = new Error('cancel first collision fixture')
    const secondReason = new Error('cancel second collision fixture')
    const firstRejected = expect(first.outcome).rejects.toBe(firstReason)
    const secondRejected = expect(second.outcome).rejects.toBe(secondReason)
    firstAbort.abort(firstReason)
    secondAbort.abort(secondReason)
    await firstRejected
    await secondRejected
    await unregister()
  })

  it('retries a colliding Remote event Client id before opening the second generation', async () => {
    const { ctx } = await setup(true)
    // Connection minted the browser Peer id above; only the event Client ids are counted below.
    randomUuid.mockClear()
    const source = new RemoteEventSourceProbe()
    const unregister = ctx.typertGateway.registerRemoteEvents(source.source, REMOTE_HOST)
    const firstId = '00000000-0000-4000-8000-000000000011' as ReturnType<typeof randomUUID>
    const secondId = '00000000-0000-4000-8000-000000000012' as ReturnType<typeof randomUUID>
    randomUuid.mockReturnValueOnce(firstId).mockReturnValueOnce(firstId).mockReturnValueOnce(secondId)

    const first = await openEventClient(ctx, 'events-client-id-a')
    const second = await openEventClient(ctx, 'events-client-id-b')

    expect(first.clientId).toBe(firstId)
    expect(second.clientId).toBe(secondId)
    expect(randomUuid).toHaveBeenCalledTimes(3)
    first.socket.close()
    second.socket.close()
    await unregister()
  })

  it('invalidates pending observations without changing settlement, and isolates listener failures', async () => {
    const { ctx } = await setup(false)
    const source = new RemoteEventSourceProbe()
    const unregister = ctx.typertGateway.registerRemoteEvents(source.source, REMOTE_HOST)
    const abort = new AbortController()
    const pending = pendingInvocation(ctx.extend(), abort.signal)
    const observed: string[][] = []
    const logs = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    const disposeThrow = ctx.typertGateway.onPendingRemoteEventsChanged(brandString<RemoteEventAgentId>('agent-1'), () => { throw new Error('observer threw') })
    // The Gateway contains a listener's thenable, so the rejecting observer keeps its promise outside the void slot.
    const rejectingListener: () => unknown = async () => { throw new Error('observer rejected') }
    const disposeReject = ctx.typertGateway.onPendingRemoteEventsChanged(brandString<RemoteEventAgentId>('agent-1'), rejectingListener)
    const disposeRead = ctx.typertGateway.onPendingRemoteEventsChanged(brandString<RemoteEventAgentId>('agent-1'), () => {
      observed.push(ctx.typertGateway.getPendingRemoteEvents().filter(row => row.agentId === 'agent-1').map(row => row.event))
    })
    try {
      source.push(pending.dispatch)
      await vi.waitFor(() => { expect(observed).toEqual([['fixture/approval']]) })
      expect(pending.resolve).not.toHaveBeenCalled()
      abort.abort(new Error('cancelled'))
      await expect(pending.outcome).rejects.toThrow('cancelled')
      await vi.waitFor(() => { expect(observed).toEqual([['fixture/approval'], []]) })
      expect(logs).toHaveBeenCalledTimes(4)
    } finally {
      disposeThrow.dispose(); disposeReject.dispose(); disposeRead.dispose()
      await unregister()
      logs.mockRestore()
    }
  })

  it('does not deliver queued invalidation to a disposed observer', async () => {
    const { ctx } = await setup(false)
    const source = new RemoteEventSourceProbe()
    const unregister = ctx.typertGateway.registerRemoteEvents(source.source, REMOTE_HOST)
    const abort = new AbortController()
    const pending = pendingInvocation(ctx.extend(), abort.signal)
    const first = vi.fn(() => { disposeSecond.dispose() })
    const second = vi.fn()
    const disposeFirst = ctx.typertGateway.onPendingRemoteEventsChanged(brandString<RemoteEventAgentId>('agent-1'), first)
    const disposeSecond = ctx.typertGateway.onPendingRemoteEventsChanged(brandString<RemoteEventAgentId>('agent-1'), second)
    try {
      source.push(pending.dispatch)
      await vi.waitFor(() => { expect(first).toHaveBeenCalledOnce() })
      expect(second).not.toHaveBeenCalled()
      disposeFirst.dispose()
      abort.abort(new Error('cancelled'))
      await expect(pending.outcome).rejects.toThrow('cancelled')
      await Promise.resolve()
      expect(first).toHaveBeenCalledOnce()
    } finally {
      disposeFirst.dispose(); disposeSecond.dispose()
      await unregister()
    }
  })

  it('allows an observer to cancel reentrantly after the pending transition', async () => {
    const { ctx } = await setup(false)
    const source = new RemoteEventSourceProbe()
    const unregister = ctx.typertGateway.registerRemoteEvents(source.source, REMOTE_HOST)
    const abort = new AbortController()
    const pending = pendingInvocation(ctx.extend(), abort.signal)
    const states: number[] = []
    const dispose = ctx.typertGateway.onPendingRemoteEventsChanged(brandString<RemoteEventAgentId>('agent-1'), () => {
      states.push(ctx.typertGateway.getPendingRemoteEvents().length)
      if (states.length === 1) abort.abort(new Error('reentrant cancellation'))
    })
    try {
      source.push(pending.dispatch)
      await expect(pending.outcome).rejects.toThrow('reentrant cancellation')
      await vi.waitFor(() => { expect(states).toEqual([1, 0]) })
      expect(pending.reject).toHaveBeenCalledOnce()
    } finally { dispose.dispose(); await unregister() }
  })

  it('does not publish an already aborted pending request', async () => {
    const { ctx } = await setup(false)
    const source = new RemoteEventSourceProbe()
    const unregister = ctx.typertGateway.registerRemoteEvents(source.source, REMOTE_HOST)
    const abort = new AbortController()
    abort.abort(new Error('already cancelled'))
    const pending = pendingInvocation(ctx.extend(), abort.signal)
    const changed = vi.fn()
    const dispose = ctx.typertGateway.onPendingRemoteEventsChanged(brandString<RemoteEventAgentId>('agent-1'), changed)
    try {
      source.push(pending.dispatch)
      await expect(pending.outcome).rejects.toThrow('already cancelled')
      await Promise.resolve()
      expect(changed).toHaveBeenCalledOnce()
      expect(ctx.typertGateway.getPendingRemoteEvents()).toEqual([])
    } finally { dispose.dispose(); await unregister() }
  })

  it('removes observers with their owning plugin fiber', async () => {
    const { ctx } = await setup(false)
    const source = new RemoteEventSourceProbe()
    const unregister = ctx.typertGateway.registerRemoteEvents(source.source, REMOTE_HOST)
    const changed = vi.fn()
    const plugin = await ctx.plugin({ inject: ['typertGateway'], apply(owned: Context) {
      owned.typertGateway.onPendingRemoteEventsChanged(brandString<RemoteEventAgentId>('agent-1'), changed)
    } })
    await plugin.dispose()
    const abort = new AbortController()
    const pending = pendingInvocation(ctx.extend(), abort.signal)
    try {
      source.push(pending.dispatch)
      await vi.waitFor(() => { expect(ctx.typertGateway.getPendingRemoteEvents()).toHaveLength(1) })
      expect(changed).not.toHaveBeenCalled()
      abort.abort(new Error('cancelled'))
      await expect(pending.outcome).rejects.toThrow('cancelled')
    } finally { await unregister() }
  })

  it('increments only the observed Agent revision synchronously before deferred notification', async () => {
    const { ctx } = await setup(false)
    const source = new RemoteEventSourceProbe()
    const unregister = ctx.typertGateway.registerRemoteEvents(source.source, REMOTE_HOST)
    const abort = new AbortController()
    const pending = pendingInvocation(ctx.extend(), abort.signal)
    const listener = vi.fn()
    const observer = ctx.typertGateway.onPendingRemoteEventsChanged(brandString<RemoteEventAgentId>('agent-1'), listener)
    const other = ctx.typertGateway.onPendingRemoteEventsChanged(brandString<RemoteEventAgentId>('other'), vi.fn())
    try {
      source.push(pending.dispatch)
      await vi.waitFor(() => { expect(observer.revision).toBe(1) })
      expect(other.revision).toBe(0)
      listener.mockClear()
      abort.abort(new Error('removed'))
      expect(observer.revision).toBe(2)
      expect(other.revision).toBe(0)
      expect(listener).not.toHaveBeenCalled()
      await expect(pending.outcome).rejects.toThrow('removed')
      expect(listener).toHaveBeenCalledOnce()
      observer.dispose()
      expect(observer.revision).toBe(2)
    } finally { observer.dispose(); other.dispose(); await unregister() }
  })

  it('continues the approval chain when the configured deadline expires without an answer', async () => {
    const { ctx } = await setup(false, { approvalTimeoutMs: 20 })
    const source = new RemoteEventSourceProbe()
    const unregister = ctx.typertGateway.registerRemoteEvents(source.source, REMOTE_HOST)
    const pending = pendingInvocation(ctx.extend())
    try {
      source.push({ ...pending.dispatch, event: 'approval/request' })
      await expect(pending.outcome).resolves.toEqual({ kind: 'next' })
      expect(ctx.typertGateway.getPendingRemoteEvents()).toEqual([])
    } finally {
      await unregister()
    }
  })

  it('settles device approvals and questions once within the owning session', async () => {
    const { ctx } = await setup(true)
    vi.spyOn(ctx.connection, 'devicePeerScopes').mockReturnValue(DEVICE_SCOPES)
    const source = new RemoteEventSourceProbe()
    const unregister = ctx.typertGateway.registerRemoteEvents(source.source, REMOTE_HOST)
    const pending = pendingInvocation(ctx.extend())
    void pending.outcome.catch(() => undefined)
    source.push({ ...pending.dispatch, event: 'approval/request' })
    const device = peerFor(ctx, {
      kind: 'remote-device',
      deviceId: '4d847b74-6686-4ed8-87d2-15bc76b8bef0' as Extract<Principal, { kind: 'remote-device' }>['deviceId'],
    })
    const otherDevice = peerFor(ctx, {
      kind: 'remote-device',
      deviceId: '6f308bab-7867-49e3-bd45-0b09647d63ac' as Extract<Principal, { kind: 'remote-device' }>['deviceId'],
    })
    const handler = ctx.connection.createSharedFetchHandler('/api')
    async function rpc(method: string, args: Record<string, unknown>, peer = device): Promise<unknown> {
      const response = await handler.fetch(new Request(`http://localhost/api/${method}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ type: 'client-request', rpcId: 'approval', method, payload: { args } }),
      }), peer)
      return response.json()
    }
    try {
      await vi.waitFor(() => { expect(ctx.typertGateway.getPendingRemoteEvents()).toHaveLength(1) })
      const listed = await rpc('deviceApproval/list', { sessionId: 'agent-1' })
      const { result } = serverResponseSchema.parse(listed)
      if (!result.ok || !Array.isArray(result.value)) throw new Error('expected a pending approval list')
      const first: unknown = result.value[0]
      if (typeof first !== 'object' || first === null || !('id' in first) || typeof first.id !== 'string') {
        throw new Error('expected a pending approval ID')
      }
      const id = first.id
      expect(await rpc('deviceApproval/answer', { sessionId: 'other', id, allow: true }))
        .toMatchObject({ result: { ok: true, value: { accepted: false } } })
      expect(await rpc('deviceApproval/answer', { sessionId: 'agent-1', id, allow: true }, ownerPeer(ctx)))
        .toMatchObject({ result: { ok: false } })
      const answer = { sessionId: 'agent-1', id, allow: true }
      const replies = await Promise.all([
        rpc('deviceApproval/answer', answer),
        rpc('deviceApproval/answer', answer, otherDevice),
      ])
      expect(replies).toContainEqual(expect.objectContaining({ result: { ok: true, value: { accepted: true } } }))
      expect(replies).toContainEqual(expect.objectContaining({ result: { ok: true, value: { accepted: false } } }))
      await expect(pending.outcome).resolves.toEqual({ kind: 'result', value: 'allowed-once' })
      expect(await rpc('deviceApproval/answer', { sessionId: 'agent-1', id, allow: false }))
        .toMatchObject({ result: { ok: true, value: { accepted: false } } })
      expect(pending.resolve).toHaveBeenCalledTimes(1)

      const question = pendingInvocation(ctx.extend())
      source.push({
        ...question.dispatch,
        event: 'user-questions/request',
        request: { agent: question.dispatch.context.subject, questions: [
          { id: 'q1', question: 'Choose a target', options: [{ label: 'Local' }, { label: 'Remote' }] },
        ] },
      })
      await vi.waitFor(() => { expect(ctx.typertGateway.getPendingRemoteEvents()).toHaveLength(1) })
      const questionList = serverResponseSchema.parse(await rpc('deviceQuestion/list', { sessionId: 'agent-1' }))
      const questionId: unknown = questionList.result.ok && Array.isArray(questionList.result.value)
        ? (questionList.result.value[0] as { id?: unknown } | undefined)?.id : undefined
      if (typeof questionId !== 'string') throw new Error('expected a pending question ID')
      const reply = { sessionId: 'agent-1', id: questionId, answer: { answers: [{ id: 'q1', selected: ['Remote'] }] } }
      expect(await rpc('deviceQuestion/answer', { ...reply, answer: { answers: [{ id: 'q1', selected: ['Unlisted'] }] } }))
        .toMatchObject({ result: { ok: false, error: { code: 'gateway/arguments-invalid' } } })
      expect(await rpc('deviceQuestion/answer', { ...reply, sessionId: 'other' }))
        .toMatchObject({ result: { ok: true, value: { accepted: false } } })
      expect(await rpc('deviceQuestion/answer', reply))
        .toMatchObject({ result: { ok: true, value: { accepted: true } } })
      expect(await rpc('deviceQuestion/answer', reply, otherDevice))
        .toMatchObject({ result: { ok: true, value: { accepted: false } } })
      await expect(question.outcome).resolves.toEqual({ kind: 'result', value: reply.answer })
    } finally {
      await unregister()
    }
  })

  it('fans one scoped waterfall out and accepts the first Client result', async () => {
    const { ctx } = await setup(true)
    const source = new RemoteEventSourceProbe()
    const unregister = ctx.typertGateway.registerRemoteEvents(source.source, REMOTE_HOST)
    const agent = ctx.extend()
    const first = await openEventClient(ctx, 'events-a')
    const second = await openEventClient(ctx, 'events-b')
    const pending = pendingInvocation(agent)
    source.push(pending.dispatch)

    await vi.waitFor(() => {
      expect(deliveredInvocation(first)).toBeDefined()
      expect(deliveredInvocation(second)).toBeDefined()
    })
    const firstFrame = deliveredInvocation(first)!
    const secondFrame = deliveredInvocation(second)!
    expect(firstFrame.eventId).toBe(secondFrame.eventId)
    expect(firstFrame).toMatchObject({
      type: 'waterfall',
      event: 'fixture/approval',
      agentId: 'agent-1',
      request: { prompt: 'ship' },
    })
    expect(firstFrame).not.toHaveProperty('deliveryId')
    expect(secondFrame).not.toHaveProperty('deliveryId')

    await sendEventResult(second, secondFrame, {
      kind: 'result', value: 'allowed',
    })
    await expect(pending.outcome).resolves.toEqual({ kind: 'result', value: 'allowed' })
    await vi.waitFor(() => {
      expect(first.frames).toContainEqual({
        type: 'item',
        streamId: first.streamId,
        value: { type: 'cancel', eventId: firstFrame.eventId },
      })
    })

    await sendEventResult(first, firstFrame, {
      kind: 'result', value: 'rejected',
    })
    expect(pending.resolve).toHaveBeenCalledTimes(1)
    expect(pending.reject).not.toHaveBeenCalled()
    first.socket.close()
    second.socket.close()
    await unregister()
  })

  it('rejects the Host waterfall with the first Client listener rejection', async () => {
    const { ctx } = await setup(true)
    const source = new RemoteEventSourceProbe()
    const unregister = ctx.typertGateway.registerRemoteEvents(source.source, REMOTE_HOST)
    const agent = ctx.extend()
    const client = await openEventClient(ctx, 'events-rejected')
    const pending = pendingInvocation(agent, undefined, 'ship', agentId('agent-rejected'))
    source.push(pending.dispatch)
    await vi.waitFor(() => { expect(deliveredInvocation(client)).toBeDefined() })
    const frame = deliveredInvocation(client)!
    const rejected = expect(pending.outcome).rejects.toMatchObject({
      name: 'UserQuestionError',
      message: 'the user cancelled ask_user_question',
      code: 'ASK_CANCELLED',
      details: { questionId: 'question-1' },
    })

    await sendEventResult(client, frame, {
      kind: 'rejected',
      error: {
        name: 'UserQuestionError',
        message: 'the user cancelled ask_user_question',
        code: 'ASK_CANCELLED',
        details: { questionId: 'question-1' },
      },
    })
    await rejected
    expect(pending.reject).toHaveBeenCalledTimes(1)
    expect(pending.resolve).not.toHaveBeenCalled()

    client.socket.close()
    await unregister()
  })

  it('waits for an owner whose pending delivery is queued before delegating', async () => {
    const { ctx } = await setup(true)
    const source = new RemoteEventSourceProbe()
    const unregister = ctx.typertGateway.registerRemoteEvents(source.source, REMOTE_HOST)
    const peer = ownerPeer(ctx)
    const abort = new AbortController()
    const empty = (async function* () {})()
    const first = eventFrameIterator(await ctx.typertGateway.wireStream.open('$events', { args: {} }, empty, peer, abort.signal))
    const second = eventFrameIterator(await ctx.typertGateway.wireStream.open('$events', { args: {} }, empty, peer, abort.signal))
    const firstReady = await nextEventFrame(first)
    const secondReady = await nextEventFrame(second)
    const pending = pendingInvocation(ctx.extend())
    void pending.outcome.catch(() => undefined)
    try {
      source.push(pending.dispatch)
      const delivered = await nextEventFrame(first)
      if (firstReady.type !== 'ready' || secondReady.type !== 'ready' || delivered.type !== 'waterfall') throw new Error('expected event frames')
      const handler = ctx.connection.createSharedFetchHandler('/api')
      const result = async (clientId: string, outcome: object) => {
        const response = await handler.fetch(new Request('http://localhost/api/$events/result', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ type: 'client-request', rpcId: 'result', method: '$events/result', payload: {
            args: { clientId, eventId: delivered.eventId, outcome },
          } }),
        }), peer)
        expect(serverResponseSchema.parse(await response.json()).result.ok).toBe(true)
      }
      await result(firstReady.clientId, { kind: 'next' })
      expect(pending.resolve).not.toHaveBeenCalled()
      expect(await second.next()).toMatchObject({ value: { type: 'waterfall', eventId: delivered.eventId } })
      await result(secondReady.clientId, { kind: 'result', value: 'allowed' })
      await expect(pending.outcome).resolves.toEqual({ kind: 'result', value: 'allowed' })
    } finally {
      abort.abort()
      await unregister()
      await pending.outcome.catch(() => undefined)
      await first.return?.(); await second.return?.()
    }
  })

  it('keeps a pending request after the queued client disconnects and replays it to a replacement', async () => {
    const { ctx } = await setup(true)
    const source = new RemoteEventSourceProbe()
    const unregister = ctx.typertGateway.registerRemoteEvents(source.source, REMOTE_HOST)
    const peer = ownerPeer(ctx)
    const abortA = new AbortController()
    const abortB = new AbortController()
    const open = async (signal: AbortSignal) => eventFrameIterator(
      await ctx.typertGateway.wireStream.open('$events', { args: {} }, (async function* () {})(), peer, signal),
    )
    const a = await open(abortA.signal)
    const b = await open(abortB.signal)
    const pending = pendingInvocation(ctx.extend())
    void pending.outcome.catch(() => undefined)
    let c: Awaited<ReturnType<typeof open>> | undefined
    try {
      const ready = await nextEventFrame(a)
      await b.next()
      source.push(pending.dispatch)
      const frame = await nextEventFrame(a)
      if (ready.type !== 'ready' || frame.type !== 'waterfall') throw new Error('expected event frames')
      const response = await ctx.connection.createSharedFetchHandler('/api').fetch(new Request('http://localhost/api/$events/result', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ type: 'client-request', rpcId: 'next', method: '$events/result', payload: {
          args: { clientId: ready.clientId, eventId: frame.eventId, outcome: { kind: 'next' } },
        } }),
      }), peer)
      expect(serverResponseSchema.parse(await response.json()).result.ok).toBe(true)
      abortB.abort(); await b.return?.()
      expect(pending.resolve).not.toHaveBeenCalled()
      c = await open(abortA.signal)
      await c.next()
      expect(await c.next()).toMatchObject({ value: { type: 'waterfall', eventId: frame.eventId } })
    } finally {
      abortA.abort(); abortB.abort(); await unregister(); await pending.outcome.catch(() => undefined)
      await a.return?.(); await b.return?.(); await c?.return?.()
    }
  })

  it('removes the pending waterfall when the device scope provider throws during delivery', async () => {
    const host = await deviceSetup()
    const admission = await host.ctx.connection.admitTransport({ headers: { host: '127.0.0.1:' + String(host.ctx.webServer.port), cookie: host.cookie }, destroyed: false }, true)
    if ('rejection' in admission) throw new Error('device admission failed')
    const source = new RemoteEventSourceProbe()
    const unregister = host.ctx.typertGateway.registerRemoteEvents(source.source, REMOTE_HOST)
    const abort = new AbortController()
    const events = (await host.ctx.typertGateway.wireStream.open('$events', { args: {} }, (async function* () {})(), admission.peer, abort.signal))[Symbol.asyncIterator]()
    const pending = pendingInvocation(host.ctx.extend())
    const failure = new Error('scope provider failed')
    const rejected = expect(pending.outcome).rejects.toBe(failure)
    try {
      await events.next()
      vi.spyOn(host.ctx.connection, 'devicePeerScopes').mockImplementation(() => { throw failure })
      source.push({ ...pending.dispatch, event: 'approval/request' })
      await rejected
      expect(host.ctx.typertGateway.getPendingRemoteEvents()).toEqual([])
      expect(pending.reject).toHaveBeenCalledTimes(1)
    } finally {
      abort.abort(); vi.restoreAllMocks(); await unregister(); await events.return?.(); await admission.release()
    }
  })

  it('does not reject twice if the provider throws after cancelling the pending request', async () => {
    const host = await deviceSetup()
    const admission = await host.ctx.connection.admitTransport({ headers: { host: '127.0.0.1:' + String(host.ctx.webServer.port), cookie: host.cookie }, destroyed: false }, true)
    if ('rejection' in admission) throw new Error('device admission failed')
    const source = new RemoteEventSourceProbe()
    const unregister = host.ctx.typertGateway.registerRemoteEvents(source.source, REMOTE_HOST)
    const streamAbort = new AbortController()
    const events = (await host.ctx.typertGateway.wireStream.open('$events', { args: {} }, (async function* () {})(), admission.peer, streamAbort.signal))[Symbol.asyncIterator]()
    const requestAbort = new AbortController()
    const pending = pendingInvocation(host.ctx.extend(), requestAbort.signal)
    const rejected = pending.outcome.catch(() => undefined)
    try {
      await events.next()
      vi.spyOn(host.ctx.connection, 'devicePeerScopes').mockImplementation(() => {
        requestAbort.abort(new Error('cancel first'))
        throw new Error('provider failed after cancellation')
      })
      source.push({ ...pending.dispatch, event: 'approval/request' })
      await rejected
      expect(host.ctx.typertGateway.getPendingRemoteEvents()).toEqual([])
      expect(pending.reject).toHaveBeenCalledTimes(1)
    } finally {
      streamAbort.abort(); vi.restoreAllMocks(); await unregister(); await events.return?.(); await admission.release()
    }
  })

  it('does not retain a replay client aborted inside the authorization callback', async () => {
    const host = await deviceSetup()
    const admission = await host.ctx.connection.admitTransport({ headers: { host: '127.0.0.1:' + String(host.ctx.webServer.port), cookie: host.cookie }, destroyed: false }, true)
    if ('rejection' in admission) throw new Error('device admission failed')
    const source = new RemoteEventSourceProbe()
    const unregister = host.ctx.typertGateway.registerRemoteEvents(source.source, REMOTE_HOST)
    const pending = pendingInvocation(host.ctx.extend())
    void pending.outcome.catch(() => undefined)
    const abort = new AbortController()
    source.push({ ...pending.dispatch, event: 'approval/request' })
    try {
      await vi.waitFor(() => { expect(host.ctx.typertGateway.getPendingRemoteEvents()).toHaveLength(1) })
      vi.spyOn(host.ctx.connection, 'devicePeerScopes').mockImplementation(() => { abort.abort(); return DEVICE_SCOPES })
      const events = (await host.ctx.typertGateway.wireStream.open('$events', { args: {} }, (async function* () {})(), admission.peer, abort.signal))[Symbol.asyncIterator]()
      await expect(events.next()).resolves.toMatchObject({ done: true })
      await events.return?.()
    } finally {
      abort.abort(); vi.restoreAllMocks(); await unregister(); await pending.outcome.catch(() => undefined); await admission.release()
    }
  })

  it('does not yield an emit when its device stream is aborted inside authorization', async () => {
    const host = await deviceSetup()
    const admission = await host.ctx.connection.admitTransport({ headers: { host: '127.0.0.1:' + String(host.ctx.webServer.port), cookie: host.cookie }, destroyed: false }, true)
    if ('rejection' in admission) throw new Error('device admission failed')
    const source = new RemoteEventSourceProbe()
    const unregister = host.ctx.typertGateway.registerRemoteEvents(source.source, REMOTE_HOST)
    const abort = new AbortController()
    const events = (await host.ctx.typertGateway.wireStream.open('$events', { args: {} }, (async function* () {})(), admission.peer, abort.signal))[Symbol.asyncIterator]()
    const scopes = vi.spyOn(host.ctx.connection, 'devicePeerScopes')
    try {
      await events.next()
      source.push({ event: 'api-session/status', args: ['private'] })
      await vi.waitFor(() => { expect(scopes).toHaveBeenCalled() })
      scopes.mockImplementation(() => { abort.abort(); return DEVICE_SCOPES })
      await expect(events.next()).resolves.toMatchObject({ done: true })
    } finally {
      abort.abort(); scopes.mockRestore(); await unregister(); await events.return?.(); await admission.release()
    }
  })

  it('retains a queued device delivery when an owner delegates before device pull', async () => {
    const host = await deviceSetup()
    const admission = await host.ctx.connection.admitTransport({ headers: { host: '127.0.0.1:' + String(host.ctx.webServer.port), cookie: host.cookie }, destroyed: false }, true)
    if ('rejection' in admission) throw new Error('device admission failed')
    const source = new RemoteEventSourceProbe()
    const unregister = host.ctx.typertGateway.registerRemoteEvents(source.source, REMOTE_HOST)
    const owner = ownerPeer(host.ctx)
    const abort = new AbortController()
    const first = await openEventFrames(host.ctx, owner, abort.signal)
    const second = await openEventFrames(host.ctx, admission.peer, abort.signal)
    const pending = pendingInvocation(host.ctx.extend())
    void pending.outcome.catch(() => undefined)
    try {
      const ready = await nextEventFrame(first)
      const deviceReady = await nextEventFrame(second)
      source.push({ ...pending.dispatch, event: 'approval/request' })
      const delivered = await nextEventFrame(first)
      if (ready.type !== 'ready' || deviceReady.type !== 'ready' || delivered.type !== 'waterfall') throw new Error('expected event frames')
      const handler = host.ctx.connection.createSharedFetchHandler('/api')
      const response = await handler.fetch(new Request('http://localhost/api/$events/result', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ type: 'client-request', rpcId: 'owner-next', method: '$events/result', payload: {
          args: { clientId: ready.clientId, eventId: delivered.eventId, outcome: { kind: 'next' } },
        } }),
      }), owner)
      expect(serverResponseSchema.parse(await response.json()).result.ok).toBe(true)
      expect(pending.resolve).not.toHaveBeenCalled()
      expect(await second.next()).toMatchObject({ value: { type: 'waterfall', eventId: delivered.eventId } })
      expect(await deviceResult(host, deviceReady.clientId, delivered.eventId, { kind: 'result', value: 'allowed-once' })).toMatchObject({ ok: true })
      await expect(pending.outcome).resolves.toEqual({ kind: 'result', value: 'allowed-once' })
    } finally {
      abort.abort(); await unregister(); await pending.outcome.catch(() => undefined)
      await first.return?.(); await second.return?.(); await admission.release()
    }
  })

  it('ignores a device result naming an event it never received', async () => {
    const host = await deviceSetup()
    const admission = await host.ctx.connection.admitTransport({ headers: { host: '127.0.0.1:' + String(host.ctx.webServer.port), cookie: host.cookie }, destroyed: false }, true)
    if ('rejection' in admission) throw new Error('device admission failed')
    const source = new RemoteEventSourceProbe()
    const unregister = host.ctx.typertGateway.registerRemoteEvents(source.source, REMOTE_HOST)
    const abort = new AbortController()
    const events = eventFrameIterator(await host.ctx.typertGateway.wireStream.open('$events', { args: {} }, (async function* () {})(), admission.peer, abort.signal))
    const pending = pendingInvocation(host.ctx.extend())
    void pending.outcome.catch(() => undefined)
    try {
      const ready = await nextEventFrame(events)
      source.push({ ...pending.dispatch, event: 'approval/request' })
      const delivered = await nextEventFrame(events)
      if (ready.type !== 'ready' || delivered.type !== 'waterfall') throw new Error('expected event frames')
      expect(await deviceResult(host, ready.clientId, 'unknown-event', { kind: 'result', value: 'allowed-once' })).toEqual({ ok: true })
      expect(pending.resolve).not.toHaveBeenCalled()
      expect(await deviceResult(host, ready.clientId, delivered.eventId, { kind: 'result', value: 'allowed-once' })).toEqual({ ok: true })
      await expect(pending.outcome).resolves.toEqual({ kind: 'result', value: 'allowed-once' })
    } finally {
      abort.abort(); await unregister(); await pending.outcome.catch(() => undefined)
      await events.return?.(); await admission.release()
    }
  })

  it('ignores a device answer that arrives after its delivery expired', async () => {
    const host = await deviceSetup({ approvalTimeoutMs: 1000 })
    const admission = await host.ctx.connection.admitTransport({ headers: { host: '127.0.0.1:' + String(host.ctx.webServer.port), cookie: host.cookie }, destroyed: false }, true)
    if ('rejection' in admission) throw new Error('device admission failed')
    const source = new RemoteEventSourceProbe()
    const unregister = host.ctx.typertGateway.registerRemoteEvents(source.source, REMOTE_HOST)
    const abort = new AbortController()
    const events = eventFrameIterator(await host.ctx.typertGateway.wireStream.open('$events', { args: {} }, (async function* () {})(), admission.peer, abort.signal))
    const requestAbort = new AbortController()
    const pending = pendingInvocation(host.ctx.extend(), requestAbort.signal)
    void pending.outcome.catch(() => undefined)
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      const ready = await nextEventFrame(events)
      source.push({ ...pending.dispatch, event: 'approval/request' })
      const delivered = await nextEventFrame(events)
      if (ready.type !== 'ready' || delivered.type !== 'waterfall') throw new Error('expected event frames')
      vi.setSystemTime(Date.now() + 1000)
      expect(await deviceResult(host, ready.clientId, delivered.eventId, { kind: 'result', value: 'allowed-once' })).toEqual({ ok: true })
      expect(pending.resolve).not.toHaveBeenCalled()
      expect(host.ctx.typertGateway.getPendingRemoteEvents()).toHaveLength(1)
    } finally {
      vi.useRealTimers(); abort.abort(); requestAbort.abort(); await unregister()
      await pending.outcome.catch(() => undefined); await events.return?.(); await admission.release()
    }
  })

  it('drops a queued device approval once its device scope is gone before the device reads it', async () => {
    const host = await deviceSetup()
    const admission = await host.ctx.connection.admitTransport({ headers: { host: '127.0.0.1:' + String(host.ctx.webServer.port), cookie: host.cookie }, destroyed: false }, true)
    if ('rejection' in admission) throw new Error('device admission failed')
    const source = new RemoteEventSourceProbe()
    const unregister = host.ctx.typertGateway.registerRemoteEvents(source.source, REMOTE_HOST)
    const scopes = vi.spyOn(host.ctx.connection, 'devicePeerScopes').mockReturnValue(DEVICE_SCOPES)
    const abort = new AbortController()
    const events = eventFrameIterator(await host.ctx.typertGateway.wireStream.open('$events', { args: {} }, (async function* () {})(), admission.peer, abort.signal))
    const first = pendingInvocation(host.ctx.extend())
    const second = pendingInvocation(host.ctx.extend())
    const settled = Promise.all([first.outcome, second.outcome].map(outcome => outcome.catch(() => undefined)))
    try {
      const ready = await nextEventFrame(events)
      source.push({ ...first.dispatch, event: 'approval/request' })
      await vi.waitFor(() => { expect(host.ctx.typertGateway.getPendingRemoteEvents()).toHaveLength(1) })
      const beforeDrop = scopes.mock.calls.length
      scopes.mockReturnValue([])
      const waiting = nextEventFrame(events)
      // The stream rereads the scope before it hands a queued frame to the device.
      await vi.waitFor(() => { expect(scopes.mock.calls.length).toBeGreaterThan(beforeDrop) })
      scopes.mockReturnValue(DEVICE_SCOPES)
      source.push({ ...second.dispatch, event: 'approval/request' })
      const frame = await waiting
      if (ready.type !== 'ready' || frame.type !== 'waterfall') throw new Error('expected a waterfall for the second approval')
      expect(await deviceResult(host, ready.clientId, frame.eventId, { kind: 'result', value: 'allowed-once' })).toEqual({ ok: true })
      await expect(second.outcome).resolves.toEqual({ kind: 'result', value: 'allowed-once' })
      expect(first.resolve).not.toHaveBeenCalled()
    } finally {
      abort.abort(); scopes.mockRestore(); await unregister(); await settled
      await events.return?.(); await admission.release()
    }
  })

  it('skips a queued device approval that the owner settled before the device read it', async () => {
    const host = await deviceSetup()
    const admission = await host.ctx.connection.admitTransport({ headers: { host: '127.0.0.1:' + String(host.ctx.webServer.port), cookie: host.cookie }, destroyed: false }, true)
    if ('rejection' in admission) throw new Error('device admission failed')
    const source = new RemoteEventSourceProbe()
    const unregister = host.ctx.typertGateway.registerRemoteEvents(source.source, REMOTE_HOST)
    const owner = ownerPeer(host.ctx)
    const abort = new AbortController()
    const ownerEvents = await openEventFrames(host.ctx, owner, abort.signal)
    const deviceEvents = await openEventFrames(host.ctx, admission.peer, abort.signal)
    const first = pendingInvocation(host.ctx.extend())
    const second = pendingInvocation(host.ctx.extend())
    const settled = Promise.all([first.outcome, second.outcome].map(outcome => outcome.catch(() => undefined)))
    try {
      const ownerReady = await nextEventFrame(ownerEvents)
      await nextEventFrame(deviceEvents)
      source.push({ ...first.dispatch, event: 'approval/request' })
      const delivered = await nextEventFrame(ownerEvents)
      if (ownerReady.type !== 'ready' || delivered.type !== 'waterfall') throw new Error('expected event frames')
      const handler = host.ctx.connection.createSharedFetchHandler('/api')
      const response = await handler.fetch(new Request('http://localhost/api/$events/result', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ type: 'client-request', rpcId: 'owner-answer', method: '$events/result', payload: {
          args: { clientId: ownerReady.clientId, eventId: delivered.eventId, outcome: { kind: 'result', value: 'allowed-once' } },
        } }),
      }), owner)
      expect(serverResponseSchema.parse(await response.json()).result.ok).toBe(true)
      await expect(first.outcome).resolves.toEqual({ kind: 'result', value: 'allowed-once' })
      const waiting = nextEventFrame(deviceEvents)
      source.push({ ...second.dispatch, event: 'approval/request' })
      const replayed = await waiting
      expect(replayed.type).toBe('waterfall')
      expect(replayed.type === 'waterfall' ? replayed.eventId : undefined).not.toBe(delivered.eventId)
    } finally {
      abort.abort(); await unregister(); await settled
      await ownerEvents.return?.(); await deviceEvents.return?.(); await admission.release()
    }
  })

  it('fails the device stream when its scope provider throws while a queued frame is read', async () => {
    const host = await deviceSetup()
    const admission = await host.ctx.connection.admitTransport({ headers: { host: '127.0.0.1:' + String(host.ctx.webServer.port), cookie: host.cookie }, destroyed: false }, true)
    if ('rejection' in admission) throw new Error('device admission failed')
    const source = new RemoteEventSourceProbe()
    const unregister = host.ctx.typertGateway.registerRemoteEvents(source.source, REMOTE_HOST)
    const scopes = vi.spyOn(host.ctx.connection, 'devicePeerScopes').mockReturnValue(DEVICE_SCOPES)
    const abort = new AbortController()
    const events = eventFrameIterator(await host.ctx.typertGateway.wireStream.open('$events', { args: {} }, (async function* () {})(), admission.peer, abort.signal))
    const pending = pendingInvocation(host.ctx.extend())
    const settled = pending.outcome.catch(() => undefined)
    try {
      await nextEventFrame(events)
      source.push({ ...pending.dispatch, event: 'approval/request' })
      await vi.waitFor(() => { expect(host.ctx.typertGateway.getPendingRemoteEvents()).toHaveLength(1) })
      const failure = new Error('scope provider failed')
      scopes.mockImplementation(() => { throw failure })
      await expect(events.next()).rejects.toBe(failure)
    } finally {
      abort.abort(); scopes.mockRestore(); await unregister(); await settled; await events.return?.(); await admission.release()
    }
  })

  it('withholds a new approval from a device whose scope is already gone', async () => {
    const host = await deviceSetup()
    const admission = await host.ctx.connection.admitTransport({ headers: { host: '127.0.0.1:' + String(host.ctx.webServer.port), cookie: host.cookie }, destroyed: false }, true)
    if ('rejection' in admission) throw new Error('device admission failed')
    const source = new RemoteEventSourceProbe()
    const unregister = host.ctx.typertGateway.registerRemoteEvents(source.source, REMOTE_HOST)
    const scopes = vi.spyOn(host.ctx.connection, 'devicePeerScopes').mockReturnValue(DEVICE_SCOPES)
    const abort = new AbortController()
    const events = eventFrameIterator(await host.ctx.typertGateway.wireStream.open('$events', { args: {} }, (async function* () {})(), admission.peer, abort.signal))
    const first = pendingInvocation(host.ctx.extend())
    const second = pendingInvocation(host.ctx.extend())
    const settled = Promise.all([first.outcome, second.outcome].map(outcome => outcome.catch(() => undefined)))
    try {
      const ready = await nextEventFrame(events)
      scopes.mockReturnValue([])
      source.push({ ...first.dispatch, event: 'approval/request' })
      await vi.waitFor(() => { expect(host.ctx.typertGateway.getPendingRemoteEvents()).toHaveLength(1) })
      scopes.mockReturnValue(DEVICE_SCOPES)
      const waiting = nextEventFrame(events)
      source.push({ ...second.dispatch, event: 'approval/request' })
      const frame = await waiting
      if (ready.type !== 'ready' || frame.type !== 'waterfall') throw new Error('expected a waterfall for the second approval')
      expect(await deviceResult(host, ready.clientId, frame.eventId, { kind: 'result', value: 'allowed-once' })).toEqual({ ok: true })
      await expect(second.outcome).resolves.toEqual({ kind: 'result', value: 'allowed-once' })
      expect(first.resolve).not.toHaveBeenCalled()
    } finally {
      abort.abort(); scopes.mockRestore(); await unregister(); await settled; await events.return?.(); await admission.release()
    }
  })

  it('drops a queued device approval that already settled once its scope is gone', async () => {
    const host = await deviceSetup()
    const admission = await host.ctx.connection.admitTransport({ headers: { host: '127.0.0.1:' + String(host.ctx.webServer.port), cookie: host.cookie }, destroyed: false }, true)
    if ('rejection' in admission) throw new Error('device admission failed')
    const source = new RemoteEventSourceProbe()
    const unregister = host.ctx.typertGateway.registerRemoteEvents(source.source, REMOTE_HOST)
    const scopes = vi.spyOn(host.ctx.connection, 'devicePeerScopes').mockReturnValue(DEVICE_SCOPES)
    const abort = new AbortController()
    const events = eventFrameIterator(await host.ctx.typertGateway.wireStream.open('$events', { args: {} }, (async function* () {})(), admission.peer, abort.signal))
    const requestAbort = new AbortController()
    const first = pendingInvocation(host.ctx.extend(), requestAbort.signal)
    const second = pendingInvocation(host.ctx.extend())
    const settled = Promise.all([first.outcome, second.outcome].map(outcome => outcome.catch(() => undefined)))
    try {
      const ready = await nextEventFrame(events)
      source.push({ ...first.dispatch, event: 'approval/request' })
      await vi.waitFor(() => { expect(host.ctx.typertGateway.getPendingRemoteEvents()).toHaveLength(1) })
      requestAbort.abort()
      await vi.waitFor(() => { expect(host.ctx.typertGateway.getPendingRemoteEvents()).toHaveLength(0) })
      const beforeDrop = scopes.mock.calls.length
      scopes.mockReturnValue([])
      const waiting = nextEventFrame(events)
      // The stream rereads the scope before it hands a queued frame to the device.
      await vi.waitFor(() => { expect(scopes.mock.calls.length).toBeGreaterThan(beforeDrop) })
      scopes.mockReturnValue(DEVICE_SCOPES)
      source.push({ ...second.dispatch, event: 'approval/request' })
      const frame = await waiting
      if (ready.type !== 'ready' || frame.type !== 'waterfall') throw new Error('expected a waterfall for the second approval')
      expect(await deviceResult(host, ready.clientId, frame.eventId, { kind: 'result', value: 'allowed-once' })).toEqual({ ok: true })
      await expect(second.outcome).resolves.toEqual({ kind: 'result', value: 'allowed-once' })
    } finally {
      abort.abort(); scopes.mockRestore(); await unregister(); await settled; await events.return?.(); await admission.release()
    }
  })

  it('keeps forwarded approvals from a Client that cannot answer them while delivering its notifications', async () => {
    const { ctx } = await setup(true)
    ctx.remoteAccess.registerPolicy('test-reader', { bindings: () => [
      { role: { name: 'reader', resource: 'global', actions: ['event:api-session/status'] }, resource: { kind: 'global' } },
    ] })
    const source = new RemoteEventSourceProbe()
    const unregister = ctx.typertGateway.registerRemoteEvents(source.source, REMOTE_HOST)
    const abort = new AbortController()
    const reader = await openEventFrames(ctx, peerFor(ctx, { kind: 'test-reader', reader: 'r' }), abort.signal)
    const ownerEvents = await openEventFrames(ctx, ownerPeer(ctx), abort.signal)
    const pending = pendingInvocation(ctx.extend())
    void pending.outcome.catch(() => undefined)
    try {
      await nextEventFrame(reader)
      const ownerReady = await nextEventFrame(ownerEvents)
      source.push({ ...pending.dispatch, event: 'approval/request' })
      const delivered = await nextEventFrame(ownerEvents)
      if (ownerReady.type !== 'ready' || delivered.type !== 'waterfall') throw new Error('expected event frames')
      source.push({ event: 'api-session/status', args: ['private'] })
      // The reader's first frame is the notification: the approval was never queued for it.
      await expect(reader.next()).resolves.toMatchObject({ value: { type: 'emit', event: 'api-session/status' } })
    } finally {
      abort.abort(); await unregister(); await pending.outcome.catch(() => undefined)
      await reader.return?.(); await ownerEvents.return?.()
    }
  })

  it('rejects pending forwarded events when their Remote event source is removed', async () => {
    const { ctx } = await setup(true)
    const source = new RemoteEventSourceProbe()
    const unregister = ctx.typertGateway.registerRemoteEvents(source.source, REMOTE_HOST)
    const pending = pendingInvocation(ctx.extend())
    source.push(pending.dispatch)
    await vi.waitFor(() => { expect(ctx.typertGateway.getPendingRemoteEvents()).toHaveLength(1) })
    await unregister()
    await expect(pending.outcome).rejects.toThrow('typert gateway: forwarded Remote event source was removed')
    expect(ctx.typertGateway.getPendingRemoteEvents()).toEqual([])
  })

  it('lists pending interactions with their deadlines and omits the expired ones', async () => {
    const { ctx } = await setup(true, { approvalTimeoutMs: 1000 })
    const source = new RemoteEventSourceProbe()
    const unregister = ctx.typertGateway.registerRemoteEvents(source.source, REMOTE_HOST)
    const pending = pendingInvocation(ctx.extend())
    void pending.outcome.catch(() => undefined)
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      source.push({ ...pending.dispatch, event: 'approval/request' })
      await vi.waitFor(() => { expect(ctx.typertGateway.getPendingInteractions()).toHaveLength(1) })
      const [listed] = ctx.typertGateway.getPendingInteractions()
      expect(listed).toMatchObject({ event: 'approval/request' })
      expect(typeof listed?.expiresAt).toBe('number')
      vi.setSystemTime(Date.now() + 1000)
      expect(ctx.typertGateway.getPendingInteractions()).toEqual([])
    } finally { vi.useRealTimers(); await unregister(); await pending.outcome.catch(() => undefined) }
  })

  it('resets a delivered device stream without exposing its event ID when cancellation is no longer allowed', async () => {
    const host = await deviceSetup()
    const admission = await host.ctx.connection.admitTransport({ headers: { host: '127.0.0.1:' + String(host.ctx.webServer.port), cookie: host.cookie }, destroyed: false }, true)
    if ('rejection' in admission) throw new Error('device admission failed')
    const source = new RemoteEventSourceProbe()
    const unregister = host.ctx.typertGateway.registerRemoteEvents(source.source, REMOTE_HOST)
    const abort = new AbortController()
    const events = eventFrameIterator(await host.ctx.typertGateway.wireStream.open('$events', { args: {} }, (async function* () {})(), admission.peer, abort.signal))
    const requestAbort = new AbortController()
    const pending = pendingInvocation(host.ctx.extend(), requestAbort.signal)
    void pending.outcome.catch(() => undefined)
    try {
      await events.next()
      source.push({ ...pending.dispatch, event: 'approval/request' })
      const delivered = await nextEventFrame(events)
      if (delivered.type !== 'waterfall') throw new Error('expected waterfall')
      const scopes = vi.spyOn(host.ctx.connection, 'devicePeerScopes')
      scopes.mockReturnValueOnce(undefined).mockReturnValue(DEVICE_SCOPES)
      requestAbort.abort()
      source.push({ event: 'api-session/status', args: ['later'] })
      await expect(events.next()).rejects.toMatchObject({
        code: 'gateway/cancelled',
        message: expect.not.stringContaining(delivered.eventId) as string,
      })
    } finally {
      abort.abort(); await unregister(); await pending.outcome.catch(() => undefined)
      await events.return?.(); await admission.release(); vi.restoreAllMocks()
    }
  })

  it('does not yield an expired queued device approval before its timer runs', async () => {
    const host = await deviceSetup({ approvalTimeoutMs: 1000 })
    const admission = await host.ctx.connection.admitTransport({ headers: { host: '127.0.0.1:' + String(host.ctx.webServer.port), cookie: host.cookie }, destroyed: false }, true)
    if ('rejection' in admission) throw new Error('device admission failed')
    const source = new RemoteEventSourceProbe()
    const unregister = host.ctx.typertGateway.registerRemoteEvents(source.source, REMOTE_HOST)
    const abort = new AbortController()
    const events = (await host.ctx.typertGateway.wireStream.open('$events', { args: {} }, (async function* () {})(), admission.peer, abort.signal))[Symbol.asyncIterator]()
    const pending = pendingInvocation(host.ctx.extend())
    void pending.outcome.catch(() => undefined)
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      await events.next()
      source.push({ ...pending.dispatch, event: 'approval/request' })
      await vi.waitFor(() => { expect(host.ctx.typertGateway.getPendingRemoteEvents()).toHaveLength(1) })
      vi.setSystemTime(Date.now() + 1000)
      const next = events.next()
      await expect(pending.outcome).resolves.toEqual({ kind: 'next' })
      abort.abort()
      await expect(next).resolves.toMatchObject({ done: true })
    } finally {
      vi.useRealTimers(); abort.abort(); await unregister(); await pending.outcome.catch(() => undefined)
      await events.return?.(); await admission.release()
    }
  })

  it('does not yield an expired queued approval before its timer runs', async () => {
    const { ctx } = await setup(false, { approvalTimeoutMs: 1000 })
    const source = new RemoteEventSourceProbe()
    const unregister = ctx.typertGateway.registerRemoteEvents(source.source, REMOTE_HOST)
    const abort = new AbortController()
    const peer = ownerPeer(ctx)
    const events = (await ctx.typertGateway.wireStream.open('$events', { args: {} }, (async function* () {})(), peer, abort.signal))[Symbol.asyncIterator]()
    const pending = pendingInvocation(ctx.extend())
    void pending.outcome.catch(() => undefined)
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      await events.next()
      source.push({ ...pending.dispatch, event: 'approval/request' })
      await vi.waitFor(() => { expect(ctx.typertGateway.getPendingRemoteEvents()).toHaveLength(1) })
      vi.setSystemTime(Date.now() + 1000)
      const next = events.next()
      await expect(pending.outcome).resolves.toEqual({ kind: 'next' })
      abort.abort()
      await expect(next).resolves.toMatchObject({ done: true })
    } finally {
      vi.useRealTimers()
      abort.abort()
      await unregister()
      await pending.outcome.catch(() => undefined)
      await events.return?.()
    }
  })

  it('delegates to the Host only after every active Client returns next', async () => {
    const { ctx } = await setup(true)
    const source = new RemoteEventSourceProbe()
    const unregister = ctx.typertGateway.registerRemoteEvents(source.source, REMOTE_HOST)
    const agent = ctx.extend()
    const first = await openEventClient(ctx, 'events-next-a')
    const second = await openEventClient(ctx, 'events-next-b')
    const pending = pendingInvocation(agent)
    source.push(pending.dispatch)
    await vi.waitFor(() => {
      expect(deliveredInvocation(first)).toBeDefined()
      expect(deliveredInvocation(second)).toBeDefined()
    })
    const firstFrame = deliveredInvocation(first)!
    const secondFrame = deliveredInvocation(second)!

    await sendEventResult(first, firstFrame, { kind: 'next' })
    expect(pending.resolve).not.toHaveBeenCalled()
    await sendEventResult(second, secondFrame, { kind: 'next' })
    await expect(pending.outcome).resolves.toEqual({ kind: 'next' })
    expect(pending.resolve).toHaveBeenCalledTimes(1)
    expect(pending.reject).not.toHaveBeenCalled()
    first.socket.close()
    second.socket.close()
    await unregister()
  })

  it('delivers a pending waterfall to the first Client that connects', async () => {
    const { ctx } = await setup(true)
    const source = new RemoteEventSourceProbe()
    const unregister = ctx.typertGateway.registerRemoteEvents(source.source, REMOTE_HOST)
    const agent = ctx.extend()
    const pending = pendingInvocation(agent, undefined, 'before-connect', agentId('agent-late-client'))

    source.push(pending.dispatch)
    await vi.waitFor(() => { expect(ctx.typertGateway.getPendingRemoteEvents()).toContainEqual({
      event: 'fixture/approval', agentId: agentId('agent-late-client'),
    }) })

    const client = await openEventClient(ctx, 'events-first-client')
    await vi.waitFor(() => { expect(deliveredInvocation(client)).toBeDefined() })
    const frame = deliveredInvocation(client)!
    expect(frame).toMatchObject({
      type: 'waterfall',
      event: 'fixture/approval',
      agentId: 'agent-late-client',
      request: { prompt: 'before-connect' },
    })

    await sendEventResult(client, frame, { kind: 'result', value: 'allowed' })
    await expect(pending.outcome).resolves.toEqual({ kind: 'result', value: 'allowed' })

    client.socket.close()
    await unregister()
  })

  it('replays a pending event id to a replacement Client generation', async () => {
    const { ctx } = await setup(true)
    const source = new RemoteEventSourceProbe()
    const unregister = ctx.typertGateway.registerRemoteEvents(source.source, REMOTE_HOST)
    const agent = ctx.extend()
    const original = await openEventClient(ctx, 'events-original')
    const pending = pendingInvocation(agent)
    source.push(pending.dispatch)
    await vi.waitFor(() => { expect(deliveredInvocation(original)).toBeDefined() })
    const originalFrame = deliveredInvocation(original)!
    const closed = once(original.socket, 'close')
    original.socket.close()
    await closed

    const replacement = await openEventClient(ctx, 'events-replacement')
    await vi.waitFor(() => { expect(deliveredInvocation(replacement)).toBeDefined() })
    const replayed = deliveredInvocation(replacement)!
    expect(replayed.eventId).toBe(originalFrame.eventId)
    expect(replayed).not.toHaveProperty('deliveryId')
    await sendEventResult(replacement, replayed, {
      kind: 'result', value: 'allowed',
    })
    await expect(pending.outcome).resolves.toEqual({ kind: 'result', value: 'allowed' })

    replacement.socket.close()
    await unregister()
  })

  it('cancels pending deliveries when the Host signal or Context ends', async () => {
    const { ctx } = await setup(true)
    const source = new RemoteEventSourceProbe()
    const unregister = ctx.typertGateway.registerRemoteEvents(source.source, REMOTE_HOST)
    const signalAgent = ctx.extend()
    const contextFiber = ctx.plugin(() => {})
    await contextFiber
    const contextAgent = contextFiber.ctx
    const client = await openEventClient(ctx, 'events-cancel')

    const abort = new AbortController()
    const signalPending = pendingInvocation(signalAgent, abort.signal, 'signal', agentId('agent-signal'))
    source.push(signalPending.dispatch)
    await vi.waitFor(() => { expect(deliveredInvocation(client)).toBeDefined() })
    const signalFrame = deliveredInvocation(client)!
    expect(signalFrame).toMatchObject({
      type: 'waterfall',
      agentId: 'agent-signal',
      request: { prompt: 'signal' },
    })
    const signalReason = new Error('Host caller cancelled')
    const signalOutcome = expect(signalPending.outcome).rejects.toBe(signalReason)
    abort.abort(signalReason)
    await signalOutcome
    await vi.waitFor(() => {
      expect(client.frames).toContainEqual({
        type: 'item',
        streamId: client.streamId,
        value: { type: 'cancel', eventId: signalFrame.eventId },
      })
    })

    const contextPending = pendingInvocation(contextAgent, undefined, 'context', agentId('agent-context'))
    source.push(contextPending.dispatch)
    let contextFrame: RemoteEventInvocationFrame | undefined
    await vi.waitFor(() => {
      contextFrame = client.frames
        .filter(frame => frame.type === 'item' && frame.streamId === client.streamId)
        .map(frame => frame.value)
        .find(value => typeof value === 'object'
          && value !== null
          && Reflect.get(value, 'event') === 'fixture/approval'
          && Reflect.get(value, 'eventId') !== signalFrame.eventId) as RemoteEventInvocationFrame | undefined
      expect(contextFrame).toBeDefined()
    })
    const contextOutcome = expect(contextPending.outcome).rejects.toThrow('Agent Context was released')
    await contextFiber.dispose()
    await contextOutcome
    await vi.waitFor(() => {
      expect(client.frames).toContainEqual({
        type: 'item',
        streamId: client.streamId,
        value: { type: 'cancel', eventId: contextFrame!.eventId },
      })
    })

    client.socket.close()
    await unregister()
  })

  it('validates the internal Remote event request and reports an absent source', async () => {
    const { ctx } = await setup(true)
    const socket = new WebSocket(`ws://127.0.0.1:${String(ctx.webServer.port)}/api/remote.mux`, {
      headers: { cookie: browserCookie(ctx) },
    })
    await once(socket, 'open')
    const frames: Record<string, unknown>[] = []
    socket.on('message', (data) => { frames.push(JSON.parse(rawText(data)) as Record<string, unknown>) })

    sendOpen(socket, 'missing', '$events', {})
    await vi.waitFor(() => {
      expect(frames.find(frame => frame.streamId === 'missing')?.type).toBe('error')
      expect(streamErrorMessage(frames, 'missing')).toContain('source is unavailable')
    })

    let sourceCalls = 0
    const unregister = ctx.typertGateway.registerRemoteEvents(() => {
      sourceCalls += 1
      return (async function *(): AsyncIterable<never> {})()
    }, REMOTE_HOST)
    const invalidPayloads: readonly unknown[] = [
      null,
      [],
      {},
      { other: {} },
      { args: null },
      { args: [] },
      { args: { extra: true } },
    ]
    invalidPayloads.forEach((payload, index) => {
      socket.send(JSON.stringify({
        type: 'open', streamId: `invalid-${String(index)}`, endpoint: '$events', payload,
      }))
    })
    await vi.waitFor(() => {
      expect(frames.filter(frame => String(frame.streamId).startsWith('invalid-'))).toHaveLength(invalidPayloads.length)
    })
    for (const [index] of invalidPayloads.entries()) {
      const streamId = `invalid-${String(index)}`
      expect(frames.find(frame => frame.streamId === streamId)?.type).toBe('error')
      expect(streamErrorMessage(frames, streamId)).toContain('requires an empty args object')
    }
    expect(sourceCalls).toBe(1)

    await unregister()
    socket.close()
  })

  it('applies Connection trusted-host policy before accepting the Gateway socket', async () => {
    const { ctx } = await setup(true)
    const socket = new WebSocket(
      `ws://127.0.0.1:${String(ctx.webServer.port)}/api/remote.mux`,
      { headers: { host: 'untrusted.example' } },
    )
    socket.on('error', () => {})
    const responseEvent: unknown[] = await once(socket, 'unexpected-response')
    const request = responseEvent[0]
    const response = responseEvent[1]
    const rejected = response as { statusCode?: number; resume(): void }
    expect(rejected.statusCode).toBe(403)
    rejected.resume()
    ;(request as { abort(): void }).abort()
  })

  it('answers an unauthenticated trusted Host with 401 before opening a stream', async () => {
    const { ctx } = await setup(true)
    const socket = new WebSocket(`ws://127.0.0.1:${String(ctx.webServer.port)}/api/remote.mux`)
    socket.on('error', () => {})
    const responseEvent: unknown[] = await once(socket, 'unexpected-response')
    const request = responseEvent[0]
    const response = responseEvent[1]
    const rejected = response as { statusCode?: number; resume(): void }
    expect(rejected.statusCode).toBe(401)
    rejected.resume()
    ;(request as { abort(): void }).abort()
  })

  it('destroys an upgrade whose admitted Peer was disposed during admission', async () => {
    const { ctx } = await setup(true)
    const connection = ctx.connection
    const admit = connection.admitTransport.bind(connection)
    // Admission is asynchronous; a Peer can lose its scope before the upgrade resumes.
    const racing = vi.spyOn(connection, 'admitTransport').mockImplementation(async (request, socket) => {
      const admission = await admit(request, socket)
      if (!('rejection' in admission)) await admission.peer.dispose()
      return admission
    })
    try {
      const socket = new WebSocket(`ws://127.0.0.1:${String(ctx.webServer.port)}/api/remote.mux`, {
        headers: { cookie: browserCookie(ctx) },
      })
      socket.on('error', () => {})
      let opened = false
      socket.on('open', () => { opened = true })
      const closed = new Promise<void>((resolve) => { socket.once('close', () => { resolve() }) })
      await closed
      expect(opened).toBe(false)
    } finally {
      racing.mockRestore()
    }
  })

  it('delegates an approval whose deadline passed before its result arrived', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      const { ctx } = await setup(true, { approvalTimeoutMs: 60_000 })
      const source = new RemoteEventSourceProbe()
      const unregister = ctx.effect(() => ctx.typertGateway.registerRemoteEvents(source.source, REMOTE_HOST))
      const client = await openEventClient(ctx, 'events-expired')
      const pending = pendingInvocation(ctx.extend())
      void pending.outcome.catch(() => undefined)
      source.push({ ...pending.dispatch, event: 'approval/request' })
      await vi.waitFor(() => { expect(deliveredInvocation(client)).toBeDefined() })
      const frame = deliveredInvocation(client)!

      // The deadline timer has not run yet, but the wall clock is already past it.
      vi.setSystemTime(Date.now() + 61_000)
      await sendEventResult(client, frame, { kind: 'result', value: 'allowed-once' })

      await expect(pending.outcome).resolves.toEqual({ kind: 'next' })
      expect(ctx.typertGateway.getPendingRemoteEvents()).toEqual([])
      client.socket.close()
      await unregister()
    } finally {
      vi.useRealTimers()
    }
  })

  it('validates device interaction arguments and records a denied approval', async () => {
    const { ctx } = await setup(true, { approvalTimeoutMs: 60_000 })
    vi.spyOn(ctx.connection, 'devicePeerScopes').mockReturnValue(DEVICE_SCOPES)
    const source = new RemoteEventSourceProbe()
    const unregister = ctx.effect(() => ctx.typertGateway.registerRemoteEvents(source.source, REMOTE_HOST))
    const device = peerFor(ctx, {
      kind: 'remote-device',
      deviceId: '7c9e6679-7425-40de-944b-e07fc1f90ae7' as Extract<Principal, { kind: 'remote-device' }>['deviceId'],
    })
    const handler = ctx.connection.createSharedFetchHandler('/api')
    async function rpc(method: string, payload: unknown): Promise<ReturnType<typeof serverResponseSchema.parse>['result']> {
      const response = await handler.fetch(new Request(`http://localhost/api/${method}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ type: 'client-request', rpcId: 'device-validation', method, payload }),
      }), device)
      return serverResponseSchema.parse(await response.json()).result
    }
    try {
      expect(await rpc('deviceApproval/list', {})).toMatchObject({
        ok: false,
        error: { code: 'gateway/arguments-invalid', message: expect.stringContaining('requires a session ID') as string },
      })
      expect(await rpc('deviceApproval/list', { args: { sessionId: '' } })).toMatchObject({
        ok: false,
        error: { code: 'gateway/arguments-invalid' },
      })
      expect(await rpc('deviceQuestion/answer', { args: { sessionId: 'agent-1', id: 7 } })).toMatchObject({
        ok: false,
        error: { code: 'gateway/arguments-invalid', message: expect.stringContaining('invalid device interaction response') as string },
      })
      expect(await rpc('deviceApproval/answer', { args: { sessionId: 'agent-1', id: 'event', allow: 'yes' } })).toMatchObject({
        ok: false,
        error: { code: 'gateway/arguments-invalid' },
      })

      const pending = pendingInvocation(ctx.extend())
      void pending.outcome.catch(() => undefined)
      source.push({ ...pending.dispatch, event: 'approval/request' })
      await vi.waitFor(() => { expect(ctx.typertGateway.getPendingRemoteEvents()).toHaveLength(1) })
      const listed = await rpc('deviceApproval/list', { args: { sessionId: 'agent-1' } })
      if (!listed.ok || !Array.isArray(listed.value)) throw new Error('expected a pending approval list')
      const entry: unknown = listed.value[0]
      if (typeof entry !== 'object' || entry === null || !('id' in entry) || typeof entry.id !== 'string') {
        throw new Error('expected a pending approval ID')
      }
      expect(typeof Reflect.get(entry, 'expiresAt')).toBe('number')
      expect(await rpc('deviceApproval/answer', { args: { sessionId: 'agent-1', id: entry.id, allow: false } }))
        .toMatchObject({ ok: true, value: { accepted: true } })
      await expect(pending.outcome).resolves.toEqual({ kind: 'result', value: 'rejected' })
    } finally {
      await unregister()
    }
  })

  it('rejects device question answers that do not match the pending questions', async () => {
    const { ctx } = await setup(true)
    vi.spyOn(ctx.connection, 'devicePeerScopes').mockReturnValue(DEVICE_SCOPES)
    const source = new RemoteEventSourceProbe()
    const unregister = ctx.effect(() => ctx.typertGateway.registerRemoteEvents(source.source, REMOTE_HOST))
    const device = peerFor(ctx, {
      kind: 'remote-device',
      deviceId: '7c9e6679-7425-40de-944b-e07fc1f90ae7' as Extract<Principal, { kind: 'remote-device' }>['deviceId'],
    })
    const handler = ctx.connection.createSharedFetchHandler('/api')
    async function rpc(method: string, args: Record<string, unknown>): Promise<ReturnType<typeof serverResponseSchema.parse>['result']> {
      const response = await handler.fetch(new Request(`http://localhost/api/${method}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ type: 'client-request', rpcId: 'device-answer', method, payload: { args } }),
      }), device)
      return serverResponseSchema.parse(await response.json()).result
    }
    try {
      const pending = pendingInvocation(ctx.extend())
      void pending.outcome.catch(() => undefined)
      source.push({
        ...pending.dispatch,
        event: 'user-questions/request',
        request: {
          agent: pending.dispatch.context.subject,
          questions: [
            { id: 'q1', question: 'Choose a target', options: [{ label: 'A' }, { label: 'B' }] },
            { id: 'q2', question: 'Why?' },
          ],
        },
      })
      await vi.waitFor(() => { expect(ctx.typertGateway.getPendingRemoteEvents()).toHaveLength(1) })
      const listed = await rpc('deviceQuestion/list', { sessionId: 'agent-1' })
      if (!listed.ok || !Array.isArray(listed.value)) throw new Error('expected a pending question list')
      const entry: unknown = listed.value[0]
      if (typeof entry !== 'object' || entry === null || !('id' in entry) || typeof entry.id !== 'string') {
        throw new Error('expected a pending question ID')
      }
      const id = entry.id

      const freeForm = { id: 'q2', selected: [], custom: 'because' }
      const invalidAnswers: readonly unknown[] = [
        'not an answer object',
        { answers: 'not an array' },
        { answers: [{ id: 'q1', selected: ['A'] }, freeForm], extra: true },
        { answers: [] },
        { answers: [null, freeForm] },
        { answers: [['q1'], freeForm] },
        { answers: [{ id: 1, selected: ['A'] }, freeForm] },
        { answers: [{ id: 'q1', selected: ['A'] }, { id: 'q1', selected: ['B'] }] },
        { answers: [{ id: 'q1', selected: 'A' }, freeForm] },
        { answers: [{ id: 'q1', selected: ['A'], other: true }, freeForm] },
        { answers: [{ id: 'q1', selected: [], custom: 5 }, freeForm] },
        { answers: [{ id: 'q1', selected: [], custom: '   ' }, freeForm] },
        { answers: [{ id: 'qX', selected: [] }, freeForm] },
        { answers: [{ id: 'q1', selected: ['A'] }, { id: 'q2', selected: ['A'] }] },
      ]
      for (const answer of invalidAnswers) {
        expect(await rpc('deviceQuestion/answer', { sessionId: 'agent-1', id, answer })).toMatchObject({
          ok: false,
          error: { code: 'gateway/arguments-invalid', message: expect.stringContaining('answer must match the pending questions') as string },
        })
      }
      expect(pending.resolve).not.toHaveBeenCalled()

      const answer = { answers: [{ id: 'q1', selected: ['B'] }, freeForm] }
      expect(await rpc('deviceQuestion/answer', { sessionId: 'agent-1', id, answer }))
        .toMatchObject({ ok: true, value: { accepted: true } })
      await expect(pending.outcome).resolves.toEqual({ kind: 'result', value: answer })
    } finally {
      await unregister()
    }
  })
})

describe('Typert Remote device event sessions', () => {
  it('delivers only approval and question waterfalls to a device event stream', async () => {
    const host = await deviceSetup()
    const source = new RemoteEventSourceProbe()
    const unregister = host.ctx.effect(() => host.ctx.typertGateway.registerRemoteEvents(source.source, REMOTE_HOST))
    const client = await openEventClientAt(deviceOrigin(host), host.cookie, 'device-events')
    const approval = await pushDeviceApproval(host, source, client)
    const question = await pushDeviceQuestion(host, source, client)
    const other = pendingInvocation(host.ctx.extend(), undefined, 'other')
    source.push(other.dispatch)
    await vi.waitFor(() => { expect(host.ctx.typertGateway.getPendingRemoteEvents()).toHaveLength(3) })

    const waterfalls = client.frames.filter(frame => frame.type === 'item'
      && frame.streamId === client.streamId
      && typeof frame.value === 'object'
      && frame.value !== null
      && Object.hasOwn(frame.value, 'eventId'))
    expect(waterfalls.map((frame): string => Reflect.get(frame.value as object, 'event') as string))
      .toEqual(['approval/request', 'user-questions/request'])

    const removed = [approval.pending, question.pending, other].map(pending =>
      expect(pending.outcome).rejects.toThrow('forwarded Remote event source was removed'))
    await unregister()
    await Promise.all(removed)
    client.socket.close()
  })

  it('settles device approvals and questions through the owning login', async () => {
    const host = await deviceSetup()
    const source = new RemoteEventSourceProbe()
    const unregister = host.ctx.effect(() => host.ctx.typertGateway.registerRemoteEvents(source.source, REMOTE_HOST))
    const client = await openEventClientAt(deviceOrigin(host), host.cookie, 'device-results')
    const leftovers: PendingInvocationProbe[] = []
    try {
      expect(await deviceResult(host, client.clientId, 'absent-event', { kind: 'result', value: 'allowed-once' }))
        .toMatchObject({ ok: true })

      const delegated = await pushDeviceApproval(host, source, client)
      expect(await deviceResult(host, client.clientId, delegated.frame.eventId, { kind: 'next' })).toMatchObject({ ok: true })
      leftovers.push(delegated.pending)

      const invalidValue = await pushDeviceApproval(host, source, client)
      expect(await deviceResult(host, client.clientId, invalidValue.frame.eventId, { kind: 'result', value: 'allowed-always' }))
        .toMatchObject({ ok: true })
      leftovers.push(invalidValue.pending)

      const rejectedApproval = await pushDeviceApproval(host, source, client)
      expect(await deviceResult(host, client.clientId, rejectedApproval.frame.eventId, {
        kind: 'rejected', error: { name: 'ApprovalError', message: 'declined', code: 'DECLINED' },
      })).toMatchObject({ ok: true })
      leftovers.push(rejectedApproval.pending)

      const invalidAnswer = await pushDeviceQuestion(host, source, client)
      expect(await deviceResult(host, client.clientId, invalidAnswer.frame.eventId, {
        kind: 'result', value: { answers: [{ id: 'q1', selected: ['Z'] }] },
      })).toMatchObject({ ok: true })
      leftovers.push(invalidAnswer.pending)

      expect(host.ctx.typertGateway.getPendingRemoteEvents()).toHaveLength(4)
      for (const pending of leftovers) expect(pending.resolve).not.toHaveBeenCalled()

      const allowed = await pushDeviceApproval(host, source, client)
      expect(await deviceResult(host, client.clientId, allowed.frame.eventId, { kind: 'result', value: 'allowed-once' }))
        .toMatchObject({ ok: true })
      await expect(allowed.pending.outcome).resolves.toEqual({ kind: 'result', value: 'allowed-once' })

      const denied = await pushDeviceApproval(host, source, client)
      expect(await deviceResult(host, client.clientId, denied.frame.eventId, { kind: 'result', value: 'rejected' }))
        .toMatchObject({ ok: true })
      await expect(denied.pending.outcome).resolves.toEqual({ kind: 'result', value: 'rejected' })

      const answered = await pushDeviceQuestion(host, source, client)
      const answer = { answers: [{ id: 'q1', selected: ['B'] }] }
      expect(await deviceResult(host, client.clientId, answered.frame.eventId, { kind: 'result', value: answer }))
        .toMatchObject({ ok: true })
      await expect(answered.pending.outcome).resolves.toEqual({ kind: 'result', value: answer })
    } finally {
      const removed = leftovers.map(pending =>
        expect(pending.outcome).rejects.toThrow('forwarded Remote event source was removed'))
      await unregister()
      await Promise.all(removed)
      client.socket.close()
    }
  })

  it('restores device question cancellations and timeouts from the owning login', async () => {
    const host = await deviceSetup()
    const source = new RemoteEventSourceProbe()
    const unregister = host.ctx.effect(() => host.ctx.typertGateway.registerRemoteEvents(source.source, REMOTE_HOST))
    const client = await openEventClientAt(deviceOrigin(host), host.cookie, 'device-waits')
    const leftovers: PendingInvocationProbe[] = []
    const timeoutRejection = {
      kind: 'rejected',
      error: { name: 'UserQuestionError', message: 'device wait expired', code: 'ASK_TIMED_OUT' },
    }
    try {
      const cancelled = await pushDeviceQuestion(host, source, client)
      const cancelledOutcome = expect(cancelled.pending.outcome).rejects.toMatchObject({
        name: 'UserQuestionError',
        code: 'ASK_CANCELLED',
        message: 'the user cancelled ask_user_question',
      })
      expect(await deviceResult(host, client.clientId, cancelled.frame.eventId, {
        kind: 'rejected', error: { name: 'UserQuestionError', message: 'cancelled on the device', code: 'ASK_CANCELLED' },
      })).toMatchObject({ ok: true })
      await cancelledOutcome

      const timed = await pushDeviceQuestion(host, source, client, { value: { timed: true, callId: 'call-1' } })
      const timedOutcome = expect(timed.pending.outcome).rejects.toMatchObject({
        name: 'UserQuestionError',
        code: 'ASK_TIMED_OUT',
        message: 'ask_user_question timed out before the user answered',
      })
      expect(await deviceResult(host, client.clientId, timed.frame.eventId, timeoutRejection)).toMatchObject({ ok: true })
      await timedOutcome

      const unmarkedWaits: ({ readonly value: unknown } | undefined)[] = [
        undefined,
        { value: null },
        { value: [] },
        { value: {} },
        { value: { timed: false, callId: 'call-2' } },
        { value: { timed: true, callId: 7 } },
      ]
      for (const wait of unmarkedWaits) {
        const question = await pushDeviceQuestion(host, source, client, wait)
        expect(await deviceResult(host, client.clientId, question.frame.eventId, timeoutRejection)).toMatchObject({ ok: true })
        expect(question.pending.reject).not.toHaveBeenCalled()
        leftovers.push(question.pending)
      }

      const otherCode = await pushDeviceQuestion(host, source, client)
      expect(await deviceResult(host, client.clientId, otherCode.frame.eventId, {
        kind: 'rejected', error: { name: 'UserQuestionError', message: 'offline', code: 'DEVICE_OFFLINE' },
      })).toMatchObject({ ok: true })
      leftovers.push(otherCode.pending)

      const noCode = await pushDeviceQuestion(host, source, client)
      expect(await deviceResult(host, client.clientId, noCode.frame.eventId, {
        kind: 'rejected', error: { name: 'Error', message: 'offline' },
      })).toMatchObject({ ok: true })
      leftovers.push(noCode.pending)
    } finally {
      const removed = leftovers.map(pending =>
        expect(pending.outcome).rejects.toThrow('forwarded Remote event source was removed'))
      await unregister()
      await Promise.all(removed)
      client.socket.close()
    }
  })

  it('requires write scope for device event settlement even after read delivery', async () => {
    const host = await deviceSetup({}, {}, ['sessions:read'])
    const source = new RemoteEventSourceProbe()
    const unregister = host.ctx.effect(() => host.ctx.typertGateway.registerRemoteEvents(source.source, REMOTE_HOST))
    const client = await openEventClientAt(deviceOrigin(host), host.cookie, 'read-only')
    const approval = await pushDeviceApproval(host, source, client)
    try {
      expect(await deviceResult(host, client.clientId, approval.frame.eventId, { kind: 'result', value: 'allowed-once' }))
        .toMatchObject({ ok: false })
      expect(approval.pending.resolve).not.toHaveBeenCalled()
    } finally {
      const settled = approval.pending.outcome.catch(() => undefined)
      await unregister()
      await settled
      client.socket.close()
    }
  })

  it('lets an admitted device follow its own access snapshot without session scopes', async () => {
    const host = await deviceSetup({}, {}, ['files:read'])
    const admission = await host.ctx.connection.admitTransport({ headers: { host: '127.0.0.1:' + String(host.ctx.webServer.port), cookie: host.cookie }, destroyed: false }, true)
    if ('rejection' in admission) throw new Error('device admission failed')
    const abort = new AbortController()
    try {
      const stream = await host.ctx.typertGateway.stream({ namespace: 'remoteAccess', method: 'follow', args: {}, peer: admission.peer, signal: abort.signal })
      const iterator = stream[Symbol.asyncIterator]()
      await expect(iterator.next()).resolves.toMatchObject({ value: { type: 'baseline', owner: false } })
      abort.abort()
      await iterator.return?.()
    } finally { abort.abort(); await admission.release() }
  })

  it('requires read scope for device approval listing', async () => {
    const host = await deviceSetup({}, {}, ['sessions:write'])
    const response = await fetch(`${deviceOrigin(host)}/api/deviceApproval/list`, {
      method: 'POST', headers: { 'content-type': 'application/json', cookie: host.cookie },
      body: JSON.stringify({ type: 'client-request', rpcId: 'restricted-list', method: 'deviceApproval/list', payload: { args: { sessionId: 'agent-1' } } }),
    })
    expect(serverResponseSchema.parse(await response.json()).result).toMatchObject({ ok: false })
  })

  it('refuses a device result presented by another login', async () => {
    const host = await deviceSetup()
    const source = new RemoteEventSourceProbe()
    const unregister = host.ctx.effect(() => host.ctx.typertGateway.registerRemoteEvents(source.source, REMOTE_HOST))
    const client = await openEventClientAt(deviceOrigin(host), host.cookie, 'device-other')
    try {
      const approval = await pushDeviceApproval(host, source, client)
      const other = peerFor(host.ctx, {
        kind: 'remote-device',
        deviceId: '16fd2706-8baf-433b-82eb-8c7fada847da' as Extract<Principal, { kind: 'remote-device' }>['deviceId'],
      })
      const handler = host.ctx.connection.createSharedFetchHandler('/api')
      const response = await handler.fetch(new Request('http://localhost/api/$events/result', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          type: 'client-request',
          rpcId: 'other-login',
          method: '$events/result',
          payload: {
            args: {
              clientId: client.clientId,
              eventId: approval.frame.eventId,
              outcome: { kind: 'result', value: 'allowed-once' },
            },
          },
        }),
      }), other)
      expect(serverResponseSchema.parse(await response.json()).result).toMatchObject({
        ok: false,
        error: { code: 'gateway/interactions-forbidden', message: expect.stringContaining('belongs to another login') as string },
      })
      expect(approval.pending.resolve).not.toHaveBeenCalled()

      expect(await deviceResult(host, client.clientId, approval.frame.eventId, { kind: 'result', value: 'allowed-once' }))
        .toMatchObject({ ok: true })
      await expect(approval.pending.outcome).resolves.toEqual({ kind: 'result', value: 'allowed-once' })
    } finally {
      await unregister()
      client.socket.close()
    }
  })

  it('rejects a device upgrade beyond the transport budget with 503', async () => {
    const host = await deviceSetup({}, { maxDeviceTransports: 1 })
    const url = `${deviceOrigin(host).replace('http:', 'ws:')}/api/remote.mux`
    const headers = { cookie: host.cookie }
    const first = new WebSocket(url, { headers })
    await once(first, 'open')
    const second = new WebSocket(url, { headers })
    second.on('error', () => {})
    const responseEvent: unknown[] = await once(second, 'unexpected-response')
    const response = responseEvent[1] as IncomingMessage
    expect(response.statusCode).toBe(503)
    const body = await new Promise<string>((resolve) => {
      const chunks: Buffer[] = []
      response.on('data', (chunk: Buffer) => { chunks.push(chunk) })
      response.on('end', () => { resolve(Buffer.concat(chunks).toString('utf8')) })
      response.resume()
    })
    expect(body).toBe('service unavailable')
    const closed = new Promise<void>((resolve) => { second.once('close', () => { resolve() }) })
    second.terminate()
    await closed
    first.close()
    await once(first, 'close')
  })
})

async function setup(
  transport: boolean,
  gatewayConfig: GatewayConfig = {},
  ready?: AppReady,
): Promise<{ readonly ctx: Context; readonly service: FeedService }> {
  const ctx = new Context()
  roots.push(ctx)
  if (ready !== undefined) ctx.provide('appReady', ready)
  if (transport) {
    await ctx.plugin(WebServer, { host: '127.0.0.1', port: 0 })
    provideBrowserCredentials(ctx)
  }
  await ctx.plugin(TypertRegistry)
  await ctx.plugin(RemoteAccessService)
  await ctx.plugin(TypertGatewayService, gatewayConfig)
  if (transport) {
    await ctx.plugin({ inject: [...connectionInject], apply: applyConnection })
  }
  await ctx.plugin(FeedService)
  ctx.typert.register({
    package: '@fixture/feed',
    face: 'host',
    schemas: [],
    model: { services: [], events: [], objects: [] },
    invocations: descriptors(),
  })
  const receiver = ctx.get('feed') as unknown as FeedService & { [symbols.original]?: FeedService }
  return { ctx, service: receiver[symbols.original] ?? receiver }
}

async function acceptsSocket(ctx: Context): Promise<boolean> {
  const socket = new WebSocket(`ws://127.0.0.1:${String(ctx.webServer.port)}/api/remote.mux`, {
    headers: { cookie: browserCookie(ctx) },
  })
  const closed = new Promise<void>((resolve) => { socket.once('close', () => { resolve() }) })
  const opened = await once(socket, 'open').then(() => true, () => false)
  if (opened) socket.close()
  await closed
  return opened
}

function descriptors(): InvocationDescriptor[] {
  const label = {
    name: 'label',
    wire: 'label',
    source: 'json' as const,
    codec: { mode: 'strict' as const, typeSymbol: '@fixture/feed#Label', create: () => z.string() },
  }
  const prefix = { ...label, name: 'prefix', wire: 'prefix' }
  const stream = (method: string, parameters: InvocationDescriptor['parameters'], schema: z.ZodType): InvocationDescriptor => ({
    id: `@fixture/feed#feed/${method}`,
    service: 'feed',
    namespace: 'feed',
    method,
    mode: 'stream',
    invocation: { kind: 'direct' },
    parameters,
    result: { mode: 'strict', typeSymbol: '@fixture/feed#Item', create: () => schema },
  })
  const withUplink = (method: string, parameters: InvocationDescriptor['parameters'], cancellable = true): InvocationDescriptor => ({
    ...stream(method, parameters, z.string()),
    uplink: { codec: { mode: 'strict', typeSymbol: '@fixture/feed#Item', create: () => z.string() } },
    ...(cancellable ? { cancellation: { parameter: 'signal' } } : {}),
  })
  return [
    withUplink('echo', [prefix]),
    withUplink('swallow', []),
    withUplink('ignore', [prefix], false),
    withUplink('hold', []),
    withUplink('peek', []),
    withUplink('drain', [], false),
    withUplink('rereads', [], false),
    stream('context', [label], z.string()),
    { ...stream('follow', [label], z.string()), cancellation: { parameter: 'signal' } },
    stream('sync', [label], z.string()),
    stream('items', [], z.string()),
    stream('invalid', [], z.string()),
    stream('nonJson', [], z.unknown()),
    stream('missing', [], z.string()),
    { ...stream('abortBeforeOpen', [], z.string()), cancellation: { parameter: 'signal' } },
    stream('reject', [], z.string()),
    stream('rejectWithNonJsonDetails', [], z.string()),
    {
      id: '@fixture/feed#feed/unary',
      service: 'feed',
      namespace: 'feed',
      method: 'unary',
      invocation: { kind: 'direct' },
      parameters: [label],
      result: { mode: 'strict', typeSymbol: '@fixture/feed#Item', create: () => z.string() },
    },
    {
      id: '@fixture/feed#feed/unaryUplink',
      service: 'feed',
      namespace: 'feed',
      method: 'unaryUplink',
      invocation: { kind: 'direct' },
      parameters: [],
      result: { mode: 'strict', typeSymbol: '@fixture/feed#Items', create: () => z.array(z.string()) },
    },
  ]
}

interface RemoteEventTestClient {
  readonly socket: WebSocket
  readonly frames: Record<string, unknown>[]
  readonly streamId: string
  readonly clientId: RemoteEventClientId
  readonly origin: string
  readonly cookie: string
}

async function openEventClient(ctx: Context, streamId: string): Promise<RemoteEventTestClient> {
  return openEventClientAt(`http://127.0.0.1:${String(ctx.webServer.port)}`, browserCookie(ctx), streamId)
}

/** Open one `$events` generation against an explicit origin and login cookie. */
async function openEventClientAt(origin: string, cookie: string, streamId: string): Promise<RemoteEventTestClient> {
  const socket = new WebSocket(`${origin.replace('http:', 'ws:')}/api/remote.mux`, {
    headers: { cookie },
  })
  await once(socket, 'open')
  const frames: Record<string, unknown>[] = []
  socket.on('message', (data) => { frames.push(JSON.parse(rawText(data)) as Record<string, unknown>) })
  sendOpen(socket, streamId, '$events', {})
  let clientId: RemoteEventClientId | undefined
  await vi.waitFor(() => {
    const ready = frames.find(frame => frame.type === 'item'
      && frame.streamId === streamId
      && typeof frame.value === 'object'
      && frame.value !== null
      && Reflect.get(frame.value, 'type') === 'ready')
    const candidate: unknown = ready === undefined ? undefined : Reflect.get(ready.value as object, 'clientId')
    expect(typeof candidate).toBe('string')
    if (typeof candidate === 'string') clientId = candidate as RemoteEventClientId
  })
  if (clientId === undefined) throw new Error('Remote event stream omitted its Client id')
  return { socket, frames, streamId, clientId, origin, cookie }
}

function deliveredInvocation(client: RemoteEventTestClient): RemoteEventInvocationFrame | undefined {
  for (const frame of client.frames) {
    if (frame.type !== 'item' || frame.streamId !== client.streamId) continue
    const value = frame.value
    if (typeof value !== 'object' || value === null || !Object.hasOwn(value, 'eventId')) continue
    return value as RemoteEventInvocationFrame
  }
  return undefined
}

/** Iterate one Gateway-internal forwarded-event stream with its frame union preserved. */
function eventFrameIterator(stream: AsyncIterable<unknown>): AsyncIterator<RemoteEventDownlinkFrame> {
  return stream[Symbol.asyncIterator]() as AsyncIterator<RemoteEventDownlinkFrame>
}

/** Open one forwarded-event generation for `peer` as a frame iterator. */
async function openEventFrames(ctx: Context, peer: PeerScope, signal: AbortSignal): Promise<AsyncIterator<RemoteEventDownlinkFrame>> {
  return eventFrameIterator(await ctx.typertGateway.wireStream.open('$events', { args: {} }, (async function* () {})(), peer, signal))
}

/** Read the next forwarded-event frame, failing when the stream ends early. */
async function nextEventFrame(iterator: AsyncIterator<RemoteEventDownlinkFrame>): Promise<RemoteEventDownlinkFrame> {
  const step = await iterator.next()
  if (step.done === true) throw new Error('expected a forwarded-event frame')
  return step.value
}

interface DeviceHost {
  readonly ctx: Context
  readonly cookie: string
}

/**
 * Mount a device-mode Host behind a declared HTTPS proxy origin and issue one
 * device login whose cookie every fixture transport shares.
 */
async function deviceSetup(
  gatewayConfig: GatewayConfig = {},
  connectionConfig: ConnectionConfig = {},
  scopes?: readonly DeviceScope[],
): Promise<DeviceHost> {
  const ctx = new Context()
  roots.push(ctx)
  await ctx.plugin(WebServer, { host: '127.0.0.1', port: 0 })
  provideBrowserCredentials(ctx)
  await ctx.plugin(TypertRegistry)
  await ctx.plugin(RemoteAccessService)
  await ctx.plugin(TypertGatewayService, gatewayConfig)
  // The login binds to the listener's own authority presented as the HTTPS
  // proxy origin, so every transport admits with its default Host header.
  const proxyOrigin = `https://127.0.0.1:${String(ctx.webServer.port)}`
  await ctx.plugin({ inject: [...connectionInject], apply: applyConnection }, {
    allowOwnerLogin: false,
    deviceProxyUrl: proxyOrigin,
    ...connectionConfig,
  })
  const tokens = new DeviceTokens(ctx.credentials)
  const device = await tokens.issue('Fixture laptop', scopes)
  const login = await tokens.exchange(device.token, proxyOrigin, { lifetimeMs: 60_000, maxSessionsPerDevice: 16 })
  if (login === undefined) throw new Error('fixture device exchange did not commit a login')
  return { ctx, cookie: `__Host-ocean-device=${login}` }
}

function deviceOrigin(host: DeviceHost): string {
  return `http://127.0.0.1:${String(host.ctx.webServer.port)}`
}

/** The latest waterfall frame of one event kind held by the client. */
function deliveredEvent(client: RemoteEventTestClient, event: string): RemoteEventInvocationFrame | undefined {
  let found: RemoteEventInvocationFrame | undefined
  for (const frame of client.frames) {
    if (frame.type !== 'item' || frame.streamId !== client.streamId) continue
    const value = frame.value
    if (typeof value !== 'object' || value === null || !Object.hasOwn(value, 'eventId')) continue
    if (Reflect.get(value, 'event') === event) found = value as RemoteEventInvocationFrame
  }
  return found
}

/** Push one approval waterfall and wait until the device client holds its delivery. */
async function pushDeviceApproval(
  host: DeviceHost,
  source: RemoteEventSourceProbe,
  client: RemoteEventTestClient,
): Promise<{ readonly pending: PendingInvocationProbe; readonly frame: RemoteEventInvocationFrame }> {
  const previous = deliveredEvent(client, 'approval/request')?.eventId
  const pending = pendingInvocation(host.ctx.extend())
  source.push({ ...pending.dispatch, event: 'approval/request' })
  await vi.waitFor(() => {
    const frame = deliveredEvent(client, 'approval/request')
    expect(frame).toBeDefined()
    expect(frame?.eventId).not.toBe(previous)
  })
  return { pending, frame: deliveredEvent(client, 'approval/request')! }
}

/** Push one question waterfall with an optional `wait` field and wait for its device delivery. */
async function pushDeviceQuestion(
  host: DeviceHost,
  source: RemoteEventSourceProbe,
  client: RemoteEventTestClient,
  wait?: { readonly value: unknown },
): Promise<{ readonly pending: PendingInvocationProbe; readonly frame: RemoteEventInvocationFrame }> {
  const previous = deliveredEvent(client, 'user-questions/request')?.eventId
  const pending = pendingInvocation(host.ctx.extend(), undefined, 'ask')
  source.push({
    ...pending.dispatch,
    event: 'user-questions/request',
    request: {
      agent: pending.dispatch.context.subject,
      questions: [{ id: 'q1', question: 'Choose a target', options: [{ label: 'A' }, { label: 'B' }] }],
      ...(wait === undefined ? {} : { wait: wait.value }),
    },
  })
  await vi.waitFor(() => {
    const frame = deliveredEvent(client, 'user-questions/request')
    expect(frame).toBeDefined()
    expect(frame?.eventId).not.toBe(previous)
  })
  return { pending, frame: deliveredEvent(client, 'user-questions/request')! }
}

/** Send one `$events/result` RPC as a fresh transport of the host's device login. */
async function deviceResult(host: DeviceHost, clientId: string, eventId: string, outcome: unknown): Promise<unknown> {
  const response = await fetch(`${deviceOrigin(host)}/api/$events/result`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: host.cookie },
    body: JSON.stringify({
      type: 'client-request',
      rpcId: 'device-result',
      method: '$events/result',
      payload: { args: { clientId, eventId, outcome } },
    }),
  })
  expect(response.status).toBe(200)
  return serverResponseSchema.parse(await response.json()).result
}

async function sendEventResult(
  client: RemoteEventTestClient,
  frame: RemoteEventInvocationFrame,
  outcome:
    | { readonly kind: 'next' }
    | { readonly kind: 'result'; readonly value?: unknown }
    | {
      readonly kind: 'rejected'
      readonly error: {
        readonly name: string
        readonly message: string
        readonly code?: string
        readonly details?: unknown
      }
    },
): Promise<void> {
  const rpcId = `remote-event-result-${client.streamId}`
  const response = await fetch(`${client.origin}/api/$events/result`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: client.cookie },
    body: JSON.stringify({
      type: 'client-request',
      rpcId,
      method: '$events/result',
      payload: {
        args: { clientId: client.clientId, eventId: frame.eventId, outcome },
      },
    }),
  })
  expect(response.status).toBe(200)
  const body = await response.json() as { readonly result?: { readonly ok?: boolean; readonly error?: { message?: string } } }
  if (body.result?.ok !== true) {
    throw new Error(body.result?.error?.message ?? 'Remote event result failed')
  }
}

function sendOpen(socket: WebSocket, streamId: string, endpoint: string, args: object): void {
  socket.send(JSON.stringify({ type: 'open', streamId, endpoint, payload: { args } }))
}

function rawText(data: RawData): string {
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8')
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString('utf8')
  return Buffer.from(data).toString('utf8')
}

function streamErrorMessage(frames: readonly Record<string, unknown>[], streamId: string): string | undefined {
  const error = frames.find(frame => frame.streamId === streamId)?.error
  if (typeof error !== 'object' || error === null) return undefined
  const message: unknown = Reflect.get(error, 'message')
  return typeof message === 'string' ? message : undefined
}

async function collect(source: AsyncIterable<unknown>): Promise<unknown[]> {
  const values: unknown[] = []
  for await (const value of source) values.push(value)
  return values
}

async function *toAsync<T>(values: readonly T[]): AsyncIterable<T> {
  for (const value of values) yield value
}

function neverYielding(): AsyncIterable<string> {
  return { [Symbol.asyncIterator]: () => ({ next: () => new Promise<IteratorResult<string>>(() => {}) }) }
}

function abortOf(signal: AbortSignal): Promise<void> {
  return new Promise<void>((resolve) => {
    if (signal.aborted) resolve()
    else signal.addEventListener('abort', () => { resolve() }, { once: true })
  })
}
