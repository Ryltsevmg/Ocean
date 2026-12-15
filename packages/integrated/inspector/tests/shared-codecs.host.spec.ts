/** Direct coverage for shared Inspector wire codecs and query correlation. */

import { describe, expect, it, vi } from 'vitest'
import { INSPECTOR_PROTOCOL_VERSION } from '../src/shared/bridge/version.ts'
import {
  parseInspectorClientBootstrap,
  parseInspectorHostControl,
  parseInspectorWorkerConfig,
  parseInspectorWorkerControl,
} from '../src/shared/bridge/control-codec.ts'
import {
  isInspectorQueryRequestEnvelope,
  isInspectorQueryResponseEnvelope,
  parseInspectorQueryFrameIdentity,
  parseInspectorQueryRequestFrame,
  parseInspectorQueryResponseFrame,
} from '../src/shared/bridge/messages/query/codec.ts'
import { InspectorQueryConnection, InspectorQueryRemoteError } from '../src/shared/bridge/rpc.ts'
import { parseClientRuntimeCommand } from '../src/shared/bridge/messages/runtime/command-codec.ts'
import {
  parseClientRuntimeExceptionDetails,
  parseClientRuntimeRemoteObject,
  parseClientRuntimeResult,
  parseClientRuntimeStackTrace,
} from '../src/shared/bridge/messages/runtime/value-codec.ts'
import {
  parseClientRuntimeCancelFrame,
  parseClientRuntimeCapability,
  parseClientRuntimeRequestFrame,
  parseClientRuntimeResponseAcknowledgedFrame,
  parseClientRuntimeResponseFrame,
  parseClientRuntimeSessionClosedFrame,
} from '../src/shared/bridge/messages/runtime/frames.ts'
import {
  parseClientConsoleCapability,
  parseClientConsoleControlFrame,
  parseClientConsoleEventFrame,
} from '../src/shared/bridge/messages/runtime/console-frames.ts'
import {
  parseClientSourceCommand,
  parseClientSourceResult,
} from '../src/shared/bridge/messages/sources/codec.ts'
import {
  parseClientSourcesCapability,
  parseClientSourceRequestFrame,
  parseClientSourceResponseFrame,
  parseClientSourceSessionClosedFrame,
} from '../src/shared/bridge/messages/sources/frames.ts'
import {
  parseSourceFrame,
  parseWorkerSourceFrame,
} from '../src/shared/bridge/messages/observation.ts'
import { inspectorId } from '../src/shared/bridge/ids.ts'

const V = INSPECTOR_PROTOCOL_VERSION

const workerConfig = {
  host: '127.0.0.1',
  startPort: 0,
  targetId: 'target-1',
  clientToken: 'token-1',
  clientOrigins: ['http://localhost:1000'],
  maxSourceFrameBytes: 1024,
  maxSourceRecordsPerFrame: 2,
  maxRetainedRequests: 3,
  maxJournalBytes: 4,
  clientRuntimeTimeoutMs: 5,
  maxCordisNodes: 6,
  maxDisconnectedCordisTrees: 0,
  maxClientSourceBytes: 7,
}

const bootstrap = {
  endpoint: 'ws://127.0.0.1:1234/ingest',
  protocol: 'protocol-1',
  maxQueuedRecords: 1,
  maxQueuedBytes: 2,
  maxRecordsPerFrame: 3,
  maxFrameBytes: 4,
  reconnectBaseMs: 5,
  reconnectMaxMs: 6,
  queryTimeoutMs: 7,
  maxRuntimeObjectsPerSession: 8,
  maxRuntimePropertiesPerResult: 9,
  maxCordisNodes: 10,
  maxClientSourceBytes: 11,
}

const registeredTree = {
  schemaVersion: 0,
  host: {
    source: { sourceId: 'host-1', kind: 'host', label: 'Host' },
    connection: { state: 'connected' },
    revision: 1,
    truncated: false,
    root: { kind: 'context', children: [] },
  },
  clients: [],
}

const requestId = 'request-1'
const sourceId = 'host-1'
const generation = 'generation-1'
const sessionId = 'session-1'

function queryRequest(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    v: V,
    t: 'query/request',
    sourceId,
    generation,
    requestId,
    query: { op: 'cordis-tree/get' },
    ...overrides,
  }
}

function queryResponse(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    v: V,
    t: 'query/response',
    sourceId,
    generation,
    requestId,
    outcome: { ok: true, result: { op: 'cordis-tree/get', tree: registeredTree } },
    ...overrides,
  }
}

function runtimeEnvelope(t: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { v: V, t, sourceId, generation, sessionId, ...extra }
}

function remoteObject(descriptor: unknown, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { descriptor, ...extra }
}

describe('control codecs', () => {
  it('decodes Worker configuration and rejects every invalid field', () => {
    expect(parseInspectorWorkerConfig(workerConfig)).toEqual(workerConfig)
    expect(() => parseInspectorWorkerConfig(null)).toThrow('must be an object')
    expect(() => parseInspectorWorkerConfig({ ...workerConfig, extra: true })).toThrow('unknown field')
    expect(() => parseInspectorWorkerConfig({ ...workerConfig, host: '0.0.0.0' })).toThrow('Worker host')
    expect(() => parseInspectorWorkerConfig({ ...workerConfig, targetId: 1 })).toThrow('targetId')
    expect(() => parseInspectorWorkerConfig({ ...workerConfig, targetId: '' })).toThrow('targetId')
    expect(() => parseInspectorWorkerConfig({ ...workerConfig, clientToken: 1 })).toThrow('clientToken')
    expect(() => parseInspectorWorkerConfig({ ...workerConfig, clientToken: '' })).toThrow('clientToken')
    expect(() => parseInspectorWorkerConfig({ ...workerConfig, clientOrigins: 'localhost' })).toThrow('clientOrigins')
    expect(() => parseInspectorWorkerConfig({ ...workerConfig, clientOrigins: [1] })).toThrow('clientOrigins')
    expect(() => parseInspectorWorkerConfig({ ...workerConfig, startPort: -1 })).toThrow('startPort')
    expect(() => parseInspectorWorkerConfig({ ...workerConfig, startPort: 65_536 })).toThrow('startPort')
    expect(() => parseInspectorWorkerConfig({ ...workerConfig, maxSourceFrameBytes: 0 })).toThrow('maxSourceFrameBytes')
    expect(() => parseInspectorWorkerConfig({ ...workerConfig, maxDisconnectedCordisTrees: -1 })).toThrow('maxDisconnectedCordisTrees')
  })

  it('decodes Host and Worker control messages', () => {
    expect(parseInspectorHostControl({ type: 'shutdown' })).toEqual({ type: 'shutdown' })
    expect(() => parseInspectorHostControl({ type: 'start' })).toThrow('unknown Host control')
    expect(() => parseInspectorHostControl(null)).toThrow('must be an object')
    expect(() => parseInspectorHostControl({ type: 'shutdown', extra: true })).toThrow('unknown field')
    expect(() => parseInspectorWorkerControl(null)).toThrow('must have a type')
    expect(() => parseInspectorWorkerControl({ type: 1 })).toThrow('must have a type')
    expect(parseInspectorWorkerControl({ type: 'ready', host: '127.0.0.1', port: 0, targetId: 't' }))
      .toEqual({ type: 'ready', host: '127.0.0.1', port: 0, targetId: 't' })
    expect(() => parseInspectorWorkerControl({ type: 'ready', host: 1, port: 0, targetId: 't' })).toThrow('ready identity')
    expect(() => parseInspectorWorkerControl({ type: 'ready', host: '127.0.0.1', port: 0, targetId: 1 })).toThrow('ready identity')
    expect(() => parseInspectorWorkerControl({ type: 'ready', host: '127.0.0.1', port: -1, targetId: 't' })).toThrow('port')
    expect(parseInspectorWorkerControl({ type: 'failure', message: 'broken' })).toEqual({ type: 'failure', message: 'broken' })
    expect(() => parseInspectorWorkerControl({ type: 'failure', message: 1 })).toThrow('invalid Worker failure')
    expect(parseInspectorWorkerControl({ type: 'stopped' })).toEqual({ type: 'stopped' })
    expect(() => parseInspectorWorkerControl({ type: 'stopped', extra: true })).toThrow('unknown field')
    expect(() => parseInspectorWorkerControl({ type: 'other' })).toThrow('unknown Worker control')
  })

  it('decodes the Client bootstrap and rejects invalid endpoints and bounds', () => {
    expect(parseInspectorClientBootstrap(bootstrap)).toEqual(bootstrap)
    expect(() => parseInspectorClientBootstrap(null)).toThrow('must be an object')
    expect(() => parseInspectorClientBootstrap({ ...bootstrap, endpoint: 1 })).toThrow('must be strings')
    expect(() => parseInspectorClientBootstrap({ ...bootstrap, protocol: 1 })).toThrow('must be strings')
    expect(() => parseInspectorClientBootstrap({ ...bootstrap, endpoint: 'not a url' })).toThrow('absolute URL')
    expect(() => parseInspectorClientBootstrap({ ...bootstrap, endpoint: 'http://127.0.0.1:1/x' })).toThrow('ws on 127.0.0.1')
    expect(() => parseInspectorClientBootstrap({ ...bootstrap, endpoint: 'ws://localhost:1/x' })).toThrow('ws on 127.0.0.1')
    expect(() => parseInspectorClientBootstrap({ ...bootstrap, protocol: '' })).toThrow('1 to 256')
    expect(() => parseInspectorClientBootstrap({ ...bootstrap, protocol: 'x'.repeat(257) })).toThrow('1 to 256')
    expect(() => parseInspectorClientBootstrap({ ...bootstrap, reconnectBaseMs: 2, reconnectMaxMs: 1 })).toThrow('reconnectMaxMs')
    expect(() => parseInspectorClientBootstrap({ ...bootstrap, maxQueuedRecords: 0 })).toThrow('maxQueuedRecords')
  })
})

