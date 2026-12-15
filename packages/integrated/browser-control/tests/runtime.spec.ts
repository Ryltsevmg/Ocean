import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanupFixtures, fixture } from './fixture.ts'
import { BrowserLifecycle, entryModule, registrationModule } from './sources.ts'

afterEach(cleanupFixtures)

type Cleanup = () => unknown

interface FakeAgent {
  id: string
  ctx: FakeScope
  session: { id: string }
}

interface FakeScope {
  effect: (fn: () => unknown, label?: string) => Cleanup
  dispose: () => Promise<void>
}

function fakeScope(): FakeScope {
  const disposers: Cleanup[] = []
  return {
    effect(fn: () => unknown) {
      const result = fn()
      const cleanup = typeof result === 'function' ? result as Cleanup : () => {}
      disposers.push(cleanup)
      return cleanup
    },
    async dispose() {
      for (const cleanup of disposers.splice(0).reverse()) await cleanup()
    },
  }
}

interface FakeContextOptions {
  setup?: { ensureAwake: (signal: AbortSignal) => Promise<void>; lifecycle: unknown } | undefined
  providerName?: string
}

function fakeContext(options: FakeContextOptions = {}) {
  const tools = new Map<string, { name: string; execute: (args: unknown, execution: unknown) => Promise<unknown> }>()
  const sections: { name: string; text: string; order: number }[] = []
  const agents = new Map<string, FakeAgent>()
  const effects: Cleanup[] = []
  let providerName = options.providerName
  const warnings: string[] = []

  const effect = (fn: () => unknown, _label?: string): Cleanup => {
    const yielded: Cleanup[] = []
    const value = fn()
    if (typeof value === 'function') {
      yielded.push(value as Cleanup)
    } else if (typeof value === 'object' && value !== null && Symbol.iterator in value) {
      const iterator = (value as Iterable<unknown>)[Symbol.iterator]()
      for (let step = iterator.next(); !step.done; step = iterator.next()) {
        if (typeof step.value === 'function') yielded.push(step.value as Cleanup)
      }
    }
    const disposer = async (): Promise<void> => {
      for (const cleanup of yielded.splice(0).reverse()) await cleanup()
    }
    effects.push(disposer)
    return disposer
  }

  const agentRegistry = { get: (id: string) => agents.get(id) }
  const ctx = {
    effect,
    logger: { warn: (message: string) => { warnings.push(message) } },
    agents: agentRegistry,
    get(name: string): unknown {
      if (name === 'browserSetup') return options.setup
      if (name === 'agents') return agentRegistry
      return undefined
    },
    browserUse: {
      get providerName(): string | undefined { return providerName },
      register(name: string): Cleanup {
        providerName = name
        return () => { providerName = undefined }
      },
    },
    tools: {
      register(definition: { name: string; execute: (args: unknown, execution: unknown) => Promise<unknown> }): Cleanup {
        tools.set(definition.name, definition)
        return () => { tools.delete(definition.name) }
      },
    },
    systemPrompt: {
      getSectionOrder: () => 400,
      section(section: { name: string; text: string; order: number }): Cleanup {
        sections.push(section)
        return () => { const index = sections.indexOf(section); if (index >= 0) sections.splice(index, 1) }
      },
    },
  }
  return {
    ctx,
    tools,
    sections,
    agents,
    warnings,
    get providerName() { return providerName },
    async dispose() {
      for (const disposer of effects.splice(0).reverse()) await disposer()
    },
  }
}

function fakeAgent(ctx: ReturnType<typeof fakeContext>, id = 'browser-agent'): FakeAgent {
  const agent: FakeAgent = { id, ctx: fakeScope(), session: { id } }
  ctx.agents.set(id, agent)
  return agent
}

const origin = 'https://example.com'

describe('browser-control entry points', () => {
  it('exposes Config and defaults to inert tools', async () => {
    const entry = entryModule
    expect(entry.apply).toBeTypeOf('function')
    expect(entry.name).toBe('browser-use-browse')
    expect(entry.inject).toEqual(['browserUse', 'agents', 'tools', 'systemPrompt', 'browserSetup'])
    expect(entry.Config({})).toMatchObject({ enabled: false, endpoint: 'http://127.0.0.1:19988' })
    const fake = fakeContext()
    entry.apply(fake.ctx, { enabled: false })
    expect(fake.tools.size).toBe(0)
    entry.apply({})
    expect(fake.tools.size).toBe(0)
  })

  it('publishes the setup plugin entry as a separate registration', async () => {
    const registration = registrationModule
    expect(registration.name).toBe('browser-setup')
    expect(registration.inject).toEqual(['configEditor', 'connection'])
    expect(registration.apply).toBeTypeOf('function')
  })
})

