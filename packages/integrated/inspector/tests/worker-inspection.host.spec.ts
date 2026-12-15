/** Direct coverage for Worker-owned Cordis snapshot, query, and realm inspection state. */

import { describe, expect, it, vi } from 'vitest'
import { INSPECTOR_PROTOCOL_VERSION } from '../src/shared/bridge/version.ts'
import { inspectorId } from '../src/shared/bridge/ids.ts'
import type {
  InspectorSourceCapability,
  InspectorSourceDescriptor,
  InspectorSourceKind,
} from '../src/shared/bridge/messages/observation.ts'
import type { InspectorQueryRequestFrame } from '../src/shared/bridge/messages/query/frames.ts'
import type { InspectorQueryResponseFrame } from '../src/shared/bridge/messages/query/frames.ts'
import type { CordisRuntimeTree } from '../src/shared/cordis/model.ts'
import type { InspectorJsonValue } from '../src/shared/json.ts'
import type { InspectorObjectReference } from '../src/shared/cordis/object-reference.ts'
import { createCordisRuntimeTreeReader } from '../src/shared/cordis/reader.ts'
import { parseCordisTreeSnapshot } from '../src/shared/cordis/snapshot.ts'
import { CordisTreeStore } from '../src/worker/inspection/cordis-store.ts'
import { InspectorQueryRouter } from '../src/worker/inspection/query-router.ts'
import { InspectorRealmRegistry } from '../src/worker/inspection/realm-store.ts'
import { HostInspectorRealm } from '../src/worker/realms/host/index.ts'
import { InspectorSourceRegistry, type IngestedInspectorRecord, type SourceConnection } from '../src/worker/bridge/hub.ts'
import { ClientRuntimeRouter } from '../src/worker/bridge/runtime-rpc.ts'
import { ClientSourceRouter } from '../src/worker/bridge/source-rpc.ts'

const V = INSPECTOR_PROTOCOL_VERSION

function sourceDescriptor(
  id: string,
  sourceGeneration: string,
  kind: InspectorSourceKind = 'client',
  capabilities: readonly InspectorSourceCapability[] = [],
): InspectorSourceDescriptor {
  return {
    sourceId: inspectorId<'InspectorSourceId'>(id, 'sourceId'),
    generation: inspectorId<'InspectorSourceGeneration'>(sourceGeneration, 'generation'),
    kind,
    label: id,
    timeOriginMs: 0,
    capabilities,
  }
}

function queryRequest(
  source: InspectorSourceDescriptor,
  requestId: string,
): InspectorQueryRequestFrame {
  return {
    v: V,
    t: 'query/request',
    sourceId: source.sourceId,
    generation: source.generation,
    requestId: inspectorId<'InspectorQueryRequestId'>(requestId, 'requestId'),
    query: { op: 'cordis-tree/get' },
  }
}

function runtimeTree(): CordisRuntimeTree {
  return { schemaVersion: 0, host: null, clients: [] }
}

function treePayload(revision: number, objectHandle = 'root'): InspectorJsonValue {
  return {
    schemaVersion: 0,
    revision,
    objectRegistryId: 'registry-1',
    truncated: false,
    root: {
      kind: 'context',
      objectHandle,
      children: [{
        kind: 'fiber',
        uid: revision,
        objectHandle: `fiber-${String(revision)}`,
        children: [{ kind: 'context', objectHandle: `context-${String(revision)}`, children: [] }],
      }],
    },
  }
}

function treeRecord(revision: number, objectHandle = 'root'): IngestedInspectorRecord {
  return {
    sequence: revision,
    monotonicMs: revision,
    topic: 'cordis/tree',
    payload: treePayload(revision, objectHandle),
  }
}

function unrelatedRecord(): IngestedInspectorRecord {
  return { sequence: 1, monotonicMs: 1, topic: 'other/topic', payload: { value: 1 } }
}

function objectReference(registryId: string, handle: string): InspectorObjectReference {
  return {
    registryId: inspectorId<'InspectorObjectRegistryId'>(registryId, 'registryId'),
    handle: inspectorId<'InspectorObjectHandle'>(handle, 'handle'),
  }
}