describe('query codecs and connection', () => {
  it('classifies envelopes and validates request/response frames', () => {
    expect(isInspectorQueryRequestEnvelope({ t: 'query/request' })).toBe(true)
    expect(isInspectorQueryRequestEnvelope({ t: 'other' })).toBe(false)
    expect(isInspectorQueryRequestEnvelope(null)).toBe(false)
    expect(isInspectorQueryResponseEnvelope({ t: 'query/response' })).toBe(true)
    expect(isInspectorQueryResponseEnvelope({ t: 'other' })).toBe(false)
    expect(isInspectorQueryResponseEnvelope([])).toBe(false)

    expect(parseInspectorQueryRequestFrame(queryRequest())).toMatchObject({ query: { op: 'cordis-tree/get' } })
    expect(() => parseInspectorQueryRequestFrame(null)).toThrow('must be an object')
    expect(() => parseInspectorQueryRequestFrame(queryRequest({ extra: true }))).toThrow('unknown field')
    expect(() => parseInspectorQueryRequestFrame(queryRequest({ v: 99 }))).toThrow('invalid query request envelope')
    expect(() => parseInspectorQueryRequestFrame(queryRequest({ t: 'query/response' }))).toThrow('invalid query request envelope')
    expect(() => parseInspectorQueryRequestFrame(queryRequest({ query: null }))).toThrow('Inspector query')
    expect(() => parseInspectorQueryRequestFrame(queryRequest({ query: { op: 'unknown' } }))).toThrow('unknown query operation')

    expect(parseInspectorQueryFrameIdentity(queryRequest())).toEqual({
      sourceId: inspectorId<'InspectorSourceId'>(sourceId, 'sourceId'),
      generation: inspectorId<'InspectorSourceGeneration'>(generation, 'generation'),
      requestId: inspectorId<'InspectorQueryRequestId'>(requestId, 'requestId'),
    })
    expect(() => parseInspectorQueryFrameIdentity(null)).toThrow('invalid query request envelope')
    expect(() => parseInspectorQueryFrameIdentity(queryRequest({ v: 99 }))).toThrow('invalid query request envelope')
    expect(() => parseInspectorQueryFrameIdentity(queryRequest({ t: 'query/response' }))).toThrow('invalid query request envelope')

    expect(parseInspectorQueryResponseFrame(queryResponse())).toMatchObject({ outcome: { ok: true } })
    expect(() => parseInspectorQueryResponseFrame(null)).toThrow('must be an object')
    expect(() => parseInspectorQueryResponseFrame(queryResponse({ v: 99 }))).toThrow('invalid query response envelope')
    expect(() => parseInspectorQueryResponseFrame(queryResponse({ t: 'query/request' }))).toThrow('invalid query response envelope')

    const failed = queryResponse({
      outcome: { ok: false, error: { code: 'stale-source', message: 'gone' } },
    })
    expect(parseInspectorQueryResponseFrame(failed)).toMatchObject({
      outcome: { ok: false, error: { code: 'stale-source', message: 'gone' } },
    })
    expect(() => parseInspectorQueryResponseFrame(queryResponse({ outcome: null }))).toThrow('invalid query outcome')
    expect(() => parseInspectorQueryResponseFrame(queryResponse({ outcome: { ok: 'yes' } }))).toThrow('invalid query outcome')
    expect(() => parseInspectorQueryResponseFrame(queryResponse({ outcome: { ok: true } }))).toThrow('must have an op')
    expect(() => parseInspectorQueryResponseFrame(queryResponse({ outcome: { ok: true, result: { op: 'cordis-tree/get', tree: registeredTree }, extra: true } }))).toThrow('unknown field')
    expect(() => parseInspectorQueryResponseFrame(queryResponse({ outcome: { ok: true, result: null } }))).toThrow('must have an op')
    expect(() => parseInspectorQueryResponseFrame(queryResponse({ outcome: { ok: true, result: { op: 1 } } }))).toThrow('must have an op')
    expect(() => parseInspectorQueryResponseFrame(queryResponse({ outcome: { ok: true, result: { op: 'other' } } }))).toThrow('unknown query result')
    expect(() => parseInspectorQueryResponseFrame(queryResponse({ outcome: { ok: false } }))).toThrow('must be an object')
    expect(() => parseInspectorQueryResponseFrame(queryResponse({ outcome: { ok: false, error: { code: 'internal-error', message: 'm' }, extra: true } }))).toThrow('unknown field')
    expect(() => parseInspectorQueryResponseFrame(queryResponse({
      outcome: { ok: false, error: { code: 'other', message: 'm' } },
    }))).toThrow('invalid query error')
    expect(() => parseInspectorQueryResponseFrame(queryResponse({
      outcome: { ok: false, error: { code: 'internal-error', message: 1 } },
    }))).toThrow('invalid query error')
  })

  it('covers query connection rejection, reentrancy, and malformed response paths', async () => {
    const connection = new InspectorQueryConnection({ timeoutMs: 100, maxFrameBytes: 16_384 })
    await expect(connection.request({ op: 'cordis-tree/get' })).rejects.toThrow('not connected')
    expect(connection.receive({ t: 'other' })).toBe(false)
    expect(connection.receive(null)).toBe(false)
    connection.close()
    connection.close()
    expect(() => {
      connection.connect(
        inspectorId<'InspectorSourceId'>(sourceId, 'sourceId'),
        inspectorId<'InspectorSourceGeneration'>(generation, 'generation'),
        { send: () => {} },
      )
    }).toThrow('closed')
    await expect(connection.request({ op: 'cordis-tree/get' })).rejects.toThrow('not connected')

    const tiny = new InspectorQueryConnection({ timeoutMs: 100, maxFrameBytes: 10 })
    tiny.connect(
      inspectorId<'InspectorSourceId'>(sourceId, 'sourceId'),
      inspectorId<'InspectorSourceGeneration'>(generation, 'generation'),
      { send: () => {} },
    )
    await expect(tiny.request({ op: 'cordis-tree/get' })).rejects.toThrow('exceeds 10 bytes')
    tiny.close()

    const reentrant = new InspectorQueryConnection({ timeoutMs: 100, maxFrameBytes: 16_384 })
    reentrant.connect(
      inspectorId<'InspectorSourceId'>(sourceId, 'sourceId'),
      inspectorId<'InspectorSourceGeneration'>(generation, 'generation'),
      {
        send: () => {
          reentrant.disconnect('synchronous disconnect')
          throw new Error('late failure')
        },
      },
    )
    await expect(reentrant.request({ op: 'cordis-tree/get' })).rejects.toThrow('synchronous disconnect')

    const stringSender = new InspectorQueryConnection({ timeoutMs: 100, maxFrameBytes: 16_384 })
    stringSender.connect(
      inspectorId<'InspectorSourceId'>(sourceId, 'sourceId'),
      inspectorId<'InspectorSourceGeneration'>(generation, 'generation'),
      { send: () => { throw 'transport failed' } },
    )
    await expect(stringSender.request({ op: 'cordis-tree/get' })).rejects.toThrow('transport failed')

    const errorSender = new InspectorQueryConnection({ timeoutMs: 100, maxFrameBytes: 16_384 })
    errorSender.connect(
      inspectorId<'InspectorSourceId'>(sourceId, 'sourceId'),
      inspectorId<'InspectorSourceGeneration'>(generation, 'generation'),
      { send: () => { throw new Error('send failed') } },
    )
    await expect(errorSender.request({ op: 'cordis-tree/get' })).rejects.toThrow('send failed')

    const sent: unknown[] = []
    const correlated = new InspectorQueryConnection({ timeoutMs: 100, maxFrameBytes: 16_384 })
    correlated.connect(
      inspectorId<'InspectorSourceId'>(sourceId, 'sourceId'),
      inspectorId<'InspectorSourceGeneration'>(generation, 'generation'),
      { send: (frame) => { sent.push(frame) } },
    )
    expect(correlated.receive(queryResponse({ requestId: 'unknown-request' }))).toBe(true)

    const remoteFailure = correlated.request({ op: 'cordis-tree/get' })
    const failureFrame = sent.at(-1) as { requestId: string }
    correlated.receive(queryResponse({
      requestId: failureFrame.requestId,
      outcome: { ok: false, error: { code: 'internal-error', message: 'slow' } },
    }))
    await expect(remoteFailure).rejects.toBeInstanceOf(InspectorQueryRemoteError)

    const resolved = correlated.request({ op: 'cordis-tree/get' })
    const resolvedFrame = sent.at(-1) as { requestId: string }
    expect(correlated.receive(queryResponse({ requestId: resolvedFrame.requestId }))).toBe(true)
    await expect(resolved).resolves.toMatchObject({ op: 'cordis-tree/get' })

    const wrongSource = correlated.request({ op: 'cordis-tree/get' })
    const wrongSourceFrame = sent.at(-1) as { requestId: string }
    correlated.receive(queryResponse({ requestId: wrongSourceFrame.requestId, sourceId: 'other-source' }))
    await expect(wrongSource).rejects.toThrow('source generation does not match')

    const wrongGeneration = correlated.request({ op: 'cordis-tree/get' })
    const wrongGenerationFrame = sent.at(-1) as { requestId: string }
    correlated.receive(queryResponse({ requestId: wrongGenerationFrame.requestId, generation: 'other-generation' }))
    await expect(wrongGeneration).rejects.toThrow('source generation does not match')

    const mismatched = correlated.request(JSON.parse('{"op":"other"}') as never)
    const mismatchFrame = sent.at(-1) as { requestId: string }
    correlated.receive(queryResponse({ requestId: mismatchFrame.requestId }))
    await expect(mismatched).rejects.toThrow('does not match')

    const timingOut = new InspectorQueryConnection({ timeoutMs: 5, maxFrameBytes: 16_384 })
    timingOut.connect(
      inspectorId<'InspectorSourceId'>(sourceId, 'sourceId'),
      inspectorId<'InspectorSourceGeneration'>(generation, 'generation'),
      { send: () => {} },
    )
    vi.useFakeTimers()
    const timed = timingOut.request({ op: 'cordis-tree/get' })
    const timeoutRejection = expect(timed).rejects.toThrow('timed out')
    await vi.advanceTimersByTimeAsync(6)
    await timeoutRejection
    vi.useRealTimers()
    timingOut.close()

    const oversized = new InspectorQueryConnection({ timeoutMs: 100, maxFrameBytes: 160 })
    oversized.connect(
      inspectorId<'InspectorSourceId'>(sourceId, 'sourceId'),
      inspectorId<'InspectorSourceGeneration'>(generation, 'generation'),
      { send: () => {} },
    )
    const oversizedPending = oversized.request({ op: 'cordis-tree/get' })
    const oversizedFrame = queryResponse({
      requestId: 'unknown-request',
      outcome: { ok: true, result: { op: 'cordis-tree/get', tree: { ...registeredTree, host: { ...registeredTree.host, source: { sourceId: 'host-1', kind: 'host', label: 'x'.repeat(100) } } } } },
    })
    expect(() => oversized.receive(oversizedFrame)).toThrow('exceeds 160 bytes')
    await expect(oversizedPending).rejects.toThrow('Invalid Inspector query response')
    oversized.close()
  })
})

