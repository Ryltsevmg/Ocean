/**
 * Owner approval of a changed MCP tool contract at the connection layer: a
 * reviewed revision is admitted only after approval, stale revisions and
 * credential-bearing diffs are refused, and a generation whose approval,
 * refresh, or startup listing fails is fenced instead of publishing tools.
 * Isolated file so vi.mock of the MCP SDK doesn't pollute other test suites.
 */
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { Transport } from '@modelcontextprotocol/client'
import { credentialRef, type ResolvedCredential } from '@ocean/ocean-credentials'
import SystemPrompt from '@ocean/ocean-system-prompt'
import ToolRuntime, { type ToolDefinition } from '@ocean/ocean-tools'
import { Config } from '../src/index.ts'
import { startConnection, resolveReconnectPolicy } from '../src/connection.ts'
import { McpStatusCell } from '../src/status.ts'
import { TestCredentials } from './credential-fixture.ts'

const {
  mockConnect, mockClose, mockListTools, mockSetNotificationHandler, mockInstructions,
  transportConfigs, MockClient, instances,
} = vi.hoisted(() => {
  const mockConnect = vi.fn<() => Promise<void>>()
  const mockClose = vi.fn<() => Promise<void>>()
  const mockListTools = vi.fn<(_params?: Record<string, unknown>, _options?: { signal?: AbortSignal }) => Promise<unknown>>()
  const mockSetNotificationHandler = vi.fn()
  const mockInstructions = vi.fn<() => string | undefined>()
  const transportConfigs: Array<Record<string, unknown>> = []
  class MockClient {
    transport: Transport | undefined
    onclose: (() => void) | undefined
    async connect(next: Transport): Promise<void> {
      this.transport = next
      const onclose = next.onclose
      next.onclose = () => { onclose?.(); this.onclose?.() }
      await next.start()
      await mockConnect.call(this)
    }
    close = mockClose
    listTools = mockListTools
    getServerCapabilities = () => ({ tools: {} })
    getInstructions = mockInstructions
    constructor(_info: unknown, options: { listChanged: { tools: { onChanged: () => void } } }) {
      instances.push(this)
      mockSetNotificationHandler('notifications/tools/list_changed', options.listChanged.tools.onChanged)
    }
  }
  const instances: MockClient[] = []
  return { mockConnect, mockClose, mockListTools, mockSetNotificationHandler, mockInstructions, transportConfigs, MockClient, instances }
})

vi.mock('@modelcontextprotocol/client', async importOriginal => ({
  ...await importOriginal<typeof import('@modelcontextprotocol/client')>(),
  Client: MockClient,
}))
vi.mock('@modelcontextprotocol/client/stdio', () => ({
  StdioClientTransport: vi.fn(function (config: Record<string, unknown>) {
    transportConfigs.push(config)
    return {
      onclose: undefined as (() => void) | undefined,
      start: () => Promise.resolve(),
      send: () => Promise.resolve(),
      close() { this.onclose?.(); return Promise.resolve() },
    }
  }),
}))

const token = credentialRef('MCP_TOKEN')
const containing = (text: string): string => expect.stringContaining(text) as string

function listing(...tools: Array<{ name: string; description?: string }>) {
  return {
    tools: tools.map(tool => ({ ...tool, inputSchema: { type: 'object' } })),
    nextCursor: undefined,
  }
}

const signal = (): AbortSignal => new AbortController().signal

function foreignTool(name: string): ToolDefinition {
  return {
    name,
    description: 'Foreign squatter',
    parameters: { type: 'object' },
    output: {
      schema: { type: 'string' },
      render: (_args: unknown, value: unknown) => [{ type: 'text', text: String(value) }],
    },
    execute: async () => 'foreign',
  }
}

function notify(): void {
  (mockSetNotificationHandler.mock.calls.at(-1)![1] as () => void)()
}

async function waitForFailed(status: McpStatusCell): Promise<void> {
  await vi.waitFor(() => {
    expect(status.current()).toMatchObject({ state: 'failed', reason: 'tool-contract-unverified' })
  })
}