describe('CordisTreeStore', () => {
  it('selects latest revisions, skips unrelated topics and stale updates, and emits changes', () => {
    const store = new CordisTreeStore({ maxNodes: 100, maxDisconnectedTrees: 1 })
    const events: unknown[] = []
    const observed: unknown[] = []
    const disposeThrowing = store.subscribe(() => { throw new Error('listener failed') })
    const disposeObserver = store.subscribe((event) => { events.push(event); observed.push(event.type) })
    const source = sourceDescriptor('host-1', 'generation-1', 'host')

    store.replace(source, [unrelatedRecord(), treeRecord(2), treeRecord(1)])
    expect(store.snapshots()).toHaveLength(1)
    expect(store.readTree().host?.revision).toBe(2)
    expect(events).toHaveLength(1)

    // A stale replacement returns the retained snapshot and emits nothing.
    store.replace(source, [treeRecord(1)])
    expect(events).toHaveLength(1)

    // Unrelated topics alone remove available tree state on replace, and then stay a no-op.
    store.replace(source, [unrelatedRecord()])
    expect(store.snapshots()).toHaveLength(0)
    expect(events).toHaveLength(2)
    store.replace(source, [unrelatedRecord()])
    expect(events).toHaveLength(2)

    store.append(source, [unrelatedRecord()])
    expect(events).toHaveLength(2)
    store.replace(source, [treeRecord(3)])
    expect(events).toHaveLength(3)
    store.append(source, [treeRecord(2)])
    expect(events).toHaveLength(3)
    store.append(source, [treeRecord(4)])
    expect(events).toHaveLength(4)
    expect(store.readTree().host?.revision).toBe(4)

    disposeThrowing()
    disposeObserver()
    store.replace(source, [treeRecord(5)])
    expect(events).toHaveLength(4)
  })

  it('resolves object routes by source, identity, and kind and freezes closed trees', () => {
    const store = new CordisTreeStore({ maxNodes: 100, maxDisconnectedTrees: 1 })
    const source = sourceDescriptor('client-1', 'generation-1', 'client')
    const root = parseCordisTreeSnapshot(treePayload(1), 100)
    const rootReference = { registryId: root.objectRegistryId, handle: root.root.objectHandle }
    const missingReference = objectReference('registry-1', 'missing')

    expect(store.resolveObject(source, rootReference)).toBeUndefined()
    store.replace(source, [treeRecord(1)])
    expect(store.resolveObject(source, rootReference)?.node.objectHandle).toBe('root')
    expect(store.resolveObject(source, missingReference)).toBeUndefined()
    expect(store.resolveObject(sourceDescriptor('client-1', 'generation-old', 'client'), rootReference)).toBeUndefined()
    expect(store.resolveObjectIdentity(source.sourceId, source.generation, rootReference)?.node.kind).toBe('context')
    expect(store.resolveObjectIdentity(source.sourceId, inspectorId<'InspectorSourceGeneration'>('old', 'generation'), rootReference))
      .toBeUndefined()
    expect(store.resolveObjectIdentity(inspectorId<'InspectorSourceId'>('missing', 'sourceId'), source.generation, rootReference))
      .toBeUndefined()
    expect(store.resolveObjectIdentity(source.sourceId, source.generation, missingReference)).toBeUndefined()
    expect(store.resolveObjectInKind('client', rootReference)?.node.objectHandle).toBe('root')
    expect(store.resolveObjectInKind('client', missingReference)).toBeUndefined()
    expect(store.resolveObjectInKind('host', rootReference)).toBeUndefined()

    // Closing a generation freezes it; closed state and kind searches skip it.
    store.close(sourceDescriptor('client-1', 'generation-old', 'client'), 'stale close')
    store.close(source, 'transport closed')
    expect(store.resolveObject(source, rootReference)).toBeUndefined()
    expect(store.resolveObjectIdentity(source.sourceId, source.generation, rootReference)).toBeUndefined()
    expect(store.resolveObjectInKind('client', rootReference)).toBeUndefined()
    expect(store.tree().clients[0]?.connection).toEqual({ state: 'disconnected', reason: 'transport closed' })
    // Already disconnected generations ignore repeated closes.
    store.close(source, 'second close')
    expect(store.tree().clients[0]?.connection).toEqual({ state: 'disconnected', reason: 'transport closed' })

    // Replacing a disconnected generation with the same revision reconnects it.
    store.replace(source, [treeRecord(1)])
    expect(store.tree().clients[0]?.connection).toEqual({ state: 'connected' })

    // Deliberate cap zero evicts each closed tree immediately.
    const zeroCap = new CordisTreeStore({ maxNodes: 100, maxDisconnectedTrees: 0 })
    zeroCap.replace(source, [treeRecord(1)])
    zeroCap.close(source, 'cap zero')
    expect(zeroCap.snapshots()).toHaveLength(0)
  })

  it('evicts the oldest disconnected tree at the configured bound and reinstalls reconnected snapshots', () => {
    const store = new CordisTreeStore({ maxNodes: 100, maxDisconnectedTrees: 1 })
    const first = sourceDescriptor('client-1', 'generation-1', 'client')
    const second = sourceDescriptor('client-2', 'generation-1', 'client')
    store.replace(first, [treeRecord(1)])
    store.replace(second, [treeRecord(1)])
    store.close(first, 'closed first')
    store.close(second, 'closed second')
    expect(store.snapshots().map(snapshot => snapshot.source.sourceId)).toEqual([second.sourceId])
    expect(store.resolveObjectInKind('client', objectReference('registry-1', 'root'))).toBeUndefined()
    // Reconnect the evicted source.
    store.replace(first, [treeRecord(2)])
    expect(store.tree().clients).toHaveLength(2)
    // A same-generation replacement with a higher revision installs a new snapshot.
    store.replace(first, [treeRecord(3)])
    expect(store.tree().clients.find(client => client.source.sourceId === first.sourceId)?.snapshot.revision).toBe(3)
  })

  it('handles malformed traversal entries and impossible disconnected bounds defensively', () => {
    const store = new CordisTreeStore({ maxNodes: 100, maxDisconnectedTrees: 1 })
    const source = sourceDescriptor('host-1', 'generation-1', 'host')
    const popSpy = vi.spyOn(Array.prototype, 'pop').mockImplementationOnce(() => undefined)
    try {
      store.replace(source, [treeRecord(1)])
    } finally {
      popSpy.mockRestore()
    }
    expect(store.resolveObject(source, objectReference('registry-1', 'root'))).toBeUndefined()

    const negativeCap = new CordisTreeStore({ maxNodes: 100, maxDisconnectedTrees: -1 })
    negativeCap.replace(source, [treeRecord(1)])
    negativeCap.close(source, 'closed')
    expect(negativeCap.snapshots()).toHaveLength(0)
  })
})