describe('Runtime command and value codecs', () => {
  it('decodes Runtime commands and call arguments', () => {
    expect(parseClientRuntimeCommand({ op: 'evaluate', expression: '1 + 1' })).toEqual({ op: 'evaluate', expression: '1 + 1' })
    expect(parseClientRuntimeCommand({
      op: 'evaluate',
      expression: 'x',
      objectGroup: 'group',
      includeCommandLineAPI: true,
      silent: false,
      returnByValue: true,
      generatePreview: false,
      userGesture: true,
      awaitPromise: false,
      disableBreaks: true,
      replMode: false,
      allowUnsafeEvalBlockedByCSP: true,
      timeoutMs: 0,
    })).toMatchObject({ op: 'evaluate', timeoutMs: 0, objectGroup: 'group' })
    expect(parseClientRuntimeCommand({ op: 'get-properties', handle: 'object-1' })).toEqual({ op: 'get-properties', handle: 'object-1' })
    expect(parseClientRuntimeCommand({
      op: 'get-properties',
      handle: 'object-1',
      ownProperties: true,
      accessorPropertiesOnly: false,
      generatePreview: true,
      nonIndexedPropertiesOnly: false,
    })).toMatchObject({ op: 'get-properties', ownProperties: true })
    expect(parseClientRuntimeCommand({ op: 'call-function', functionDeclaration: 'function () {}' }))
      .toEqual({ op: 'call-function', functionDeclaration: 'function () {}' })
    expect(parseClientRuntimeCommand({
      op: 'call-function',
      functionDeclaration: 'function () {}',
      receiver: 'object-1',
      arguments: [
        { kind: 'value', value: { ok: true } },
        { kind: 'unserializable', value: 'NaN' },
        { kind: 'object', handle: 'object-2' },
        { kind: 'undefined' },
      ],
      objectGroup: 'g',
      silent: true,
      returnByValue: false,
      generatePreview: true,
      userGesture: false,
      awaitPromise: true,
    })).toMatchObject({ op: 'call-function', receiver: 'object-1', objectGroup: 'g', awaitPromise: true })
    expect(parseClientRuntimeCommand({ op: 'await-promise', promise: 'object-1' })).toEqual({ op: 'await-promise', promise: 'object-1' })
    expect(parseClientRuntimeCommand({ op: 'await-promise', promise: 'object-1', returnByValue: true, generatePreview: false }))
      .toMatchObject({ op: 'await-promise', returnByValue: true })
    expect(parseClientRuntimeCommand({ op: 'release-object', handle: 'object-1' })).toEqual({ op: 'release-object', handle: 'object-1' })
    expect(parseClientRuntimeCommand({ op: 'release-object-group', objectGroup: 'g' }))
      .toEqual({ op: 'release-object-group', objectGroup: 'g' })
    expect(parseClientRuntimeCommand({ op: 'global-lexical-scope-names' })).toEqual({ op: 'global-lexical-scope-names' })

    expect(() => parseClientRuntimeCommand(null)).toThrow('must have an op')
    expect(() => parseClientRuntimeCommand({ op: 1 })).toThrow('must have an op')
    expect(() => parseClientRuntimeCommand({ op: 'unknown' })).toThrow('unknown Client Runtime command')
    expect(() => parseClientRuntimeCommand({ op: 'evaluate' })).toThrow('expression must be a string')
    expect(() => parseClientRuntimeCommand({ op: 'evaluate', expression: 'x', objectGroup: 1 })).toThrow('objectGroup must be a string')
    expect(() => parseClientRuntimeCommand({ op: 'evaluate', expression: 'x', silent: 1 })).toThrow('silent must be a boolean')
    expect(() => parseClientRuntimeCommand({ op: 'evaluate', expression: 'x', timeoutMs: -1 })).toThrow('timeoutMs')
    expect(() => parseClientRuntimeCommand({ op: 'evaluate', expression: 'x', timeoutMs: Number.NaN })).toThrow('timeoutMs')
    expect(() => parseClientRuntimeCommand({ op: 'get-properties' })).toThrow('handle')
    expect(() => parseClientRuntimeCommand({ op: 'get-properties', handle: 'h', ownProperties: 1 })).toThrow('ownProperties')
    expect(() => parseClientRuntimeCommand({ op: 'call-function' })).toThrow('functionDeclaration')
    expect(() => parseClientRuntimeCommand({ op: 'call-function', functionDeclaration: 'f', arguments: 'x' })).toThrow('arguments must be an array')
    expect(() => parseClientRuntimeCommand({ op: 'await-promise' })).toThrow('promise')
    expect(() => parseClientRuntimeCommand({ op: 'await-promise', promise: 'p', returnByValue: 1 })).toThrow('returnByValue')
    expect(() => parseClientRuntimeCommand({ op: 'release-object' })).toThrow('handle')
    expect(() => parseClientRuntimeCommand({ op: 'release-object', handle: 'h', extra: true })).toThrow('unknown field')
    expect(() => parseClientRuntimeCommand({ op: 'release-object-group', objectGroup: 1 })).toThrow('objectGroup')
    expect(() => parseClientRuntimeCommand({ op: 'global-lexical-scope-names', extra: true })).toThrow('unknown field')

    const call = (args: unknown): unknown => ({ op: 'call-function', functionDeclaration: 'f', arguments: [args] })
    expect(() => parseClientRuntimeCommand(call(null))).toThrow('invalid Client Runtime call argument')
    expect(() => parseClientRuntimeCommand(call({ kind: 1 }))).toThrow('invalid Client Runtime call argument')
    expect(() => parseClientRuntimeCommand(call({ kind: 'value', value: { bad: undefined } }))).toThrow('value must be JSON')
    expect(() => parseClientRuntimeCommand(call({ kind: 'value', value: undefined }))).toThrow('value must be JSON')
    expect(() => parseClientRuntimeCommand(call({ kind: 'unserializable', value: 1 }))).toThrow('must be a string')
    expect(() => parseClientRuntimeCommand(call({ kind: 'object' }))).toThrow('handle')
    expect(() => parseClientRuntimeCommand(call({ kind: 'other' }))).toThrow('unknown call argument')
    expect(() => parseClientRuntimeCommand(call({ kind: 'undefined', extra: true }))).toThrow('unknown field')
  })

  it('decodes Runtime results and validates nested values', () => {
    expect(parseClientRuntimeResult({
      op: 'evaluate',
      completion: {
        result: remoteObject({ type: 'number', value: 1 }),
        exceptionDetails: { text: 'boom', lineNumber: 0, columnNumber: 0 },
      },
    })).toMatchObject({ op: 'evaluate', completion: { exceptionDetails: { text: 'boom' } } })
    for (const op of ['evaluate', 'call-function', 'await-promise']) {
      expect(parseClientRuntimeResult({ op, completion: { result: remoteObject({ type: 'undefined' }) } })).toMatchObject({ op })
    }
    expect(parseClientRuntimeResult({
      op: 'get-properties',
      properties: [{
        name: 'a',
        value: remoteObject({ type: 'string', value: 'x' }),
        writable: true,
        configurable: true,
        enumerable: true,
        wasThrown: false,
        isOwn: true,
        symbol: remoteObject({ type: 'symbol', description: 'Symbol(a)' }, { object: { handle: 'h' } }),
      }, {
        name: 'b',
        get: remoteObject({ type: 'function', description: 'get' }, { object: { handle: 'h' } }),
        set: remoteObject({ type: 'function', description: 'set' }, { object: { handle: 'h' } }),
        configurable: false,
        enumerable: false,
      }],
      internalProperties: [{ name: '[[Prototype]]', value: remoteObject({ type: 'object', subtype: 'null', value: null }) }, { name: 'empty' }],
      exceptionDetails: { text: 'ignored', lineNumber: 0, columnNumber: 0 },
    })).toMatchObject({ op: 'get-properties' })
    expect(parseClientRuntimeResult({
      op: 'get-properties',
      properties: [],
      internalProperties: [{ name: '[[Prototype]]', value: remoteObject({ type: 'object', subtype: 'null', value: null }) }, { name: 'empty' }],
    })).toMatchObject({ internalProperties: [{ name: '[[Prototype]]' }, { name: 'empty' }] })
    expect(parseClientRuntimeResult({ op: 'release-object' })).toEqual({ op: 'release-object' })
    expect(parseClientRuntimeResult({ op: 'release-object-group' })).toEqual({ op: 'release-object-group' })
    expect(parseClientRuntimeResult({ op: 'global-lexical-scope-names', names: ['a'] }))
      .toEqual({ op: 'global-lexical-scope-names', names: ['a'] })

    expect(() => parseClientRuntimeResult(null)).toThrow('must have an op')
    expect(() => parseClientRuntimeResult({ op: 1 })).toThrow('must have an op')
    expect(() => parseClientRuntimeResult({ op: 'unknown' })).toThrow('unknown Client Runtime result')
    expect(() => parseClientRuntimeResult({ op: 'evaluate' })).toThrow('completion must be an object')
    expect(() => parseClientRuntimeResult({ op: 'evaluate', completion: { result: { descriptor: { type: 'string', value: 'x' } } }, extra: true })).toThrow('unknown field')
    expect(() => parseClientRuntimeResult({ op: 'evaluate', completion: { result: null } })).toThrow('must be an object')
    expect(() => parseClientRuntimeResult({ op: 'get-properties', properties: 'x' })).toThrow('properties must be an array')
    expect(() => parseClientRuntimeResult({ op: 'get-properties', properties: [], internalProperties: 'x' }))
      .toThrow('internalProperties must be an array')
    expect(() => parseClientRuntimeResult({ op: 'get-properties', properties: [{ name: 'a' }] }))
      .toThrow('invalid property descriptor')
    expect(parseClientRuntimeResult({ op: 'get-properties', properties: [] }))
      .toEqual({ op: 'get-properties', properties: [] })
    expect(() => parseClientRuntimeResult({
      op: 'get-properties',
      properties: [{ name: 'a', configurable: true, enumerable: true, value: remoteObject({ type: 'string', value: 'x' }), get: remoteObject({ type: 'string', value: 'x' }) }],
    })).toThrow('mixes data and accessor fields')
    expect(() => parseClientRuntimeResult({
      op: 'get-properties',
      properties: [],
      internalProperties: [{ name: 1 }],
    })).toThrow('invalid internal property descriptor')
    expect(() => parseClientRuntimeResult({ op: 'get-properties', properties: [], exceptionDetails: { text: 'x' } }))
      .toThrow('invalid exception details')
    expect(() => parseClientRuntimeResult({ op: 'global-lexical-scope-names', names: 'x' })).toThrow('lexical scope names')
    expect(() => parseClientRuntimeResult({ op: 'global-lexical-scope-names', names: [1] })).toThrow('lexical scope names')
    expect(() => parseClientRuntimeResult({ op: 'release-object', extra: true })).toThrow('unknown field')
  })

  it('validates RemoteObject descriptor, preview, exception, and stack shapes', () => {
    const validObject = remoteObject({
      type: 'object',
      className: 'Object',
      description: 'Object',
      preview: {
        type: 'object',
        subtype: 'array',
        description: '[]',
        overflow: false,
        properties: [
          { name: 'length', type: 'number', value: '0', subtype: 'array', valuePreview: { type: 'object', overflow: true, properties: [] } },
          { name: 'getter', type: 'accessor' },
        ],
      },
    }, {
      object: { handle: 'object-1' },
      semanticReference: { registryId: 'registry-1', handle: 'object-handle-1' },
    })
    expect(parseClientRuntimeRemoteObject(validObject)).toMatchObject({ descriptor: { type: 'object', preview: { overflow: false } } })
    expect(parseClientRuntimeRemoteObject(remoteObject({ type: 'object', value: { ok: true }, preview: { type: 'object', overflow: false, properties: [] } }))).toMatchObject({ descriptor: { preview: { overflow: false } } })
    expect(parseClientRuntimeRemoteObject(remoteObject({ type: 'string', value: 'text', unserializableValue: undefined })))
      .toMatchObject({ descriptor: { type: 'string', value: 'text' } })
    expect(() => parseClientRuntimeRemoteObject(remoteObject({ type: 'string', value: 'text' }, { object: { handle: 'h' } }))).toThrow('invalid string RemoteObject')
    expect(parseClientRuntimeRemoteObject(remoteObject({ type: 'object', value: null, subtype: 'null' }))).toMatchObject({
      descriptor: { subtype: 'null', value: null },
    })
    expect(parseClientRuntimeRemoteObject(remoteObject({ type: 'symbol', description: 'Symbol()' }, { object: { handle: 'h' } }))).toBeDefined()
    expect(parseClientRuntimeRemoteObject(remoteObject({ type: 'function', description: 'fn' }, { object: { handle: 'h' } }))).toBeDefined()
    expect(parseClientRuntimeRemoteObject(remoteObject({ type: 'boolean', value: false }))).toBeDefined()
    expect(parseClientRuntimeRemoteObject(remoteObject({ type: 'number', unserializableValue: '-0' }))).toBeDefined()
    expect(parseClientRuntimeRemoteObject(remoteObject({ type: 'bigint', unserializableValue: '-12n' }))).toBeDefined()

    expect(() => parseClientRuntimeRemoteObject(null)).toThrow('must be an object')
    expect(() => parseClientRuntimeRemoteObject(remoteObject(null))).toThrow('must be an object')
    expect(() => parseClientRuntimeRemoteObject(remoteObject({ type: 'number', value: 1 }, { object: { handle: 1 } }))).toThrow('handle')
    expect(() => parseClientRuntimeRemoteObject(remoteObject({ type: 'object', value: {} }, { semanticReference: { registryId: 'r', handle: 'h' } })))
      .toThrow('semanticReference requires')
    expect(() => parseClientRuntimeRemoteObject(remoteObject({ type: 'string', value: 'x', subtype: 'array' }))).toThrow('only object RemoteObjects')
    expect(() => parseClientRuntimeRemoteObject(remoteObject({ type: 'string', value: 'x', preview: { type: 'object', overflow: false, properties: [] } })))
      .toThrow('only object RemoteObjects')
    expect(() => parseClientRuntimeRemoteObject(remoteObject({ type: 'other' }))).toThrow('invalid Client RemoteObject type')
    expect(() => parseClientRuntimeRemoteObject(remoteObject({ type: 'object', subtype: 'other' }))).toThrow('invalid Client RemoteObject subtype')
    expect(() => parseClientRuntimeRemoteObject(remoteObject({ type: 'object', value: { bad: undefined } }))).toThrow('value must be JSON')
    expect(() => parseClientRuntimeRemoteObject(remoteObject({ type: 'object', className: 1 }))).toThrow('className must be a string')
    expect(() => parseClientRuntimeRemoteObject(remoteObject({ type: 'object', unserializableValue: 1 }))).toThrow('unserializableValue')
    expect(() => parseClientRuntimeRemoteObject(remoteObject({ type: 'object', description: 1 }))).toThrow('description must be a string')
    expect(() => parseClientRuntimeRemoteObject(remoteObject({ type: 'object', preview: null }))).toThrow('must be an object')
    expect(() => parseClientRuntimeRemoteObject(remoteObject({ type: 'object', preview: { type: 'other', overflow: false, properties: [] } }))).toThrow('invalid object preview')
    expect(() => parseClientRuntimeRemoteObject(remoteObject({ type: 'object', preview: { type: 'object', subtype: 'other', overflow: false, properties: [] } }))).toThrow('invalid object preview')
    expect(() => parseClientRuntimeRemoteObject(remoteObject({ type: 'object', preview: { type: 'object', overflow: 'no', properties: [] } }))).toThrow('invalid object preview')
    expect(() => parseClientRuntimeRemoteObject(remoteObject({ type: 'object', preview: { type: 'object', overflow: false, properties: 'x' } }))).toThrow('invalid object preview')
    expect(() => parseClientRuntimeRemoteObject(remoteObject({
      type: 'object',
      preview: { type: 'object', overflow: false, properties: [{ name: 1, type: 'string' }] },
    }))).toThrow('invalid property preview')
    expect(() => parseClientRuntimeRemoteObject(remoteObject({
      type: 'object',
      preview: { type: 'object', overflow: false, properties: [{ name: 'a', type: 'other' }] },
    }))).toThrow('invalid property preview')
    expect(() => parseClientRuntimeRemoteObject(remoteObject({
      type: 'object',
      preview: { type: 'object', overflow: false, properties: [{ name: 'a', type: 'string', subtype: 'other' }] },
    }))).toThrow('invalid property preview')

    expect(() => parseClientRuntimeRemoteObject(remoteObject({ type: 'undefined', value: 1 }))).toThrow('invalid undefined RemoteObject')
    expect(() => parseClientRuntimeRemoteObject(remoteObject({ type: 'string', value: 1 }))).toThrow('invalid string RemoteObject')
    expect(() => parseClientRuntimeRemoteObject(remoteObject({ type: 'string', value: 'x', unserializableValue: 'NaN' }))).toThrow('invalid string RemoteObject')
    expect(() => parseClientRuntimeRemoteObject(remoteObject({ type: 'boolean', value: 'x' }))).toThrow('invalid boolean RemoteObject')
    expect(() => parseClientRuntimeRemoteObject(remoteObject({ type: 'number', value: 1, unserializableValue: 'NaN' }))).toThrow('invalid number RemoteObject')
    expect(() => parseClientRuntimeRemoteObject(remoteObject({ type: 'number', unserializableValue: 'nope' }))).toThrow('invalid number RemoteObject')
    expect(() => parseClientRuntimeRemoteObject(remoteObject({ type: 'number', value: 1 }, { object: { handle: 'h' } }))).toThrow('invalid number RemoteObject')
    expect(() => parseClientRuntimeRemoteObject(remoteObject({ type: 'number', value: 'x' }))).toThrow('invalid number RemoteObject')
    expect(() => parseClientRuntimeRemoteObject(remoteObject({ type: 'number', value: null }))).toThrow('invalid number RemoteObject')
    expect(parseClientRuntimeRemoteObject(remoteObject({ type: 'number', unserializableValue: 'NaN' }))).toBeDefined()
    expect(parseClientRuntimeRemoteObject(remoteObject({ type: 'number', unserializableValue: 'Infinity' }))).toBeDefined()
    expect(parseClientRuntimeRemoteObject(remoteObject({ type: 'number', unserializableValue: '-Infinity' }))).toBeDefined()
    expect(() => parseClientRuntimeRemoteObject(remoteObject({ type: 'bigint', value: '1n' }))).toThrow('invalid bigint RemoteObject')
    expect(() => parseClientRuntimeRemoteObject(remoteObject({ type: 'bigint', unserializableValue: '01n' }))).toThrow('invalid bigint RemoteObject')
    expect(() => parseClientRuntimeRemoteObject(remoteObject({ type: 'bigint' }))).toThrow('invalid bigint RemoteObject')
    expect(() => parseClientRuntimeRemoteObject(remoteObject({ type: 'symbol' }))).toThrow('invalid symbol RemoteObject')
    expect(() => parseClientRuntimeRemoteObject(remoteObject({ type: 'function', value: 'x' }))).toThrow('invalid function RemoteObject')
    expect(() => parseClientRuntimeRemoteObject(remoteObject({ type: 'object', subtype: 'null', value: 'x' }))).toThrow('invalid null RemoteObject')
    expect(() => parseClientRuntimeRemoteObject(remoteObject({ type: 'object', subtype: 'null', value: null }, { object: { handle: 'h' } }))).toThrow('invalid null RemoteObject')
    expect(() => parseClientRuntimeRemoteObject(remoteObject({ type: 'object', subtype: 'null', value: null, unserializableValue: 'NaN' }))).toThrow('invalid null RemoteObject')
    expect(() => parseClientRuntimeRemoteObject(remoteObject({ type: 'object', value: {}, unserializableValue: 'NaN' }))).toThrow('needs exactly one value or backend object')
    expect(() => parseClientRuntimeRemoteObject(remoteObject({ type: 'object', description: 'empty' }))).toThrow('needs exactly one value or backend object')
    expect(() => parseClientRuntimeRemoteObject(remoteObject({ type: 'object', value: {} }, { object: { handle: 'h' } }))).toThrow('needs exactly one value or backend object')
    expect(() => parseClientRuntimeRemoteObject(remoteObject({ type: 'object', value: {}, subtype: 'array' }, { object: { handle: 'h' } }))).toThrow('needs exactly one value or backend object')

    expect(parseClientRuntimeExceptionDetails({ text: 'boom', lineNumber: 1, columnNumber: 2, url: 'x', stackTrace: { callFrames: [] }, exception: remoteObject({ type: 'string', value: 'x' }) })).toMatchObject({ url: 'x' })
    expect(() => parseClientRuntimeExceptionDetails({ text: 'boom', lineNumber: -1, columnNumber: 0 })).toThrow('invalid exception details')
    expect(() => parseClientRuntimeExceptionDetails({ text: 'boom', lineNumber: 0, columnNumber: -1 })).toThrow('invalid exception details')
    expect(() => parseClientRuntimeExceptionDetails({ text: 1, lineNumber: 0, columnNumber: 0 })).toThrow('invalid exception details')
    expect(parseClientRuntimeStackTrace({ callFrames: [], description: 'trace', parent: { callFrames: [] } })).toMatchObject({ description: 'trace' })
    expect(parseClientRuntimeStackTrace({ callFrames: [{ functionName: 'f', url: 'x', lineNumber: 0, columnNumber: 0, scriptKey: 'script-1' }] })).toMatchObject({ callFrames: [{ scriptKey: 'script-1' }] })
    expect(parseClientRuntimeStackTrace({ callFrames: [{ functionName: 'f', url: 'x', lineNumber: 0, columnNumber: 0 }] })).toMatchObject({ callFrames: [{ functionName: 'f' }] })
    expect(() => parseClientRuntimeStackTrace({ callFrames: 'x' })).toThrow('callFrames must be an array')
    expect(() => parseClientRuntimeStackTrace({ callFrames: [{ functionName: 1, url: 'x', lineNumber: 0, columnNumber: 0 }] })).toThrow('invalid stack call frame')
    expect(() => parseClientRuntimeStackTrace({ callFrames: [{ functionName: 'f', url: 'x', lineNumber: 0, columnNumber: 0, scriptKey: 1 }] })).toThrow('scriptKey')
  })
})