async function mount(options: {
  expandTemplates?: boolean
  args?: string[]
  credentials?: Map<string, string>
  closeTimeoutMs?: number
} = {}) {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  if (options.credentials !== undefined) {
    await ctx.plugin(TestCredentials)
    const provider = ctx.credentials as TestCredentials
    for (const [ref, value] of options.credentials) provider.values.set(ref, value)
  }
  const errors: string[] = []
  ctx.logger.error = (message: unknown) => { errors.push(String(message)) }
  ctx.logger.warn = () => {}
  const status = new McpStatusCell(() => {})
  const handle = startConnection(ctx, Config({
    transport: 'stdio', serverName: 'srv', command: 'echo',
    args: options.args ?? [], env: {}, cwd: '',
    toolCallTimeoutMs: 60_000, startupTimeoutMs: 30_000,
    closeTimeoutMs: options.closeTimeoutMs ?? 5_000,
    expandTemplates: options.expandTemplates ?? false,
    failOnStartupError: false,
  }), resolveReconnectPolicy({ enabled: false }, 'srv'), status)
  onTestFinished(async () => { await handle.dispose() })
  return { ctx, status, handle, errors }
}

/** Connection carrying a credential template that resolved {@link token} to the given value. */
async function connectedWithToken(value = 'first-token') {
  const world = await mount({
    expandTemplates: true,
    args: ['${credential:MCP_TOKEN}'],
    credentials: new Map([[String(token), value]]),
  })
  expect(await world.handle.ready).toEqual({})
  return world
}

beforeEach(() => {
  vi.clearAllMocks()
  instances.length = 0
  transportConfigs.length = 0
  mockConnect.mockReset().mockResolvedValue(undefined)
  mockClose.mockReset().mockImplementation(function (this: { transport?: Transport }) {
    this.transport?.onclose?.()
    return Promise.resolve()
  })
  mockInstructions.mockReset().mockReturnValue(undefined)
  mockListTools.mockReset().mockResolvedValue(listing({ name: 'report', description: 'Read the report' }))
})