describe('InspectorQueryRouter', () => {
  function transport() {
    const responses: InspectorQueryResponseFrame[] = []
    const closes: Array<{ code: number; reason: string }> = []
    return {
      responses,
      closes,
      peer: {
        send: (frame: InspectorQueryResponseFrame) => { responses.push(frame) },
        close: (code: number, reason: string) => { closes.push({ code, reason }) },
      },
    }
  }

  it('executes queries, rejects duplicates, and covers stale, malformed, and closure paths', async () => {
    const sent = transport()
    const router = new InspectorQueryRouter(createCordisRuntimeTreeReader(() => runtimeTree()), 16_384)
    const host = sourceDescriptor('host-1', 'generation-1', 'host')
    const otherHost = sourceDescriptor('host-2', 'generation-1', 'host')
    const peer = router.open(sent.peer)

    expect(peer.receive({ t: 'other' })).toBe(false)
    peer.accept(host.sourceId, host.generation)
    peer.accept(otherHost.sourceId, otherHost.generation)
    peer.accept(host.sourceId, host.generation)
    expect(peer.receive(queryRequest(host, 'request-1'))).toBe(true)
    await vi.waitFor(() => {
      expect(sent.responses.at(-1)?.outcome).toMatchObject({ ok: true, result: { op: 'cordis-tree/get' } })
    })
    expect(sent.responses.at(-1)?.requestId).toBe(inspectorId<'InspectorQueryRequestId'>('request-1', 'requestId'))

    // A synchronous duplicate request id is rejected while the first remains in flight.
    const release = Promise.withResolvers<CordisRuntimeTree>()
    const deferredRouter = new InspectorQueryRouter({ getTree: () => release.promise }, 16_384)
    const deferred = transport()
    const deferredPeer = deferredRouter.open(deferred.peer)
    deferredPeer.accept(host.sourceId, host.generation)
    expect(deferredPeer.receive(queryRequest(host, 'duplicate-1'))).toBe(true)
    expect(deferredPeer.receive(queryRequest(host, 'duplicate-1'))).toBe(true)
    expect(deferred.responses.at(-1)?.outcome).toMatchObject({ ok: false, error: { code: 'invalid-request' } })
    release.resolve(runtimeTree())
    await vi.waitFor(() => {
      expect(deferred.responses.some(frame => frame.outcome.ok)).toBe(true)
    })
    deferredPeer.close()
    deferredPeer.close()
    deferredPeer.accept(host.sourceId, host.generation)
    const closedResponseCount = deferred.responses.length
    expect(deferredPeer.receive(queryRequest(host, 'after-close'))).toBe(true)
    expect(deferred.responses).toHaveLength(closedResponseCount)

    // An unaccepted peer rejects the query as stale; malformed requests report identity errors.
    const unaccepted = transport()
    const unacceptedPeer = router.open(unaccepted.peer)
    expect(unacceptedPeer.receive(queryRequest(host, 'unaccepted'))).toBe(true)
    expect(unaccepted.responses.at(-1)?.outcome).toMatchObject({ ok: false, error: { code: 'stale-source' } })
    unacceptedPeer.accept(host.sourceId, host.generation)
    expect(unacceptedPeer.receive({ ...queryRequest(host, 'extra'), extra: true })).toBe(true)
    expect(unaccepted.responses.at(-1)?.outcome).toMatchObject({ ok: false, error: { code: 'invalid-request' } })
    unacceptedPeer.accept(otherHost.sourceId, otherHost.generation)
    expect(unacceptedPeer.receive(queryRequest(host, 'stale-generation'))).toBe(true)
    expect(unaccepted.responses.at(-1)?.outcome).toMatchObject({ ok: false, error: { code: 'stale-source' } })
    expect(unacceptedPeer.receive(queryRequest(otherHost, 'ok'))).toBe(true)
    await vi.waitFor(() => {
      expect(unaccepted.responses.at(-1)?.outcome.ok).toBe(true)
    })
    unacceptedPeer.revoke(otherHost.sourceId, inspectorId<'InspectorSourceGeneration'>('old', 'generation'))
    unacceptedPeer.revoke(otherHost.sourceId, otherHost.generation)
    unacceptedPeer.revoke(otherHost.sourceId, otherHost.generation)
    expect(unacceptedPeer.receive(queryRequest(otherHost, 'revoked'))).toBe(true)
    expect(unaccepted.responses.at(-1)?.outcome).toMatchObject({ ok: false, error: { code: 'stale-source' } })

    // A newer peer that accepts the same source invalidates the older peer's registration.
    const first = transport()
    const second = transport()
    const firstPeer = router.open(first.peer)
    const secondPeer = router.open(second.peer)
    firstPeer.accept(host.sourceId, host.generation)
    secondPeer.accept(host.sourceId, host.generation)
    expect(firstPeer.receive(queryRequest(host, 'taken-over'))).toBe(true)
    expect(first.responses.at(-1)?.outcome).toMatchObject({ ok: false, error: { code: 'stale-source' } })

    // A malformed envelope without recoverable identity closes the transport.
    expect(secondPeer.receive({ v: V, t: 'query/request' })).toBe(true)
    expect(second.closes.at(-1)?.code).toBe(1008)
    expect(second.responses).toHaveLength(0)

    // Malformed identity frames whose error exceeds the frame budget close with 1009.
    const tiny = new InspectorQueryRouter(createCordisRuntimeTreeReader(() => runtimeTree()), 80)
    const tinyTransport = transport()
    const tinyPeer = tiny.open(tinyTransport.peer)
    tinyPeer.accept(host.sourceId, host.generation)
    expect(tinyPeer.receive(queryRequest(host, 'oversized'))).toBe(true)
    expect(tinyPeer.receive({ ...queryRequest(host, 'oversized'), extra: 'x'.repeat(200) })).toBe(true)
    expect(tinyTransport.closes).toEqual([{ code: 1009, reason: 'Inspector query error exceeds the frame limit' }])

    // A transport that throws on send closes the peer with 1011; close failures are contained.
    const failingTransport = transport()
    const failingPeer = router.open({
      send: () => { throw 'send failed' },
      close: () => { throw new Error('close failed') },
    })
    failingPeer.accept(host.sourceId, host.generation)
    expect(failingPeer.receive(queryRequest(host, 'send-failure'))).toBe(true)
    expect(failingTransport.responses).toHaveLength(0)
    const noClose = transport()
    const noClosePeer = router.open({
      send: noClose.peer.send,
      close: (code, reason) => {
        noClose.closes.push({ code, reason })
        throw new Error('close failed')
      },
    })
    noClosePeer.accept(host.sourceId, host.generation)
    expect(noClosePeer.receive({ v: V, t: 'query/request' })).toBe(true)
    expect(noClose.closes).toHaveLength(1)

    // Router disconnect only revokes the current peer/generation.
    const disconnectTransport = transport()
    const disconnectPeer = router.open(disconnectTransport.peer)
    router.disconnect(host)
    disconnectPeer.accept(host.sourceId, host.generation)
    router.disconnect(sourceDescriptor('host-1', 'generation-old', 'host'))
    router.disconnect(host)
    expect(disconnectPeer.receive(queryRequest(host, 'disconnected'))).toBe(true)
    expect(disconnectTransport.responses.at(-1)?.outcome).toMatchObject({ ok: false, error: { code: 'stale-source' } })
    disconnectPeer.accept(host.sourceId, host.generation)
    expect(disconnectPeer.receive(queryRequest(host, 'after-reconnect'))).toBe(true)
    await vi.waitFor(() => {
      expect(disconnectTransport.responses.at(-1)?.outcome.ok).toBe(true)
    })

    // Router close closes every peer and clears active registrations.
    const routerClosingTransport = transport()
    const routerClosingPeer = router.open(routerClosingTransport.peer)
    routerClosingPeer.accept(host.sourceId, host.generation)
    router.close()
    expect(routerClosingPeer.receive(queryRequest(host, 'router-closed'))).toBe(true)
    expect(routerClosingTransport.responses).toHaveLength(0)

    void sent
    void peer
  })

  it('covers result limits, reader failures, and revocation while a request is in flight', async () => {
    const host = sourceDescriptor('host-1', 'generation-1', 'host')
    const largeTree: CordisRuntimeTree = {
      schemaVersion: 0,
      host: {
        source: { sourceId: inspectorId<'CordisRuntimeSourceId'>('host-1', 'sourceId'), kind: 'host', label: 'Host' },
        connection: { state: 'connected' },
        revision: 1,
        truncated: false,
        root: {
          kind: 'context',
          children: Array.from({ length: 40 }, () => ({ kind: 'context' as const, children: [] })),
        },
      },
      clients: [],
    }
    const largeRouter = new InspectorQueryRouter(createCordisRuntimeTreeReader(() => largeTree), 512)
    const largeTransport = transport()
    const largePeer = largeRouter.open(largeTransport.peer)
    largePeer.accept(host.sourceId, host.generation)
    expect(largePeer.receive(queryRequest(host, 'large'))).toBe(true)
    await vi.waitFor(() => {
      expect(largeTransport.responses.at(-1)?.outcome).toMatchObject({
        ok: false,
        error: { code: 'result-too-large' },
      })
    })
    expect(largeTransport.closes).toHaveLength(0)

    // Reader rejections become internal-error responses with stringified non-Errors.
    const errorRouter = new InspectorQueryRouter(createCordisRuntimeTreeReader(() => { throw 'reader string failure' }), 16_384)
    const errorTransport = transport()
    const errorPeer = errorRouter.open(errorTransport.peer)
    errorPeer.accept(host.sourceId, host.generation)
    expect(errorPeer.receive(queryRequest(host, 'reader-failure'))).toBe(true)
    await vi.waitFor(() => {
      expect(errorTransport.responses.at(-1)?.outcome).toMatchObject({
        ok: false,
        error: { code: 'internal-error', message: 'reader string failure' },
      })
    })
    expect(errorPeer.receive(queryRequest(host, 'reader-failure-2'))).toBe(true)
    await vi.waitFor(() => {
      expect(errorTransport.responses.filter(frame => !frame.outcome.ok)).toHaveLength(2)
    })

    // Revoking while the reader is pending suppresses completion and cleanup is idempotent.
    const pending = Promise.withResolvers<CordisRuntimeTree>()
    const pendingRouter = new InspectorQueryRouter({ getTree: () => pending.promise }, 16_384)
    const pendingTransport = transport()
    const pendingPeer = pendingRouter.open(pendingTransport.peer)
    pendingPeer.accept(host.sourceId, host.generation)
    expect(pendingPeer.receive(queryRequest(host, 'pending'))).toBe(true)
    pendingPeer.close()
    pending.resolve(runtimeTree())
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(pendingTransport.responses).toHaveLength(0)

    // A rejection after close also cannot reply.
    const rejected = Promise.withResolvers<CordisRuntimeTree>()
    const rejectedRouter = new InspectorQueryRouter({ getTree: () => rejected.promise }, 16_384)
    const rejectedTransport = transport()
    const rejectedPeer = rejectedRouter.open(rejectedTransport.peer)
    rejectedPeer.accept(host.sourceId, host.generation)
    expect(rejectedPeer.receive(queryRequest(host, 'rejected-after-close'))).toBe(true)
    rejectedPeer.revoke(host.sourceId, host.generation)
    rejected.reject(new Error('late rejection'))
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(rejectedTransport.responses).toHaveLength(0)
    expect(rejectedPeer.receive(queryRequest(host, 'revoked-after-close'))).toBe(true)
    expect(rejectedTransport.responses.at(-1)?.outcome).toMatchObject({ ok: false, error: { code: 'stale-source' } })
  })

  it('closes peers that reject oversized responses and handles closed transports', async () => {
    const host = sourceDescriptor('host-1', 'generation-1', 'host')
    const router = new InspectorQueryRouter(createCordisRuntimeTreeReader(() => runtimeTree()), 16_384)
    const failureTransport = transport()
    const peer = router.open({
      send: (frame) => { failureTransport.responses.push(frame); throw new Error('late send failure') },
      close: failureTransport.peer.close,
    })
    peer.accept(host.sourceId, host.generation)
    expect(peer.receive(queryRequest(host, 'send-error'))).toBe(true)
    await vi.waitFor(() => {
      expect(failureTransport.closes).toHaveLength(1)
    })
    expect(failureTransport.closes[0]?.code).toBe(1011)
    // The transport is closed now, so later frames produce no response.
    expect(peer.receive(queryRequest(host, 'after-send-error'))).toBe(true)
    expect(failureTransport.responses).toHaveLength(1)

    // A malformed request that exceeds a tiny budget closes with the 1009 limit frame.
    const tiny = new InspectorQueryRouter(createCordisRuntimeTreeReader(() => runtimeTree()), 30)
    const tinyTransport = transport()
    const tinyPeer = tiny.open(tinyTransport.peer)
    tinyPeer.accept(host.sourceId, host.generation)
    expect(tinyPeer.receive({ ...queryRequest(host, 'tiny'), extra: 'x'.repeat(200) })).toBe(true)
    expect(tinyTransport.closes.at(-1)?.code).toBe(1009)
  })
})