describe('Runtime frame codecs', () => {
  const runtimeBase = { sourceId, generation, sessionId }

  it('decodes capability and request/cancel/ack/session frames', () => {
    expect(parseClientRuntimeCapability({ type: 'client-runtime', origin: 'http://localhost' }))
      .toEqual({ type: 'client-runtime', origin: 'http://localhost' })
    expect(parseClientRuntimeCapability({ type: 'client-runtime', origin: 'x'.repeat(2_048) })).toBeDefined()
    expect(() => parseClientRuntimeCapability(null)).toThrow('must be an object')
    expect(() => parseClientRuntimeCapability({ type: 'other', origin: 'x' })).toThrow('invalid Client Runtime capability')
    expect(() => parseClientRuntimeCapability({ type: 'client-runtime', origin: 1 })).toThrow('invalid Client Runtime capability')
    expect(() => parseClientRuntimeCapability({ type: 'client-runtime', origin: 'x'.repeat(2_049) })).toThrow('invalid Client Runtime capability')
    expect(() => parseClientRuntimeCapability({ type: 'client-runtime', origin: 'x', extra: true })).toThrow('unknown field')

    expect(parseClientRuntimeRequestFrame({
      ...runtimeBase,
      v: V,
      t: 'client-runtime/request',
      requestId,
      command: { op: 'global-lexical-scope-names' },
    })).toMatchObject({ t: 'client-runtime/request', command: { op: 'global-lexical-scope-names' } })
    expect(() => parseClientRuntimeRequestFrame({})).toThrow('invalid Client Runtime request envelope')
    expect(() => parseClientRuntimeRequestFrame({ ...runtimeBase, v: 99, t: 'client-runtime/request', requestId, command: { op: 'global-lexical-scope-names' } }))
      .toThrow('invalid Client Runtime request envelope')
    expect(() => parseClientRuntimeRequestFrame({ ...runtimeBase, v: V, t: 'client-runtime/cancel', requestId, command: { op: 'global-lexical-scope-names' } }))
      .toThrow('invalid Client Runtime request envelope')
    expect(() => parseClientRuntimeRequestFrame({ ...runtimeBase, v: V, t: 'client-runtime/request', requestId, command: { op: 'bad' } }))
      .toThrow('unknown Client Runtime command')

    expect(parseClientRuntimeCancelFrame({ ...runtimeBase, v: V, t: 'client-runtime/cancel', requestId }))
      .toMatchObject({ t: 'client-runtime/cancel', requestId })
    expect(() => parseClientRuntimeCancelFrame({ ...runtimeBase, v: 99, t: 'client-runtime/cancel', requestId }))
      .toThrow('invalid Client Runtime cancellation envelope')
    expect(() => parseClientRuntimeCancelFrame({ ...runtimeBase, v: V, t: 'client-runtime/request', requestId }))
      .toThrow('invalid Client Runtime cancellation envelope')

    expect(parseClientRuntimeResponseAcknowledgedFrame({
      ...runtimeBase,
      v: V,
      t: 'client-runtime/response-acknowledged',
      requestId,
    })).toMatchObject({ t: 'client-runtime/response-acknowledged', requestId })
    expect(() => parseClientRuntimeResponseAcknowledgedFrame({ ...runtimeBase, v: 99, t: 'client-runtime/response-acknowledged', requestId }))
      .toThrow('invalid Client Runtime response acknowledgement envelope')
    expect(() => parseClientRuntimeResponseAcknowledgedFrame({ ...runtimeBase, v: V, t: 'client-runtime/cancel', requestId }))
      .toThrow('invalid Client Runtime response acknowledgement envelope')

    expect(parseClientRuntimeSessionClosedFrame({ ...runtimeBase, v: V, t: 'client-runtime/session-closed' }))
      .toMatchObject({ t: 'client-runtime/session-closed' })
    expect(() => parseClientRuntimeSessionClosedFrame({ ...runtimeBase, v: 99, t: 'client-runtime/session-closed' }))
      .toThrow('invalid Client Runtime session close envelope')
    expect(() => parseClientRuntimeSessionClosedFrame({ ...runtimeBase, v: V, t: 'client-runtime/request' }))
      .toThrow('invalid Client Runtime session close envelope')
  })

  it('decodes Runtime responses and validates error outcomes', () => {
    const success = {
      ...runtimeBase,
      v: V,
      t: 'client-runtime/response',
      requestId,
      outcome: {
        ok: true,
        result: { op: 'evaluate', completion: { result: remoteObject({ type: 'undefined' }) } },
      },
    }
    expect(parseClientRuntimeResponseFrame(success)).toMatchObject({ outcome: { ok: true } })
    const failure = {
      ...runtimeBase,
      v: V,
      t: 'client-runtime/response',
      requestId,
      outcome: { ok: false, error: { code: 'timeout', message: 'slow' } },
    }
    expect(parseClientRuntimeResponseFrame(failure)).toMatchObject({ outcome: { ok: false, error: { code: 'timeout' } } })
    expect(() => parseClientRuntimeResponseFrame({})).toThrow('invalid Client Runtime response envelope')
    expect(() => parseClientRuntimeResponseFrame({ ...success, v: 99 })).toThrow('invalid Client Runtime response envelope')
    expect(() => parseClientRuntimeResponseFrame({ ...success, t: 'client-runtime/request' })).toThrow('invalid Client Runtime response envelope')
    expect(() => parseClientRuntimeResponseFrame({ ...success, outcome: null })).toThrow('invalid Client Runtime outcome')
    expect(() => parseClientRuntimeResponseFrame({ ...success, outcome: { ok: 'yes' } })).toThrow('invalid Client Runtime outcome')
    expect(() => parseClientRuntimeResponseFrame({ ...success, outcome: { ok: true } })).toThrow('must have an op')
    expect(() => parseClientRuntimeResponseFrame({ ...success, outcome: { ok: true, result: { op: 'evaluate', completion: { result: { descriptor: { type: 'undefined' } } } }, extra: true } })).toThrow('unknown field')
    expect(() => parseClientRuntimeResponseFrame({ ...success, outcome: { ok: true, result: null } })).toThrow('must have an op')
    expect(() => parseClientRuntimeResponseFrame({ ...success, outcome: { ok: false } })).toThrow('error must be an object')
    expect(() => parseClientRuntimeResponseFrame({ ...failure, outcome: { ok: false, error: { code: 'timeout', message: 'm' }, extra: true } })).toThrow('unknown field')
    expect(() => parseClientRuntimeResponseFrame({ ...failure, outcome: { ok: false, error: null } })).toThrow('must be an object')
    expect(() => parseClientRuntimeResponseFrame({ ...failure, outcome: { ok: false, error: { code: 'other', message: 'm' } } }))
      .toThrow('invalid Client Runtime error')
    expect(() => parseClientRuntimeResponseFrame({ ...failure, outcome: { ok: false, error: { code: 'timeout', message: 1 } } }))
      .toThrow('invalid Client Runtime error')
  })
})

