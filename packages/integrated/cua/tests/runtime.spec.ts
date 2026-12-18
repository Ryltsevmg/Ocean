/** Shared CUA runtime behavior through a controlled native channel. */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough, Writable } from 'node:stream'
import { setImmediate } from 'node:timers/promises'
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@ocean/ocean-agent-loop-testkit'
import LocalAttachmentStore from '@ocean/ocean-attachment-local'
import ComputerUseRegistry from '@ocean/ocean-computer-use'
import { LlmAdapter, ToolCallId, type GenerateOptions, type LlmResolvedModelInfo, type StreamChunk } from '@ocean/ocean-llm'
import type { ImageAttachmentRef, ImageRequestTarget } from '@ocean/ocean-attachment'
import { SessionId } from '@ocean/ocean-session'
import { ToolExecutionPipeline } from '@ocean/ocean-tools/pipeline'
import UserQuestions from '@ocean/ocean-user-questions'
import type { JsonValue } from '@ocean/ocean-util-values'
import sharp from 'sharp'
import { expect, it, onTestFinished, vi } from 'vitest'
import { CuaConfig } from '../src/config.ts'
import { installCua, type CuaBackend } from '../src/provider.ts'
import { COMMON_GUIDANCE } from '../src/guidance.ts'
import { NativeError, type NativeChannel, type NativeClientConfig } from '../src/native-client.ts'
import { png } from './fixtures/native-channel.mjs'

const grant = { id: 'a'.repeat(64), name: 'Fixture', executablePath: '/fixture/app' }
const bounds = { x: 10, y: 20, width: 100, height: 80 }
const windowRow = { windowId: '7', appName: 'Fixture', title: 'Window', bounds, isOnScreen: true, onCurrentSpace: true }
const screenshot = (value: Record<string, JsonValue> = {}) => ({
  windowId: '7', mimeType: 'image/png', data: png, pixelWidth: 1, pixelHeight: 1, bounds,
  coordinateSpace: 'window-points', ...value,
})

interface FakeRequest { id: string; method: string; params: Record<string, JsonValue> }
type NativeHandler = (request: FakeRequest, connection: FakeConnection) => Promise<JsonValue> | JsonValue

class FakeNative {
  readonly connections: FakeConnection[] = []
  handler: NativeHandler

  constructor(handler: NativeHandler) { this.handler = handler }

  readonly createChannel = (_owner: unknown, config: NativeClientConfig): NativeChannel => {
    const connection = new FakeConnection(this, config)
    this.connections.push(connection)
    return connection
  }
}

class FakeConnection implements NativeChannel {
  readonly stdin: Writable
  readonly stdout = new PassThrough()
  readonly done: Promise<void>
  private finish!: () => void
  closed = false
  readonly calls: FakeRequest[] = []
  waitForCloseImpl: () => Promise<void> = async () => {}

  constructor(private readonly owner: FakeNative, readonly config: NativeClientConfig) {
    this.done = new Promise((resolve) => { this.finish = resolve })
    this.stdin = new Writable({ write: (chunk: Buffer | string, _encoding: BufferEncoding, callback: (error?: Error | null) => void) => {
      void this.handle(Buffer.isBuffer(chunk) ? chunk.toString('utf8') : chunk)
      callback()
    } })
  }

  private async handle(text: string) {
    const message = JSON.parse(text) as { type?: string; id: string; method?: string; params?: Record<string, JsonValue> }
    if (message.type === 'cancel') {
      this.send({ id: message.id, error: { code: 'NATIVE_CANCELLED', message: 'Fixture cancelled' } })
      return
    }
    const request = { id: message.id, method: message.method!, params: message.params ?? {} }
    this.calls.push(request)
    try {
      this.send({ id: message.id, result: await this.owner.handler(request, this) })
    } catch (error) {
      this.send({ id: message.id, error: {
        code: error instanceof NativeError ? error.code : 'FIXTURE_ERROR',
        message: error instanceof Error ? error.message : String(error),
      } })
    }
  }

  send(message: unknown) { if (!this.stdout.destroyed && !this.stdout.writableEnded) this.stdout.write(JSON.stringify(message) + '\n') }
  close() {
    if (this.closed) return
    this.closed = true
    this.stdin.end()
    if (!this.stdout.destroyed && !this.stdout.writableEnded) this.stdout.end()
    this.finish()
  }
  waitForClose = (): Promise<void> => this.waitForCloseImpl()
  fail(error = new Error('transport failed')) { if (!this.closed) this.stdout.destroy(error) }
}