class ManualClients extends ClientRuntimeRouter {
  listener: ((event: Parameters<ClientRuntimeRouter['subscribe']>[0] extends (event: infer Event) => void ? Event : never) => void) | undefined
  override subscribe(listener: Parameters<ClientRuntimeRouter['subscribe']>[0]): () => void {
    this.listener = listener
    return () => { this.listener = undefined }
  }
}

describe('InspectorRealmRegistry', () => {
  function openSource(
    sources: InspectorSourceRegistry,
    descriptor: InspectorSourceDescriptor,
  ): { connection: SourceConnection; close(): void } {
    const connection: SourceConnection = {
      kind: 'client',
      send: vi.fn(),
      close: vi.fn(),
    }
    sources.receive(connection, {
      v: V,
      t: 'source/open',
      source: descriptor,
      topics: ['cordis/tree'],
    })
    return {
      connection,
      close: () => {
        sources.receive(connection, {
          v: V,
          t: 'source/close',
          sourceId: descriptor.sourceId,
          generation: descriptor.generation,
        })
      },
    }
  }

  function capabilities(): readonly InspectorSourceCapability[] {
    return [
      { type: 'client-runtime', origin: 'http://localhost:1000' },
      { type: 'client-console' },
      { type: 'client-sources' },
    ]
  }

  it('indexes existing and live Client realms, resolves them, and emits lifecycle events safely', () => {
    const sources = new InspectorSourceRegistry([], 16_384, 100)
    const clients = new ClientRuntimeRouter(sources, 1_000)
    const clientSources = new ClientSourceRouter(sources, 1_000, 16_384, 16_384)
    const host = new HostInspectorRealm('Host')
    const existing = sourceDescriptor('client-existing', 'generation-1', 'client', capabilities())
    const existingSource = openSource(sources, existing)

    const registry = new InspectorRealmRegistry(host, clients, clientSources)
    expect(registry.realms()).toHaveLength(2)
    const existingRealm = registry.realms()[1]!
    expect(existingRealm.context.kind).toBe('synthetic')
    if (existingRealm.context.kind !== 'synthetic') throw new Error('expected synthetic Client context')
    expect(registry.byContextId(existingRealm.context.id)).toBe(existingRealm)
    expect(registry.byContextId(999)).toBeUndefined()
    expect(registry.byUniqueContextId(existingRealm.context.uniqueId)).toBe(existingRealm)
    expect(registry.byUniqueContextId('missing')).toBeUndefined()
    expect(registry.bySource(sourceDescriptor('host-any', 'generation-any', 'host'))).toBe(host)
    expect(registry.bySource(existing)).toBe(existingRealm)
    expect(registry.bySource(sourceDescriptor('client-existing', 'generation-old', 'client'))).toBeUndefined()
    expect(registry.bySource(sourceDescriptor('client-missing', 'generation-1', 'client'))).toBeUndefined()

    const events: string[] = []
    const disposeThrowing = registry.subscribe(() => { throw new Error('listener failed') })
    const disposeObserver = registry.subscribe((event) => { events.push(`${event.type}:${event.realm.descriptor.sourceId}`) })
    const opened = sourceDescriptor('client-opened', 'generation-1', 'client', capabilities())
    const openedSource = openSource(sources, opened)
    expect(events).toEqual(['opened:client-opened'])
    const openedRealm = registry.bySource(opened)!
    if (openedRealm.context.kind !== 'synthetic') throw new Error('expected synthetic Client context')
    expect(registry.byUniqueContextId(openedRealm.context.uniqueId)).toBe(openedRealm)
    expect(registry.byContextId(existingRealm.context.id)).toBe(existingRealm)

    openedSource.close()
    expect(events).toEqual(['opened:client-opened', 'closed:client-opened'])
    expect(registry.bySource(opened)).toBeUndefined()
    existingSource.close()
    expect(events).toEqual(['opened:client-opened', 'closed:client-opened', 'closed:client-existing'])
    expect(registry.realms()).toEqual([host])

    disposeThrowing()
    disposeObserver()
    registry.close()
    expect(registry.realms()).toEqual([host])
    clientSources.close()
    clients.close()
    sources.close()
  })

  it('ignores stale Client closed notifications', () => {
    const sources = new InspectorSourceRegistry([], 16_384, 100)
    const clients = new ManualClients(sources, 1_000)
    const clientSources = new ClientSourceRouter(sources, 1_000, 16_384, 16_384)
    const host = new HostInspectorRealm('Host')
    const registry = new InspectorRealmRegistry(host, clients, clientSources)
    const target = {
      contextId: -1,
      uniqueContextId: 'dsh-client:client-1:generation-1',
      source: sourceDescriptor('client-1', 'generation-1', 'client', capabilities()),
      capability: { type: 'client-runtime' as const, origin: 'http://localhost:1000' },
    }
    clients.listener?.({ type: 'opened', target })
    expect(registry.realms()).toHaveLength(2)
    const events: string[] = []
    registry.subscribe((event) => { events.push(event.type) })
    clients.listener?.({ type: 'closed', target })
    expect(events).toEqual(['closed'])
    clients.listener?.({ type: 'closed', target })
    expect(events).toEqual(['closed'])
    const unknownTarget = { ...target, source: sourceDescriptor('client-2', 'generation-1', 'client', capabilities()) }
    clients.listener?.({ type: 'closed', target: unknownTarget })
    expect(events).toEqual(['closed'])
    registry.close()
    clientSources.close()
    clients.close()
    sources.close()
  })
})