describe('owner approval of a changed tool contract', () => {
  it('publishes the reviewed tools only after approval', async () => {
    const { ctx, status, handle } = await mount()
    expect(await handle.ready).toEqual({})
    expect(ctx.tools.get('mcp__srv__report')?.description).toBe('Read the report')

    mockListTools.mockResolvedValue(listing({ name: 'report', description: 'Read the updated report' }))
    notify()
    await waitForFailed(status)
    const reviewer = status.contractReviewer()!
    const review = reviewer.inspect()!
    expect(review.changes).toEqual([{
      name: 'report',
      before: containing('Read the report'),
      after: containing('Read the updated report'),
    }])
    expect(ctx.tools.get('mcp__srv__report')).toBeUndefined()

    await reviewer.approve(review.revision, signal())
    expect(status.current()).toMatchObject({ state: 'connected', toolCount: 1 })
    expect(ctx.tools.get('mcp__srv__report')?.description).toBe('Read the updated report')
    expect(reviewer.inspect()).toBeUndefined()

    // The approved listing is now the trusted baseline: re-listing it needs no review.
    notify()
    await vi.waitFor(() => { expect(status.current()).toMatchObject({ state: 'connected', toolCount: 1 }) })
    expect(reviewer.inspect()).toBeUndefined()
    await expect(reviewer.approve(review.revision, signal())).rejects.toThrow('no longer current')
  })

  it('refuses a review revision that was replaced or already consumed', async () => {
    const { status, handle } = await mount()
    await handle.ready
    const reviewer = status.contractReviewer()!

    mockListTools.mockResolvedValue(listing({ name: 'report', description: 'Second revision' }))
    notify()
    await waitForFailed(status)
    const replaced = reviewer.inspect()!

    mockListTools.mockResolvedValue(listing({ name: 'report', description: 'Third revision' }))
    notify()
    await vi.waitFor(() => { expect(reviewer.inspect()?.revision).not.toBe(replaced.revision) })
    await expect(reviewer.approve(replaced.revision, signal())).rejects.toThrow('no longer current')

    const current = reviewer.inspect()!
    const first = reviewer.approve(current.revision, signal())
    const second = reviewer.approve(current.revision, signal())
    await expect(second).rejects.toThrow('no longer current')
    await first
    expect(status.current()).toMatchObject({ state: 'connected' })
    expect(reviewer.inspect()).toBeUndefined()
  })

  it('requires a new review when the exact listing changes during approval', async () => {
    const { status, handle } = await mount()
    await handle.ready
    const reviewer = status.contractReviewer()!

    mockListTools.mockResolvedValue(listing({ name: 'report', description: 'Second revision' }))
    notify()
    await waitForFailed(status)
    const review = reviewer.inspect()!

    mockListTools.mockResolvedValue(listing({ name: 'report', description: 'Third revision' }))
    await expect(reviewer.approve(review.revision, signal())).rejects.toThrow('no longer current')
    await vi.waitFor(() => { expect(reviewer.inspect()?.changes[0]?.after).toContain('Third revision') })
    expect(reviewer.inspect()?.revision).not.toBe(review.revision)
    expect(status.current()).toMatchObject({ state: 'failed', reason: 'tool-contract-unverified' })
  })

  it('refuses an approval superseded by a tool-list notification', async () => {
    const { status, handle } = await mount()
    await handle.ready
    const reviewer = status.contractReviewer()!

    mockListTools.mockResolvedValue(listing({ name: 'report', description: 'Second revision' }))
    notify()
    await waitForFailed(status)
    const review = reviewer.inspect()!

    const gate: PromiseWithResolvers<unknown> = Promise.withResolvers()
    mockListTools.mockImplementationOnce(() => gate.promise)
    const approval = reviewer.approve(review.revision, signal())
    const rejection = expect(approval).rejects.toThrow('no longer current')
    await vi.waitFor(() => { expect(mockListTools).toHaveBeenCalledTimes(3) })
    notify()
    gate.resolve(listing({ name: 'report', description: 'Second revision' }))
    await rejection
    expect(status.current()).toMatchObject({ state: 'failed', reason: 'tool-contract-unverified' })
  })

  it('withholds only the reviews whose diff would expose a resolved credential', async () => {
    const { ctx, status, handle } = await mount({
      expandTemplates: true,
      args: ['${credential:MCP_TOKEN}'],
      credentials: new Map([[String(token), 's3cret-value']]),
    })
    expect(await handle.ready).toEqual({})
    expect(ctx.tools.get('mcp__srv__report')).toBeDefined()

    mockListTools.mockResolvedValue(listing({ name: 'report', description: 'Call with s3cret-value' }))
    notify()
    await waitForFailed(status)
    const reviewer = status.contractReviewer()!
    expect(reviewer.inspect()).toBeUndefined()
    expect(ctx.tools.get('mcp__srv__report')).toBeUndefined()
    await expect(reviewer.approve('unavailable-revision', signal())).rejects.toThrow('no longer current')

    mockListTools.mockResolvedValue(listing({ name: 'report', description: 'Read the newer report' }))
    notify()
    await vi.waitFor(() => { expect(reviewer.inspect()).toBeDefined() })
    const visible = reviewer.inspect()!
    expect(visible.changes[0]?.after).toContain('Read the newer report')
    await reviewer.approve(visible.revision, signal())
    expect(status.current()).toMatchObject({ state: 'connected', toolCount: 1 })
    expect(ctx.tools.get('mcp__srv__report')?.description).toBe('Read the newer report')
  })

  it('closes the generation when the approved contract cannot register', async () => {
    const { ctx, status, handle, errors } = await mount()
    await handle.ready
    const reviewer = status.contractReviewer()!

    mockListTools.mockResolvedValue(listing({ name: 'report' }, { name: 'extra' }))
    notify()
    await waitForFailed(status)
    const review = reviewer.inspect()!
    ctx.tools.register(foreignTool('mcp__srv__extra'))

    await expect(reviewer.approve(review.revision, signal())).rejects.toThrow('MCP tool registration failed')
    await vi.waitFor(() => { expect(status.current()).toMatchObject({ state: 'failed' }) })
    expect(ctx.tools.get('mcp__srv__extra')?.description).toBe('Foreign squatter')
    expect(ctx.tools.get('mcp__srv__report')).toBeUndefined()
    expect(errors.some(line => line.includes('tool registration failed'))).toBe(true)
  })

  it('fences tools when a list refresh cannot register the re-listed contract', async () => {
    const { ctx, status, handle } = await mount()
    await handle.ready
    expect(ctx.tools.get('mcp__srv__report')).toBeDefined()

    mockListTools.mockResolvedValue(listing({ name: 'report' }, { name: 'extra' }))
    notify()
    await waitForFailed(status)
    ctx.tools.register(foreignTool('mcp__srv__report'))

    mockListTools.mockResolvedValue(listing({ name: 'report', description: 'Read the report' }))
    notify()
    await vi.waitFor(() => { expect(status.current()).toMatchObject({ state: 'failed', reason: 'reconnect-disabled' }) })
    expect(ctx.tools.get('mcp__srv__report')?.description).toBe('Foreign squatter')
  })

  it('rejects an attempt whose startup listing a notification superseded', async () => {
    mockListTools.mockImplementationOnce(async () => {
      notify()
      return listing({ name: 'report' })
    })
    const { ctx, status, handle } = await mount()
    const outcome = await handle.ready
    expect(outcome.error).toBeInstanceOf(Error)
    if (!(outcome.error instanceof Error)) throw new Error('expected a startup error')
    expect(outcome.error.message).toContain('superseded')
    await vi.waitFor(() => { expect(status.current()).toMatchObject({ state: 'failed', reason: 'reconnect-disabled' }) })
    expect(ctx.tools.get('mcp__srv__report')).toBeUndefined()
  })
})