describe('Console frame codecs', () => {
  const consoleBase = { v: V, sourceId, generation, sessionId }

  it('decodes capabilities and control frames', () => {
    expect(parseClientConsoleCapability({ type: 'client-console' })).toEqual({ type: 'client-console' })
    expect(() => parseClientConsoleCapability(null)).toThrow('must be an object')
    expect(() => parseClientConsoleCapability({ type: 'other' })).toThrow('invalid Client Console capability')
    expect(parseClientConsoleControlFrame({ ...consoleBase, t: 'client-console/enable' })).toMatchObject({ t: 'client-console/enable' })
    expect(parseClientConsoleControlFrame({ ...consoleBase, t: 'client-console/disable' })).toMatchObject({ t: 'client-console/disable' })
    expect(() => parseClientConsoleControlFrame({ ...consoleBase, v: 99, t: 'client-console/enable' })).toThrow('invalid Client Console control frame')
    expect(() => parseClientConsoleControlFrame({ ...consoleBase, t: 'client-console/other' })).toThrow('invalid Client Console control frame')
    expect(() => parseClientConsoleControlFrame({ ...consoleBase, t: 'client-console/enable', extra: true })).toThrow('unknown field')
  })

  it('decodes Console API and exception events with optional fields', () => {
    const argument = remoteObject({ type: 'string', value: 'hello' })
    const apiFrame = {
      ...consoleBase,
      t: 'client-console/event',
      event: {
        type: 'console-api',
        event: {
          type: 'log',
          arguments: [argument],
          timestamp: 12,
          contextId: 7,
          stackTrace: { callFrames: [] },
        },
      },
    }
    expect(parseClientConsoleEventFrame(apiFrame)).toMatchObject({
      event: { type: 'console-api', event: { contextId: 7, arguments: [{ descriptor: { value: 'hello' } }] } },
    })
    expect(parseClientConsoleEventFrame({
      ...consoleBase,
      t: 'client-console/event',
      event: { type: 'console-api', event: { type: 'log', arguments: [], timestamp: 1 } },
    })).toMatchObject({ event: { type: 'console-api', event: { type: 'log' } } })

    const exceptionFrame = {
      ...consoleBase,
      t: 'client-console/event',
      event: {
        type: 'exception',
        event: {
          timestamp: 5,
          contextId: 2,
          details: { text: 'boom', lineNumber: 0, columnNumber: 0 },
        },
      },
    }
    expect(parseClientConsoleEventFrame(exceptionFrame)).toMatchObject({
      event: { type: 'exception', event: { contextId: 2, details: { text: 'boom' } } },
    })
    expect(parseClientConsoleEventFrame({
      ...consoleBase,
      t: 'client-console/event',
      event: { type: 'exception', event: { timestamp: 5, details: { text: 'boom', lineNumber: 0, columnNumber: 0 } } },
    })).toMatchObject({ event: { type: 'exception', event: { timestamp: 5 } } })

    expect(() => parseClientConsoleEventFrame({ ...consoleBase, v: 99, t: 'client-console/event', event: {} }))
      .toThrow('invalid Client Console event envelope')
    expect(() => parseClientConsoleEventFrame({ ...consoleBase, t: 'client-console/other', event: {} }))
      .toThrow('invalid Client Console event envelope')
    expect(() => parseClientConsoleEventFrame({ ...consoleBase, t: 'client-console/event', event: null }))
      .toThrow('invalid Client Console event')
    expect(() => parseClientConsoleEventFrame({ ...consoleBase, t: 'client-console/event', event: { type: 'other' } }))
      .toThrow('invalid Client Console event')
    expect(() => parseClientConsoleEventFrame({ ...consoleBase, t: 'client-console/event', event: { type: 'console-api', event: {}, extra: true } }))
      .toThrow('unknown field')
    expect(() => parseClientConsoleEventFrame({ ...consoleBase, t: 'client-console/event', event: { type: 'console-api', event: null } }))
      .toThrow('must be an object')
    expect(() => parseClientConsoleEventFrame({
      ...consoleBase,
      t: 'client-console/event',
      event: { type: 'console-api', event: { type: 'other', arguments: [], timestamp: 1 } },
    })).toThrow('invalid Console API event')
    expect(() => parseClientConsoleEventFrame({
      ...consoleBase,
      t: 'client-console/event',
      event: { type: 'console-api', event: { type: 'log', arguments: 'x', timestamp: 1 } },
    })).toThrow('invalid Console API event')
    expect(() => parseClientConsoleEventFrame({
      ...consoleBase,
      t: 'client-console/event',
      event: { type: 'console-api', event: { type: 'log', arguments: [], timestamp: 'x' } },
    })).toThrow('invalid Console API event')
    expect(() => parseClientConsoleEventFrame({
      ...consoleBase,
      t: 'client-console/event',
      event: { type: 'console-api', event: { type: 'log', arguments: [], timestamp: Number.NaN } },
    })).toThrow('invalid Console API event')
    expect(() => parseClientConsoleEventFrame({
      ...consoleBase,
      t: 'client-console/event',
      event: { type: 'console-api', event: { type: 'log', arguments: [], timestamp: 1, contextId: 1.5 } },
    })).toThrow('contextId must be an integer')

    expect(() => parseClientConsoleEventFrame({
      ...consoleBase,
      t: 'client-console/event',
      event: { type: 'exception', event: { timestamp: 'x', details: {} }, extra: true },
    })).toThrow('unknown field')
    expect(() => parseClientConsoleEventFrame({
      ...consoleBase,
      t: 'client-console/event',
      event: { type: 'exception', event: null },
    })).toThrow('must be an object')
    expect(() => parseClientConsoleEventFrame({
      ...consoleBase,
      t: 'client-console/event',
      event: { type: 'exception', event: { timestamp: 'x', details: { text: 'x', lineNumber: 0, columnNumber: 0 } } },
    })).toThrow('invalid Client exception timestamp')
    expect(() => parseClientConsoleEventFrame({
      ...consoleBase,
      t: 'client-console/event',
      event: { type: 'exception', event: { timestamp: Number.NaN, details: { text: 'x', lineNumber: 0, columnNumber: 0 } } },
    })).toThrow('invalid Client exception timestamp')
    expect(() => parseClientConsoleEventFrame({
      ...consoleBase,
      t: 'client-console/event',
      event: { type: 'exception', event: { timestamp: 1, contextId: 1.5, details: { text: 'x', lineNumber: 0, columnNumber: 0 } } },
    })).toThrow('contextId must be an integer')
  })
})