class VisionAdapter extends LlmAdapter {
  constructor(private readonly target?: ImageRequestTarget, private readonly modalities: readonly ('text' | 'image')[] = ['text', 'image']) { super() }
  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return Promise.resolve({ provider, id: model, name: model, inputModalities: this.modalities })
  }
  override imageRequestTarget(_provider: string, _model: string, image: ImageAttachmentRef): ImageRequestTarget {
    return this.target ?? { width: image.width, height: image.height, maxBytes: image.bytes }
  }
  override async * stream(_options: GenerateOptions): AsyncIterable<StreamChunk> { throw new Error('Model streaming is unused') }
}

const defaultHandler = (request: FakeRequest): JsonValue => {
  switch (request.method) {
    case 'getCapabilities': return { permissions: { accessibility: true, screenRecording: true }, sessionLocked: false }
    case 'getApp': return { appHandle: 'app-one', name: 'Fixture', running: true,
      authorization: { ...grant, persistable: true } }
    case 'listApps': return [{ id: 'test.fixture', name: 'Fixture', isRunning: true, pid: 101 }]
    case 'findApps': return [{ id: 'test.fixture', displayName: 'Fixture', path: '/Applications/Fixture.app', isRunning: true, pid: 101 }]
    case 'listWindows': return [windowRow]
    case 'getState': return {
      appHandle: typeof request.params.appHandle === 'string' ? request.params.appHandle : '',
      windowId: typeof request.params.windowId === 'string' ? request.params.windowId : null,
      snapshotId: 'snapshot-1', tree: '- [0] AXButton "Increment"', windows: [windowRow], truncated: false,
    }
    case 'launchApp': return { appHandle: 'app-one', name: 'Fixture', running: true }
    case 'screenshot': return screenshot()
    case 'mouseMove': return { dispatched: true, foregroundChanged: null, hoverRoute: 'accessibility', systemPointerMoved: false }
    default: return { dispatched: true }
  }
}

interface SetupOptions {
  handler?: NativeHandler
  config?: Record<string, unknown>
  capabilities?: Partial<CuaBackend['capabilities']>
  sendKeyEvent?: CuaBackend['sendKeyEvent']
  acceptsPidSelector?: boolean
  attachments?: boolean
  questions?: boolean
  model?: { provider: string; model: string } | null
  adapter?: LlmAdapter
}

async function setup(options: SetupOptions = {}) {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(ComputerUseRegistry)
  if (options.attachments) {
    const root = await mkdtemp(join(tmpdir(), 'cua-runtime-attachments-'))
    onTestFinished(() => rm(root, { recursive: true, force: true }))
    await ctx.plugin(LocalAttachmentStore, { oceanHome: root })
  }
  if (options.questions) await ctx.plugin(UserQuestions)
  const native = new FakeNative(options.handler ?? defaultHandler)
  const config = CuaConfig({ allowedApps: [grant], agentPreset: false, graceMs: 50, ...options.config })
  const backend: CuaBackend = {
    helperPath: '/fixture/helper',
    createChannel: native.createChannel,
    getGuidance: () => COMMON_GUIDANCE,
    permissionParameters: () => ({}),
    capabilities: {
      platform: 'fixture',
      methods: ['getCapabilities', 'listApps', 'findApps', 'getApp', 'listWindows', 'getState', 'click',
        'sendKeyEvent', 'paste', 'drag', 'mouseMove', 'screenshot'],
      appLevelAccessibility: true, keyboard: ['app'], browser: false, coordinateSpace: 'screenshot-pixels',
      ...options.capabilities,
    },
    ...options.sendKeyEvent === undefined ? {} : { sendKeyEvent: options.sendKeyEvent },
    ...options.acceptsPidSelector === undefined ? {} : { acceptsPidSelector: options.acceptsPidSelector },
  }
  const provider = await ctx.plugin({
    name: 'fixture-cua', inject: ['computerUse', 'tools', 'systemPrompt', 'agents'],
    apply(owner: Context) { installCua(owner, config, backend) },
  })
  const model = options.model === undefined ? { provider: 'fixture-vision', model: 'vision' } : options.model
  if (model !== null && options.adapter !== undefined) ctx.llm.registerAdapter([model.provider], options.adapter)
  await mountAgentLoopTestHarness(ctx)
  const handle = await ctx.agents.create({ sessionId: SessionId('cua-runtime'),
    ...model === null ? {} : { agentOptions: model } })
  let calls = 0
  const execute = async (input: {
    method?: string
    params?: Record<string, unknown>
    signal?: AbortSignal
    agent?: typeof handle.agent | null
    callId?: string
  } = {}) => {
    const pipeline = new ToolExecutionPipeline(ctx)
    const prepared = await pipeline.prepare({
      name: 'cua', arguments: { method: input.method ?? 'listApps', params: input.params ?? {} },
      callId: ToolCallId(input.callId ?? `runtime-${++calls}`), signal: input.signal ?? new AbortController().signal,
      ...input.agent === null ? {} : { agent: input.agent ?? handle.agent },
    })
    const outcome = prepared.kind === 'dispatch' ? await pipeline.dispatch(prepared.exec) : prepared
    return pipeline.complete(prepared.exec, outcome)
  }
  const select = async () => {
    const result = await execute({ method: 'getApp', params: { selector: 'Fixture' } })
    expect(result.isError).toBe(false)
    return result
  }
  return { ctx, native, provider, handle, agent: handle.agent, execute, select }
}