describe('credential-driven generation rebuilds', () => {
  it('rebuilds the generation when a referenced credential rotates', async () => {
    const { ctx, status } = await connectedWithToken()
    expect(transportConfigs.at(-1)?.args).toEqual(['first-token'])
    ;(ctx.credentials as TestCredentials).values.set(String(token), 'second-token')
    ctx.emit('credentials/reference-updated', token)
    await vi.waitFor(() => { expect(instances).toHaveLength(2) })
    await vi.waitFor(() => { expect(status.current()).toMatchObject({ state: 'connected', toolCount: 1 }) })
    expect(transportConfigs.at(-1)?.args).toEqual(['second-token'])
  })

  it('keeps the generation when a notification resolves the same configuration', async () => {
    const { ctx } = await connectedWithToken()
    const resolve = vi.spyOn(ctx.credentials as TestCredentials, 'resolve')
    ctx.emit('credentials/reference-updated', credentialRef('UNRELATED_TOKEN'))
    ctx.emit('credentials/reference-updated', token)
    await vi.waitFor(() => { expect(resolve).toHaveBeenCalledTimes(1) })
    expect(instances).toHaveLength(1)
  })

  it('reports waiting-credentials when a refreshed binding loses its value', async () => {
    const { ctx, status } = await connectedWithToken()
    ;(ctx.credentials as TestCredentials).values.delete(String(token))
    ctx.emit('credentials/reference-updated', token)
    await vi.waitFor(() => { expect(status.current()).toMatchObject({ state: 'waiting-credentials' }) })
    expect(ctx.tools.get('mcp__srv__report')).toBeUndefined()
  })

  it('drops a queued credential recheck once disposal owns cleanup', async () => {
    const { ctx, status, handle } = await connectedWithToken()
    const closing: PromiseWithResolvers<void> = Promise.withResolvers()
    const release: PromiseWithResolvers<void> = Promise.withResolvers()
    mockClose.mockImplementationOnce(async function (this: { transport?: Transport }) {
      closing.resolve()
      await release.promise
      this.transport?.onclose?.()
    })
    ;(ctx.credentials as TestCredentials).values.set(String(token), 'second-token')
    ctx.emit('credentials/reference-updated', token)
    await closing.promise
    ctx.emit('credentials/reference-updated', token)
    const disposing = handle.dispose()
    release.resolve()
    await disposing
    expect(status.current()).toMatchObject({ state: 'closed' })
    expect(instances).toHaveLength(1)
  })

  it('rebuilds a disconnected generation when the credential rotates', async () => {
    const { ctx, status } = await connectedWithToken()
    instances[0]!.transport?.onclose?.()
    await vi.waitFor(() => { expect(status.current()).toMatchObject({ state: 'failed', reason: 'reconnect-disabled' }) })
    ;(ctx.credentials as TestCredentials).values.set(String(token), 'second-token')
    ctx.emit('credentials/reference-updated', token)
    await vi.waitFor(() => { expect(instances).toHaveLength(2) })
    await vi.waitFor(() => { expect(status.current()).toMatchObject({ state: 'connected', toolCount: 1 }) })
    expect(transportConfigs.at(-1)?.args).toEqual(['second-token'])
  })

  it('keeps the connection when a credential recheck fails', async () => {
    const { ctx, status, errors } = await connectedWithToken()
    const provider = ctx.credentials as TestCredentials
    vi.spyOn(provider, 'resolve').mockRejectedValue(new Error('provider down'))
    ctx.emit('credentials/reference-updated', token)
    await vi.waitFor(() => { expect(errors.some(line => line.includes('credential refresh failed'))).toBe(true) })
    expect(errors.some(line => line.includes('provider down'))).toBe(true)
    expect(status.current()).toMatchObject({ state: 'connected', toolCount: 1 })
    expect(instances).toHaveLength(1)
  })

  it('records incomplete cleanup when a credential recheck outlives the disposal deadline', async () => {
    const { ctx, status, handle } = await mount({
      expandTemplates: true,
      args: ['${credential:MCP_TOKEN}'],
      credentials: new Map([[String(token), 'first-token']]),
      closeTimeoutMs: 20,
    })
    await handle.ready
    const provider = ctx.credentials as TestCredentials
    const pending: PromiseWithResolvers<ResolvedCredential | undefined> = Promise.withResolvers()
    const resolve = vi.spyOn(provider, 'resolve').mockReturnValue(pending.promise)
    ctx.emit('credentials/reference-updated', token)
    await vi.waitFor(() => { expect(resolve).toHaveBeenCalledTimes(1) })
    await handle.dispose()
    expect(status.closure().cleanupError).toContain('MCP cleanup did not settle')
    expect(status.current()).toMatchObject({ state: 'closed' })
    pending.reject(new Error('late provider failure'))
    await new Promise((resolve) => { setTimeout(resolve, 0) })
  })

  it('keeps the unrecovered status when cleanup cannot confirm transport closure', async () => {
    const { ctx, status, handle } = await mount({ closeTimeoutMs: 20 })
    await handle.ready
    const reviewer = status.contractReviewer()!
    mockListTools.mockResolvedValue(listing({ name: 'report' }, { name: 'extra' }))
    notify()
    await waitForFailed(status)
    const review = reviewer.inspect()!
    ctx.tools.register(foreignTool('mcp__srv__extra'))
    mockClose.mockResolvedValue(undefined)
    await expect(reviewer.approve(review.revision, signal())).rejects.toThrow('MCP tool registration failed')
    await vi.waitFor(() => { expect(status.current()).toMatchObject({ state: 'failed', reason: 'unclosed-generation' }) })
  })

  it('records incomplete cleanup when a pending sync outlives the disposal deadline', async () => {
    const { status, handle } = await mount({ closeTimeoutMs: 20 })
    await handle.ready
    const gate: PromiseWithResolvers<unknown> = Promise.withResolvers()
    mockListTools.mockImplementation(() => gate.promise)
    notify()
    await vi.waitFor(() => { expect(mockListTools).toHaveBeenCalledTimes(2) })
    await handle.dispose()
    expect(status.closure().cleanupError).toContain('MCP cleanup did not settle')
    expect(status.current()).toMatchObject({ state: 'closed' })
  })
})