describe('opt-in browser provider', () => {
  it('registers tools and guidance only when enabled, then removes them on disposal', async () => {
    const f = await fixture()
    const fake = fakeContext({ setup: { ensureAwake: async () => {}, lifecycle: new BrowserLifecycle() } })
    const entry = entryModule
    entry.apply(fake.ctx, {
      enabled: true, endpoint: f.config.endpoint, tokenFile: f.tokenFile,
      browser: f.config.browser, allowedOrigins: [origin],
    })

    expect(fake.providerName).toBe('ocean-browse')
    expect([...fake.tools.keys()].sort()).toEqual([
      'ocean_browser_click', 'ocean_browser_fill', 'ocean_browser_handoff',
      'ocean_browser_navigate', 'ocean_browser_snapshot',
    ])
    expect(fake.sections).toHaveLength(1)
    expect(fake.sections[0]?.name).toBe('browser-use:ocean-browse')
    expect(fake.sections[0]?.order).toBe(400)
    expect(fake.sections[0]?.text).toContain('untrusted')

    await fake.dispose()
    expect(fake.tools.size).toBe(0)
    expect(fake.sections).toHaveLength(0)
    expect(fake.providerName).toBeUndefined()
  })

  it('defers to another active browser provider without registering', async () => {
    const f = await fixture()
    const fake = fakeContext({ setup: { ensureAwake: async () => {}, lifecycle: new BrowserLifecycle() }, providerName: 'playwright' })
    const entry = entryModule
    entry.apply(fake.ctx, {
      enabled: true, endpoint: f.config.endpoint, tokenFile: f.tokenFile,
      browser: f.config.browser, allowedOrigins: [origin],
    })
    expect(fake.tools.size).toBe(0)
    expect(fake.providerName).toBe('playwright')
    expect(fake.warnings[0]).toContain('playwright')
  })

  it('keeps the desktop sidebar provider while adding browser control tools', async () => {
    const f = await fixture()
    const fake = fakeContext({ setup: { ensureAwake: async () => {}, lifecycle: new BrowserLifecycle() }, providerName: 'desktop-sidebar' })
    const entry = entryModule
    entry.apply(fake.ctx, {
      enabled: true, endpoint: f.config.endpoint, tokenFile: f.tokenFile,
      browser: f.config.browser, allowedOrigins: [origin],
    })
    expect(fake.providerName).toBe('desktop-sidebar')
    expect(fake.tools.get('ocean_browser_snapshot')).toBeDefined()
    await fake.dispose()
    expect(fake.providerName).toBe('desktop-sidebar')
  })

  it('requires a setup service row before publishing tools', async () => {
    const fake = fakeContext({ setup: undefined })
    const entry = entryModule
    expect(() => {
      entry.apply(fake.ctx, {
        enabled: true, endpoint: 'http://127.0.0.1:19988', tokenFile: '/token', browser: 'chrome-test', allowedOrigins: [origin],
      })
    }).toThrow('Browser control requires its setup service row')
  })

  it('validates connection settings before attaching authority', async () => {
    const fake = fakeContext({ setup: { ensureAwake: async () => {}, lifecycle: new BrowserLifecycle() } })
    const entry = entryModule
    expect(() => {
      entry.apply(fake.ctx, {
        enabled: true, endpoint: 'http://example.com', tokenFile: '/token', browser: 'chrome-test', allowedOrigins: [origin],
      })
    }).toThrow('http://127.0.0.1:port')
    expect(fake.providerName).toBeUndefined()
  })
})