it('delivers discovery, launch, traversal, and input requests with configured bounds', async () => {
  const f = await setup()
  expect((await f.execute({ agent: null })).isError).toBe(true)
  expect((await f.execute({ method: 'getCapabilities' })).value).toMatchObject({
    platform: 'fixture', systemPointer: false, browser: false, coordinateSpace: 'screenshot-pixels',
  })
  const discovered = await f.execute({ method: 'findApps', params: { query: 'Fixture' } })
  expect(discovered.value).toEqual([{ id: 'test.fixture', displayName: 'Fixture', path: '/Applications/Fixture.app', isRunning: true }])
  expect((await f.select()).value).toMatchObject({ appHandle: 'app-one', running: true })
  expect((await f.execute({ method: 'getState', params: { appHandle: 'app-one' } })).value)
    .toMatchObject({ appHandle: 'app-one', windowId: null, snapshotId: 'snapshot-1' })
  expect((await f.execute({ method: 'listWindows', params: { appHandle: 'app-one' } })).value).toEqual([windowRow])
  expect((await f.execute({ method: 'drag', params: {
    appHandle: 'app-one', windowId: '7', fromX: 0, fromY: 0, toX: 500, toY: 500, relative: true,
  } })).isError).toBe(false)
  expect((await f.execute({ method: 'paste', params: { appHandle: 'app-one', text: 'hello' } })).isError).toBe(false)
  expect((await f.execute({ method: 'sendKeyEvent', params: { appHandle: 'app-one', key: 'w', direction: 'down' } })).isError).toBe(false)
  const methods = f.native.connections[0]!.calls.map(call => call.method)
  expect(methods).toEqual(['getCapabilities', 'findApps', 'getApp', 'getState', 'listWindows', 'drag', 'paste', 'sendKeyEvent'])
  const calls = f.native.connections[0]!.calls
  expect(calls.find(call => call.method === 'findApps')?.params).toMatchObject({ maxAppMatches: 20 })
  expect(calls.find(call => call.method === 'getState')?.params).toMatchObject({ maxElements: 2000, maxDepth: 25 })
  expect(calls.find(call => call.method === 'drag')?.params).toMatchObject({ durationMs: 400, steps: 20 })
  expect(calls.find(call => call.method === 'paste')?.params).toMatchObject({
    maxClipboardBytes: 32 * 1024 * 1024, pasteReadTimeoutMs: 1000, maxElements: 2000, maxDepth: 25,
  })
})

it('launches a stopped application after authorization and rejects a changed handle', async () => {
  const launched = (value: Record<string, JsonValue>) => (request: FakeRequest): JsonValue => {
    if (request.method === 'getApp') return { appHandle: 'app-one', name: 'Fixture', running: false,
      authorization: { ...grant, persistable: true } }
    if (request.method === 'launchApp') return { appHandle: 'app-one', name: 'Fixture', running: true, ...value }
    return defaultHandler(request)
  }
  const f = await setup({ handler: launched({}) })
  const result = await f.execute({ method: 'getApp', params: { selector: 'Fixture' } })
  expect(result.isError, JSON.stringify(result.content)).toBe(false)
  expect(result.value).toMatchObject({ appHandle: 'app-one', running: true })
  expect(f.native.connections[0]!.calls.map(call => call.method)).toEqual(['getApp', 'launchApp'])
  const g = await setup({ handler: launched({ appHandle: 'another-app' }) })
  const wrong = await g.execute({ method: 'getApp', params: { selector: 'Fixture' } })
  expect(wrong.isError).toBe(true)
  expect(JSON.stringify(wrong.content)).toContain('another handle')
})