describe('source catalog codecs', () => {
  const script = {
    scriptKey: 'script-1',
    url: 'https://example.test/app.js',
    hash: 'hash-1',
    buildId: 'build-1',
    sourceMapUrl: 'https://example.test/app.js.map',
    startLine: 0,
    startColumn: 0,
    endLine: 1,
    endColumn: 2,
    isModule: true,
    length: 3,
  }
  const chunkResult = {
    op: 'get-content-chunk',
    scriptKey: 'script-1',
    content: 'source',
    available: true,
    offset: 0,
    nextOffset: 3,
    data: 'YWJj',
    eof: true,
  }

  it('decodes source commands and results', () => {
    expect(parseClientSourceCommand({ op: 'list-scripts' })).toEqual({ op: 'list-scripts' })
    expect(parseClientSourceCommand({ op: 'get-content-chunk', scriptKey: 'script-1', content: 'source', offset: 0, maxBytes: 1 }))
      .toMatchObject({ op: 'get-content-chunk', offset: 0, maxBytes: 1 })
    expect(() => parseClientSourceCommand(null)).toThrow('must have an op')
    expect(() => parseClientSourceCommand({ op: 1 })).toThrow('must have an op')
    expect(() => parseClientSourceCommand({ op: 'list-scripts', extra: true })).toThrow('unknown field')
    expect(() => parseClientSourceCommand({ op: 'unknown' })).toThrow('unknown Client source command')
    expect(() => parseClientSourceCommand({ op: 'get-content-chunk', scriptKey: 1, content: 'source', offset: 0, maxBytes: 1 })).toThrow('scriptKey')
    expect(() => parseClientSourceCommand({ op: 'get-content-chunk', scriptKey: 's', content: 'other', offset: 0, maxBytes: 1 })).toThrow('content kind')
    expect(() => parseClientSourceCommand({ op: 'get-content-chunk', scriptKey: 's', content: 'source', offset: -1, maxBytes: 1 })).toThrow('offset')
    expect(() => parseClientSourceCommand({ op: 'get-content-chunk', scriptKey: 's', content: 'source', offset: 0, maxBytes: 0 })).toThrow('maxBytes')

    expect(parseClientSourceResult({ op: 'list-scripts', scripts: [script] })).toMatchObject({ scripts: [{ scriptKey: 'script-1' }] })
    expect(parseClientSourceResult({ op: 'list-scripts', scripts: [{ ...script, buildId: undefined, sourceMapUrl: undefined, isModule: undefined, length: undefined }] }))
      .toMatchObject({ op: 'list-scripts' })
    expect(parseClientSourceResult(chunkResult)).toMatchObject({ op: 'get-content-chunk', data: 'YWJj' })
    expect(parseClientSourceResult({
      op: 'get-content-chunk',
      scriptKey: 'script-1',
      content: 'source-map',
      available: false,
    })).toEqual({ op: 'get-content-chunk', scriptKey: 'script-1', content: 'source-map', available: false })

    expect(() => parseClientSourceResult(null)).toThrow('must have an op')
    expect(() => parseClientSourceResult({ op: 1 })).toThrow('must have an op')
    expect(() => parseClientSourceResult({ op: 'list-scripts', scripts: 'x' })).toThrow('scripts must be an array')
    expect(() => parseClientSourceResult({ op: 'unknown' })).toThrow('unknown Client source result')
    expect(() => parseClientSourceResult({ op: 'list-scripts', scripts: [null] })).toThrow('must be an object')
    expect(() => parseClientSourceResult({ op: 'list-scripts', scripts: [{ ...script, url: 1 }] })).toThrow('invalid Client script identity')
    expect(() => parseClientSourceResult({ op: 'list-scripts', scripts: [{ ...script, url: 'x'.repeat(8_193) }] })).toThrow('invalid Client script identity')
    expect(() => parseClientSourceResult({ op: 'list-scripts', scripts: [{ ...script, hash: 1 }] })).toThrow('invalid Client script identity')
    expect(() => parseClientSourceResult({ op: 'list-scripts', scripts: [{ ...script, startLine: -1 }] })).toThrow('startLine')
    expect(() => parseClientSourceResult({ op: 'list-scripts', scripts: [{ ...script, startColumn: -1 }] })).toThrow('startColumn')
    expect(() => parseClientSourceResult({ op: 'list-scripts', scripts: [{ ...script, endLine: -1 }] })).toThrow('endLine')
    expect(() => parseClientSourceResult({ op: 'list-scripts', scripts: [{ ...script, endColumn: -1 }] })).toThrow('endColumn')
    expect(() => parseClientSourceResult({ op: 'list-scripts', scripts: [{ ...script, length: -1 }] })).toThrow('length')
    expect(() => parseClientSourceResult({ op: 'list-scripts', scripts: [{ ...script, buildId: 1 }] })).toThrow('buildId')
    expect(() => parseClientSourceResult({ op: 'list-scripts', scripts: [{ ...script, sourceMapUrl: 1 }] })).toThrow('sourceMapUrl')
    expect(() => parseClientSourceResult({ op: 'list-scripts', scripts: [{ ...script, isModule: 1 }] })).toThrow('isModule')
    expect(() => parseClientSourceResult({ op: 'get-content-chunk', scriptKey: 's', content: 'source', available: false, extra: true })).toThrow('unknown field')
    expect(() => parseClientSourceResult({ ...chunkResult, extra: true })).toThrow('unknown field')
    expect(() => parseClientSourceResult({ ...chunkResult, available: false })).toThrow('unknown field')
    expect(() => parseClientSourceResult({ ...chunkResult, available: undefined })).toThrow('invalid Client source chunk result')
    expect(() => parseClientSourceResult({ ...chunkResult, available: 'yes' })).toThrow('invalid Client source chunk result')
    expect(() => parseClientSourceResult({ ...chunkResult, data: 1 })).toThrow('invalid Client source chunk result')
    expect(() => parseClientSourceResult({ ...chunkResult, eof: 'yes' })).toThrow('invalid Client source chunk result')
    expect(() => parseClientSourceResult({ ...chunkResult, offset: -1 })).toThrow('offset')
    expect(() => parseClientSourceResult({ ...chunkResult, nextOffset: -1 })).toThrow('nextOffset')
    expect(() => parseClientSourceResult({ ...chunkResult, offset: 3, nextOffset: 2 })).toThrow('invalid Client source chunk data')
    expect(() => parseClientSourceResult({ ...chunkResult, data: 'not base64!' })).toThrow('invalid Client source chunk data')
    expect(() => parseClientSourceResult({ ...chunkResult, content: 'other' })).toThrow('content kind')
    expect(() => parseClientSourceResult({ ...chunkResult, scriptKey: 1 })).toThrow('scriptKey')
  })

  it('decodes source catalog frames and error outcomes', () => {
    expect(parseClientSourcesCapability({ type: 'client-sources' })).toEqual({ type: 'client-sources' })
    expect(() => parseClientSourcesCapability(null)).toThrow('must be an object')
    expect(() => parseClientSourcesCapability({ type: 'other' })).toThrow('invalid Client Sources capability')

    const request = {
      v: V,
      t: 'client-sources/request',
      sourceId,
      generation,
      sessionId,
      requestId,
      command: { op: 'list-scripts' },
    }
    expect(parseClientSourceRequestFrame(request)).toMatchObject({ t: 'client-sources/request' })
    expect(() => parseClientSourceRequestFrame({ ...request, v: 99 })).toThrow('invalid Client source request envelope')
    expect(() => parseClientSourceRequestFrame({ ...request, t: 'client-sources/response' })).toThrow('invalid Client source request envelope')
    expect(() => parseClientSourceRequestFrame({ ...request, command: { op: 'bad' } })).toThrow('unknown Client source command')

    const response = {
      v: V,
      t: 'client-sources/response',
      sourceId,
      generation,
      sessionId,
      requestId,
      outcome: { ok: true, result: { op: 'list-scripts', scripts: [] } },
    }
    expect(parseClientSourceResponseFrame(response)).toMatchObject({ outcome: { ok: true } })
    expect(parseClientSourceResponseFrame({
      ...response,
      outcome: { ok: false, error: { code: 'script-not-found', message: 'missing' } },
    })).toMatchObject({ outcome: { ok: false, error: { code: 'script-not-found' } } })
    expect(() => parseClientSourceResponseFrame({ ...response, v: 99 })).toThrow('invalid Client source response envelope')
    expect(() => parseClientSourceResponseFrame({ ...response, t: 'client-sources/request' })).toThrow('invalid Client source response envelope')
    expect(() => parseClientSourceResponseFrame({ ...response, outcome: null })).toThrow('invalid Client source outcome')
    expect(() => parseClientSourceResponseFrame({ ...response, outcome: { ok: 'yes' } })).toThrow('invalid Client source outcome')
    expect(() => parseClientSourceResponseFrame({ ...response, outcome: { ok: true } })).toThrow('must have an op')
    expect(() => parseClientSourceResponseFrame({ ...response, outcome: { ok: true, result: { op: 'list-scripts', scripts: [] }, extra: true } })).toThrow('unknown field')
    expect(() => parseClientSourceResponseFrame({ ...response, outcome: { ok: true, result: null } })).toThrow('must have an op')
    expect(() => parseClientSourceResponseFrame({ ...response, outcome: { ok: false } })).toThrow('must be an object')
    expect(() => parseClientSourceResponseFrame({ ...response, outcome: { ok: false, error: { code: 'internal-error', message: 'm' }, extra: true } })).toThrow('unknown field')
    expect(() => parseClientSourceResponseFrame({ ...response, outcome: { ok: false, error: null } })).toThrow('must be an object')
    expect(() => parseClientSourceResponseFrame({
      ...response,
      outcome: { ok: false, error: { code: 'other', message: 'm' } },
    })).toThrow('invalid Client source error')
    expect(() => parseClientSourceResponseFrame({
      ...response,
      outcome: { ok: false, error: { code: 'internal-error', message: 1 } },
    })).toThrow('invalid Client source error')

    const closed = {
      v: V,
      t: 'client-sources/session-closed',
      sourceId,
      generation,
      sessionId,
    }
    expect(parseClientSourceSessionClosedFrame(closed)).toMatchObject({ t: 'client-sources/session-closed' })
    expect(() => parseClientSourceSessionClosedFrame({ ...closed, v: 99 })).toThrow('invalid Client source session close envelope')
    expect(() => parseClientSourceSessionClosedFrame({ ...closed, t: 'client-sources/request' })).toThrow('invalid Client source session close envelope')
  })
})