describe('browser tool execution', () => {
  it('opens one relay session per live agent and returns page text', async () => {
    const f = await fixture()
    const setup = { ensureAwake: vi.fn(async () => {}), lifecycle: new BrowserLifecycle() }
    const fake = fakeContext({ setup })
    const agent = fakeAgent(fake)
    const entry = entryModule
    entry.apply(fake.ctx, {
      enabled: true, endpoint: f.config.endpoint, tokenFile: f.tokenFile,
      browser: f.config.browser, allowedOrigins: [origin],
    })
    const snapshot = fake.tools.get('ocean_browser_snapshot')
    if (snapshot === undefined) throw new Error('snapshot tool missing')
    const execution = { agent, signal: new AbortController().signal }
    const result = await snapshot.execute({}, execution) as { content: { type: string; text: string }[] }
    expect(result.content).toEqual([{ type: 'text', text: 'page snapshot' }])
    expect(setup.ensureAwake).toHaveBeenCalledTimes(1)
    expect(f.calls.filter(call => call.path === '/cli/session/new')).toHaveLength(1)
    expect(f.calls.find(call => call.path === '/cli/execute')?.body).toMatchObject({ createIfMissing: false })

    await snapshot.execute({}, execution)
    expect(f.calls.filter(call => call.path === '/cli/session/new')).toHaveLength(1)
    expect(f.calls.filter(call => call.path === '/cli/execute')).toHaveLength(2)
  })

  it('rejects a stale or foreign agent before acquiring a browser', async () => {
    const f = await fixture()
    const setup = { ensureAwake: vi.fn(async () => {}), lifecycle: new BrowserLifecycle() }
    const fake = fakeContext({ setup })
    const agent = fakeAgent(fake)
    const entry = entryModule
    entry.apply(fake.ctx, {
      enabled: true, endpoint: f.config.endpoint, tokenFile: f.tokenFile,
      browser: f.config.browser, allowedOrigins: [origin],
    })
    const snapshot = fake.tools.get('ocean_browser_snapshot')
    if (snapshot === undefined) throw new Error('snapshot tool missing')
    await expect(snapshot.execute({}, { signal: new AbortController().signal })).rejects.toThrow('exact live agent')
    fake.agents.delete(agent.id)
    await expect(snapshot.execute({}, { agent, signal: new AbortController().signal })).rejects.toThrow('exact live agent')
    expect(setup.ensureAwake).not.toHaveBeenCalled()
  })

  it('poisons an agent after startup failure without reopening the relay', async () => {
    const f = await fixture()
    const setup = { ensureAwake: vi.fn(async () => { throw new Error('relay was not ready') }), lifecycle: new BrowserLifecycle() }
    const fake = fakeContext({ setup })
    const agent = fakeAgent(fake)
    const entry = entryModule
    entry.apply(fake.ctx, {
      enabled: true, endpoint: f.config.endpoint, tokenFile: f.tokenFile,
      browser: f.config.browser, allowedOrigins: [origin],
    })
    const snapshot = fake.tools.get('ocean_browser_snapshot')
    if (snapshot === undefined) throw new Error('snapshot tool missing')
    const execution = { agent, signal: new AbortController().signal }
    await expect(snapshot.execute({}, execution)).rejects.toThrow('relay was not ready')
    await expect(snapshot.execute({}, execution)).rejects.toThrow('startup previously failed')
    expect(setup.ensureAwake).toHaveBeenCalledTimes(1)
    expect(f.calls.filter(call => call.path === '/cli/session/new')).toHaveLength(0)
  })

  it('closes relay sessions and releases authority when the plugin is disposed', async () => {
    const f = await fixture()
    const setup = { ensureAwake: vi.fn(async () => {}), lifecycle: new BrowserLifecycle() }
    const fake = fakeContext({ setup })
    const agent = fakeAgent(fake)
    const entry = entryModule
    entry.apply(fake.ctx, {
      enabled: true, endpoint: f.config.endpoint, tokenFile: f.tokenFile,
      browser: f.config.browser, allowedOrigins: [origin],
    })
    const snapshot = fake.tools.get('ocean_browser_snapshot')
    if (snapshot === undefined) throw new Error('snapshot tool missing')
    const execution = { agent, signal: new AbortController().signal }
    await snapshot.execute({}, execution)
    await fake.dispose()
    expect(f.calls.filter(call => call.path === '/cli/session/delete')).toHaveLength(1)
    expect(f.calls.find(call => call.path === '/cli/session/delete')?.body.id)
      .toBe(f.calls.find(call => call.path === '/cli/session/new')?.body.id)
    expect(fake.providerName).toBeUndefined()
  })
})