it('rejects application handles without a connection and after agent disposal', async () => {
  const f = await setup()
  const early = await f.execute({ method: 'getState', params: { appHandle: 'app-one' } })
  expect(early.isError).toBe(true)
  expect(JSON.stringify(early.content)).toContain('APP_ACCESS_REQUIRED')
  await f.select()
  await f.handle.dispose()
  const disposed = await f.execute({ method: 'listApps' })
  expect(disposed.isError).toBe(true)
  expect(JSON.stringify(disposed.content)).toContain('agent has been disposed')
  expect(f.native.connections).toHaveLength(1)
})

it('recovers a failed connection for unowned calls and reports a disposed helper on handles', async () => {
  const f = await setup()
  expect((await f.execute({ method: 'listApps' })).isError).toBe(false)
  f.native.connections[0]!.fail()
  await setImmediate()
  expect((await f.execute({ method: 'listApps' })).isError).toBe(false)
  expect(f.native.connections).toHaveLength(2)
  const g = await setup()
  await g.select()
  g.native.connections[0]!.fail()
  await setImmediate()
  const closed = await g.execute({ method: 'getState', params: { appHandle: 'app-one' } })
  expect(closed.isError).toBe(true)
  expect(JSON.stringify(closed.content)).toContain('NATIVE_CLOSED')
})

it('retires a failed disposed connection concurrently without reusing its handles', async () => {
  const f = await setup()
  expect((await f.execute({ method: 'listApps' })).isError).toBe(false)
  const connection = f.native.connections[0]!
  const release = Promise.withResolvers<undefined>()
  connection.waitForCloseImpl = async () => { await release.promise; throw new Error('close failed') }
  connection.fail()
  await setImmediate()
  const first = f.execute({ method: 'listApps' })
  const second = f.execute({ method: 'listApps' })
  await setImmediate()
  release.resolve(undefined)
  const results = await Promise.all([first, second])
  expect(results.every(result => result.isError)).toBe(true)
  expect(f.native.connections).toHaveLength(1)
})

it('supports system-pointer routing, approval preparation, and backend key events', async () => {
  const sendKeyEvent = vi.fn<NonNullable<CuaBackend['sendKeyEvent']>>(async () => ({ dispatched: true }))
  const f = await setup({ capabilities: { systemPointer: true }, questions: true, sendKeyEvent })
  f.ctx.on('user-questions/request', async ({ questions }) => ({ answers: questions.map(question => ({
    id: question.id, selected: ['Allow for this session'],
  })) }))
  await f.select()
  const hover = await f.execute({ method: 'mouseMove', params: { appHandle: 'app-one', snapshotId: 'snapshot-1', elementId: '0' } })
  expect(hover.isError).toBe(false)
  expect(f.native.connections[0]!.calls.at(-1)?.params).toMatchObject({ useSystemPointer: false })
  const explicit = await f.execute({ method: 'mouseMove', params: {
    appHandle: 'app-one', snapshotId: 'snapshot-1', elementId: '0', useSystemPointer: false,
  } })
  expect(explicit.isError).toBe(false)
  const physical = await f.execute({ method: 'mouseMove', params: {
    appHandle: 'app-one', snapshotId: 'snapshot-1', elementId: '0', useSystemPointer: true,
  } })
  expect(physical.isError, JSON.stringify(physical.content)).toBe(false)
  expect(f.native.connections[0]!.calls.at(-1)?.params).toMatchObject({ useSystemPointer: true })
  const key = await f.execute({ method: 'sendKeyEvent', params: { appHandle: 'app-one', key: 'w', direction: 'up' } })
  expect(key.isError).toBe(false)
  expect(sendKeyEvent).toHaveBeenCalledOnce()
  expect(sendKeyEvent.mock.calls[0]![1]).toMatchObject({ appHandle: 'app-one', key: 'w', direction: 'up' })
})