describe('observation frame codecs', () => {
  function sourceDescriptor(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      sourceId,
      generation,
      kind: 'host',
      label: 'Host',
      timeOriginMs: 12,
      capabilities: [],
      ...overrides,
    }
  }

  function openFrame(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      v: V,
      t: 'source/open',
      source: sourceDescriptor(),
      topics: ['topic-1'],
      ...overrides,
    }
  }

  function record(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return { monotonicMs: 1, topic: 'probe', payload: { ok: true }, ...overrides }
  }

  function appendFrame(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      v: V,
      t: 'source/append',
      sourceId,
      generation,
      firstSequence: 0,
      droppedBefore: 0,
      records: [record()],
      ...overrides,
    }
  }

  function replaceFrame(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      v: V,
      t: 'source/replace',
      sourceId,
      generation,
      nextSequence: 0,
      records: [record()],
      ...overrides,
    }
  }

  function workerFrame(t: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
    return { v: V, t, sourceId, generation, ...extra }
  }

  it('decodes every Worker-to-source frame kind', () => {
    expect(parseWorkerSourceFrame({ v: V, t: 'source/rejected', code: 'invalid-frame', message: 'bad' }))
      .toEqual({ v: V, t: 'source/rejected', code: 'invalid-frame', message: 'bad' })
    expect(parseWorkerSourceFrame({ v: V, t: 'source/rejected', code: 'version-mismatch', message: 'old' })).toMatchObject({ code: 'version-mismatch' })
    expect(parseWorkerSourceFrame({ v: V, t: 'source/rejected', code: 'unauthorized', message: 'no' })).toMatchObject({ code: 'unauthorized' })
    expect(parseWorkerSourceFrame({
      ...runtimeEnvelope('client-runtime/request'),
      requestId,
      command: { op: 'global-lexical-scope-names' },
    })).toMatchObject({ t: 'client-runtime/request' })
    expect(parseWorkerSourceFrame(runtimeEnvelope('client-runtime/cancel', { requestId }))).toMatchObject({ t: 'client-runtime/cancel' })
    expect(parseWorkerSourceFrame(runtimeEnvelope('client-runtime/response-acknowledged', { requestId })))
      .toMatchObject({ t: 'client-runtime/response-acknowledged' })
    expect(parseWorkerSourceFrame(runtimeEnvelope('client-runtime/session-closed'))).toMatchObject({ t: 'client-runtime/session-closed' })
    expect(parseWorkerSourceFrame(runtimeEnvelope('client-sources/request', { requestId, command: { op: 'list-scripts' } })))
      .toMatchObject({ t: 'client-sources/request' })
    expect(parseWorkerSourceFrame(runtimeEnvelope('client-sources/session-closed'))).toMatchObject({ t: 'client-sources/session-closed' })
    expect(parseWorkerSourceFrame(runtimeEnvelope('client-console/enable'))).toMatchObject({ t: 'client-console/enable' })
    expect(parseWorkerSourceFrame(runtimeEnvelope('client-console/disable'))).toMatchObject({ t: 'client-console/disable' })
    expect(parseWorkerSourceFrame(workerFrame('source/accepted'))).toEqual({ v: V, t: 'source/accepted', sourceId, generation })
    expect(parseWorkerSourceFrame(workerFrame('source/append-acknowledged', { nextSequence: 0 })))
      .toEqual({ v: V, t: 'source/append-acknowledged', sourceId, generation, nextSequence: 0 })
    expect(parseWorkerSourceFrame(workerFrame('source/resnapshot', { expectedSequence: 0, reason: 'gap' })))
      .toEqual({ v: V, t: 'source/resnapshot', sourceId, generation, expectedSequence: 0, reason: 'gap' })

    expect(() => parseWorkerSourceFrame(null)).toThrow('invalid Worker source frame')
    expect(() => parseWorkerSourceFrame({ ...workerFrame('source/accepted'), extra: undefined })).toThrow('invalid Worker source frame')
    expect(() => parseWorkerSourceFrame({ ...workerFrame('source/accepted'), v: 99 })).toThrow('invalid Worker source frame')
    expect(() => parseWorkerSourceFrame({ ...workerFrame('source/accepted'), t: 1 })).toThrow('invalid Worker source frame')
    expect(() => parseWorkerSourceFrame({ v: V, t: 'source/rejected', code: 'other', message: 'm' })).toThrow('invalid source/rejected')
    expect(() => parseWorkerSourceFrame({ v: V, t: 'source/rejected', code: 'unauthorized', message: 1 })).toThrow('invalid source/rejected')
    expect(() => parseWorkerSourceFrame({ v: V, t: 'source/rejected', code: 'unauthorized', message: 'm', extra: true })).toThrow('unknown field')
    expect(() => parseWorkerSourceFrame(workerFrame('source/accepted', { extra: true }))).toThrow('unknown field')
    expect(() => parseWorkerSourceFrame(workerFrame('source/accepted', { sourceId: 1 }))).toThrow('sourceId must be a string')
    expect(() => parseWorkerSourceFrame(workerFrame('source/accepted', { generation: 1 }))).toThrow('generation must be a string')
    expect(() => parseWorkerSourceFrame(workerFrame('source/append-acknowledged', { nextSequence: -1 }))).toThrow('nextSequence')
    expect(() => parseWorkerSourceFrame(workerFrame('source/resnapshot', { expectedSequence: 0 })))
      .toThrow('unknown Worker source frame')
    expect(() => parseWorkerSourceFrame(workerFrame('source/resnapshot', { expectedSequence: -1, reason: 'gap' })))
      .toThrow('expectedSequence')
    expect(() => parseWorkerSourceFrame(workerFrame('unknown'))).toThrow('unknown Worker source frame')
  })

  it('decodes source/open frames and rejects malformed descriptors', () => {
    expect(parseSourceFrame(openFrame(), 4)).toMatchObject({ t: 'source/open', topics: ['topic-1'] })
    const clientOpen = openFrame({
      source: sourceDescriptor({
        kind: 'client',
        label: 'Client',
        capabilities: [
          { type: 'client-runtime', origin: 'http://localhost' },
          { type: 'client-console' },
          { type: 'client-sources' },
        ],
      }),
    })
    expect(parseSourceFrame(clientOpen, 4)).toMatchObject({
      source: { kind: 'client', capabilities: [{ type: 'client-runtime' }, { type: 'client-console' }, { type: 'client-sources' }] },
    })

    expect(() => parseSourceFrame(null, 4)).toThrow('lossless JSON object')
    expect(() => parseSourceFrame([], 4)).toThrow('lossless JSON object')
    expect(() => parseSourceFrame({ ...openFrame(), extra: undefined }, 4)).toThrow('lossless JSON object')
    expect(() => parseSourceFrame({ ...openFrame(), v: 99 }, 4)).toThrow('unsupported version')
    expect(() => parseSourceFrame(openFrame({ extra: true }), 4)).toThrow('unknown field')
    expect(() => parseSourceFrame(openFrame({ source: null }), 4)).toThrow('needs source and topics')
    expect(() => parseSourceFrame(openFrame({ topics: 'x' }), 4)).toThrow('needs source and topics')
    expect(() => parseSourceFrame(openFrame({ source: sourceDescriptor({ extra: true }) }), 4)).toThrow('unknown field')
    expect(() => parseSourceFrame(openFrame({ source: sourceDescriptor({ kind: 'other' }) }), 4)).toThrow('invalid source kind')
    expect(() => parseSourceFrame(openFrame({ source: sourceDescriptor({ label: 1 }) }), 4)).toThrow('source label')
    expect(() => parseSourceFrame(openFrame({ source: sourceDescriptor({ label: '' }) }), 4)).toThrow('source label')
    expect(() => parseSourceFrame(openFrame({ source: sourceDescriptor({ label: 'x'.repeat(257) }) }), 4)).toThrow('source label')
    expect(() => parseSourceFrame(openFrame({ source: sourceDescriptor({ timeOriginMs: 'x' }) }), 4)).toThrow('timeOriginMs')
    expect(() => parseSourceFrame(openFrame({ source: sourceDescriptor({ capabilities: 'x' }) }), 4)).toThrow('capabilities must be an array')
    expect(() => parseSourceFrame(openFrame({ source: sourceDescriptor({ capabilities: [null] }) }), 4)).toThrow('capability must have a type')
    expect(() => parseSourceFrame(openFrame({ source: sourceDescriptor({ capabilities: [{ type: 1 }] }) }), 4)).toThrow('capability must have a type')
    expect(() => parseSourceFrame(openFrame({ source: sourceDescriptor({ capabilities: [{ type: 'other' }] }) }), 4)).toThrow('unknown source capability')
    expect(() => parseSourceFrame(openFrame({
      source: sourceDescriptor({ kind: 'client', capabilities: [{ type: 'client-sources' }, { type: 'client-sources' }] }),
    }), 4)).toThrow('more than once')
    expect(() => parseSourceFrame(openFrame({
      source: sourceDescriptor({ capabilities: [{ type: 'client-sources' }] }),
    }), 4)).toThrow('Host sources cannot declare')
    expect(() => parseSourceFrame(openFrame({ topics: [1] }), 4)).toThrow('every source topic')
    expect(() => parseSourceFrame(openFrame({ topics: [''] }), 4)).toThrow('every source topic')
    expect(() => parseSourceFrame(openFrame({ topics: ['x'.repeat(129)] }), 4)).toThrow('every source topic')
  })

  it('decodes record frames and rejects malformed records and limits', () => {
    expect(parseSourceFrame(replaceFrame(), 4)).toMatchObject({ t: 'source/replace' })
    expect(parseSourceFrame(appendFrame(), 4)).toMatchObject({ t: 'source/append' })
    const close = { v: V, t: 'source/close', sourceId, generation }
    expect(parseSourceFrame(close, 4)).toEqual(close)

    expect(() => parseSourceFrame(replaceFrame({ records: 'x' }), 4)).toThrow('exceeds 4 records')
    expect(() => parseSourceFrame(replaceFrame({ records: 'x' }), 4)).toThrow('exceeds 4 records')
    expect(() => parseSourceFrame(appendFrame({ records: [] }), 0)).not.toThrow()
    expect(() => parseSourceFrame(appendFrame({ records: [record(), record()] }), 1)).toThrow('exceeds 1 records')
    expect(() => parseSourceFrame({ ...close, sourceId: 1 }, 4)).toThrow('sourceId must be a string')
    expect(() => parseSourceFrame({ ...close, generation: 1 }, 4)).toThrow('generation must be a string')
    expect(() => parseSourceFrame(replaceFrame({ nextSequence: -1 }), 4)).toThrow('nextSequence')
    expect(() => parseSourceFrame(appendFrame({ firstSequence: -1 }), 4)).toThrow('firstSequence')
    expect(() => parseSourceFrame(appendFrame({ droppedBefore: -1 }), 4)).toThrow('droppedBefore')
    expect(() => parseSourceFrame(appendFrame({ records: [null] }), 4)).toThrow('invalid observation record')
    expect(() => parseSourceFrame(appendFrame({ records: [record({ monotonicMs: 'x' })] }), 4)).toThrow('invalid observation record')
    expect(() => parseSourceFrame(appendFrame({ records: [record({ topic: 1 })] }), 4)).toThrow('invalid observation record')
    expect(() => parseSourceFrame(appendFrame({ records: [record({ topic: '' })] }), 4)).toThrow('invalid observation record')
    expect(() => parseSourceFrame(appendFrame({ records: [record({ topic: 'x'.repeat(129) })] }), 4)).toThrow('invalid observation record')
    expect(() => parseSourceFrame(appendFrame({ records: [record({ payload: { bad: undefined } })] }), 4)).toThrow('lossless JSON object')
    expect(() => parseSourceFrame(appendFrame({ records: [record({ extra: true })] }), 4)).toThrow('unknown field')
  })

  it('decodes source-to-Worker response and event frames and rejects unknown types', () => {
    expect(parseSourceFrame({
      ...runtimeEnvelope('client-runtime/response'),
      requestId,
      outcome: {
        ok: true,
        result: { op: 'evaluate', completion: { result: remoteObject({ type: 'undefined' }) } },
      },
    }, 4)).toMatchObject({ t: 'client-runtime/response' })
    expect(parseSourceFrame({
      ...runtimeEnvelope('client-console/event'),
      event: { type: 'console-api', event: { type: 'log', arguments: [], timestamp: 1 } },
    }, 4)).toMatchObject({ t: 'client-console/event' })
    expect(parseSourceFrame({
      ...runtimeEnvelope('client-sources/response'),
      requestId,
      outcome: { ok: true, result: { op: 'list-scripts', scripts: [] } },
    }, 4)).toMatchObject({ t: 'client-sources/response' })
    expect(() => parseSourceFrame({ ...runtimeEnvelope('client-runtime/response'), extra: true }, 4)).toThrow('unknown field')
    expect(() => parseSourceFrame({ v: V, t: 'source/unknown' }, 4)).toThrow('unknown source frame')
  })
})