it('waits indefinitely for application and mouse approval when approvalTimeoutMs is false', async () => {
  const f = await setup({ capabilities: { systemPointer: true }, questions: true, config: { approvalTimeoutMs: false },
    handler: request => request.method === 'getApp'
      ? { appHandle: 'app-one', name: 'Other', running: true, authorization: {
        id: 'b'.repeat(64), name: 'Other', executablePath: '/fixture/other', persistable: true,
      } }
      : defaultHandler(request) })
  const ids: string[] = []
  const timeouts: unknown[] = []
  f.ctx.on('user-questions/request', async (request) => {
    const question = request.questions[0]!
    ids.push(question.id)
    timeouts.push(request.timeout)
    return { answers: [{ id: question.id, selected: [question.options?.[0]?.label ?? 'Allow for this session'] }] }
  })
  await f.select()
  const physical = await f.execute({ method: 'mouseMove', params: {
    appHandle: 'app-one', snapshotId: 'snapshot-1', elementId: '0', useSystemPointer: true,
  } })
  expect(physical.isError, JSON.stringify(physical.content)).toBe(false)
  expect(ids).toEqual(['cua-app-access', 'cua-mouse-control'])
  expect(timeouts).toEqual([undefined, undefined])
})

it('routes hover calls through a provider without system pointer capabilities', async () => {
  const f = await setup()
  await f.select()
  const hover = await f.execute({ method: 'mouseMove', params: { appHandle: 'app-one', snapshotId: 'snapshot-1', elementId: '0' } })
  expect(hover.isError).toBe(false)
  expect(f.native.connections[0]!.calls.at(-1)?.params).not.toHaveProperty('useSystemPointer')
})

it('rejects screenshot capture without an attachment store or model route', async () => {
  const f = await setup()
  await f.select()
  const missing = await f.execute({ method: 'screenshot', params: { appHandle: 'app-one', windowId: '7' } })
  expect(missing.isError).toBe(true)
  expect(JSON.stringify(missing.content)).toContain('require an attachment store')
  const g = await setup({ attachments: true, model: null })
  await g.select()
  const unresolved = await g.execute({ method: 'screenshot', params: { appHandle: 'app-one', windowId: '7' } })
  expect(unresolved.isError).toBe(true)
  expect(JSON.stringify(unresolved.content)).toContain('model route could not be resolved')
})

it('rejects screenshot capture for a text-only model', async () => {
  const f = await setup({ attachments: true, adapter: new VisionAdapter(undefined, ['text']) })
  await f.select()
  const result = await f.execute({ method: 'screenshot', params: { appHandle: 'app-one', windowId: '7' } })
  expect(result.isError).toBe(true)
  expect(JSON.stringify(result.content)).toContain('declare image input')
})

it('returns screenshots only for the requested, matching window and rejects foreign windows', async () => {
  const f = await setup({ attachments: true, adapter: new VisionAdapter() })
  await f.select()
  const result = await f.execute({ method: 'screenshot', params: { appHandle: 'app-one', windowId: '7' } })
  expect(result.isError, JSON.stringify(result.content)).toBe(false)
  expect(result.content.find(block => block.type === 'image')).toMatchObject({ type: 'image' })
  const g = await setup({ attachments: true, adapter: new VisionAdapter(),
    handler: request => request.method === 'screenshot' ? screenshot({ windowId: '8' }) : defaultHandler(request) })
  await g.select()
  const foreign = await g.execute({ method: 'screenshot', params: { appHandle: 'app-one', windowId: '7' } })
  expect(foreign.isError).toBe(true)
  expect(JSON.stringify(foreign.content)).toContain('another window')
  const h = await setup({ attachments: true, adapter: new VisionAdapter(),
    handler: request => request.method === 'screenshot' ? screenshot({ pixelWidth: 2 }) : defaultHandler(request) })
  await h.select()
  const mismatched = await h.execute({ method: 'screenshot', params: { appHandle: 'app-one', windowId: '7' } })
  expect(mismatched.isError).toBe(true)
  expect(JSON.stringify(mismatched.content)).toContain('dimensions disagree')
})

it('stores a resized model image and reports every image preparation failure', async () => {
  const source = await sharp({ create: { width: 40, height: 20, channels: 3, background: '#4488cc' } }).png().toBuffer()
  const f = await setup({ attachments: true, adapter: new VisionAdapter({ width: 10, height: 5, maxBytes: 100_000 }),
    handler: request => request.method === 'screenshot' ? screenshot({ data: source.toString('base64'),
      pixelWidth: 40, pixelHeight: 20, bounds: { x: 0, y: 0, width: 400, height: 200 } }) : defaultHandler(request) })
  await f.select()
  const resized = await f.execute({ method: 'screenshot', params: { appHandle: 'app-one', windowId: '7' } })
  expect(resized.isError, JSON.stringify(resized.content)).toBe(false)
  expect(resized.value).toMatchObject({ pixelWidth: 10, pixelHeight: 5, coordinateSpace: 'screenshot-pixels' })
  const invalid = await setup({ attachments: true, adapter: new VisionAdapter(),
    handler: request => request.method === 'screenshot' ? screenshot({ data: 'AQ==' }) : defaultHandler(request) })
  await invalid.select()
  const admission = await invalid.execute({ method: 'screenshot', params: { appHandle: 'app-one', windowId: '7' } })
  expect(admission.isError).toBe(true)
  expect(JSON.stringify(admission.content)).toContain('INVALID_IMAGE')
  const failing = await setup({ attachments: true, adapter: new VisionAdapter() })
  await failing.select()
  const read = vi.spyOn(failing.ctx.attachments, 'readImageRequest')
  onTestFinished(() => { read.mockRestore() })
  for (const failure of [
    new Error('image target unavailable'),
    new Error('decoder rejected', { cause: new Error('bad chunk') }),
    'opaque processing failure',
  ]) {
    read.mockImplementationOnce(() => { throw failure })
    const result = await failing.execute({ method: 'screenshot', params: { appHandle: 'app-one', windowId: '7' } })
    expect(result.isError).toBe(true)
    const content = JSON.stringify(result.content)
    expect(content).toContain('SCREENSHOT_IMAGE_FAILED')
    if (typeof failure === 'string') expect(content).toContain('Image processing failed')
    if (failure instanceof Error && failure.cause instanceof Error) expect(content).toContain('Cause: bad chunk')
  }
})

it('waits for pending operations before cleanup and ignores other owners', async () => {
  const f = await setup({ attachments: true, adapter: new VisionAdapter() })
  const other = await f.ctx.agents.create({ sessionId: SessionId('cua-runtime-other'),
    agentOptions: { provider: 'fixture-vision', model: 'vision' } })
  await f.select()
  expect((await f.execute({ agent: other.agent, method: 'getApp', params: { selector: 'Fixture' } })).isError).toBe(false)
  const gates = [Promise.withResolvers<LlmResolvedModelInfo>(), Promise.withResolvers<LlmResolvedModelInfo>()]
  let reads = 0
  const resolve = vi.spyOn(f.ctx.llm, 'resolveModelInfo').mockImplementation(() => gates[reads++]!.promise)
  onTestFinished(() => { resolve.mockRestore(); for (const gate of gates) gate.resolve({ provider: 'fixture-vision', id: 'vision', name: 'vision' }) })
  let closed = false
  const pending = f.execute({ method: 'screenshot', params: { appHandle: 'app-one', windowId: '7' } })
  const otherPending = f.execute({ agent: other.agent, method: 'screenshot', params: { appHandle: 'app-one', windowId: '7' } })
  await vi.waitFor(() => { expect(reads).toBe(2) })
  const closing = f.handle.dispose().then(() => { closed = true })
  await setImmediate()
  expect(closed).toBe(false)
  gates[0]!.resolve({ provider: 'fixture-vision', id: 'vision', name: 'vision', inputModalities: ['text', 'image'] })
  await closing
  expect(closed).toBe(true)
  expect((await pending).isError).toBe(true)
  gates[1]!.resolve({ provider: 'fixture-vision', id: 'vision', name: 'vision', inputModalities: ['text', 'image'] })
  expect((await otherPending).isError).toBe(false)
})

it('reports failed provider cleanup through the effect owner', async () => {
  const f = await setup({
    handler: request => defaultHandler(request),
  })
  expect((await f.execute({ method: 'listApps' })).isError).toBe(false)
  f.native.connections[0]!.waitForCloseImpl = async () => { throw new Error('native range still occupied') }
  const reported: unknown[] = []
  const errors = vi.spyOn(f.provider.ctx.logger, 'error').mockImplementation((error: unknown) => { reported.push(error) })
  onTestFinished(() => { errors.mockRestore() })
  await f.provider.dispose()
  const aggregate = reported.find(error => error instanceof AggregateError)
  expect(aggregate).toBeInstanceOf(AggregateError)
})
