import { describe, expect, it, vi } from 'vitest'
import { SessionResources, awaitOperation } from './sources.ts'

type Cleanup = () => unknown

function deferred<T>() {
  return Promise.withResolvers<T>()
}

function fakeAgent(registry: Map<string, unknown>, id = 'agent-one') {
  const cleanups: Cleanup[] = []
  const agent = {
    id,
    ctx: {
      effect(fn: () => unknown) {
        const cleanup = fn()
        if (typeof cleanup === 'function') cleanups.push(cleanup as Cleanup)
        return cleanup
      },
    },
  }
  registry.set(id, agent)
  return { agent, cleanups }
}

interface HarnessOptions {
  exclusive?: boolean
  open?: (agent: unknown, signal: AbortSignal) => Promise<{ value: unknown; close: () => unknown }>
}

function harness(options: HarnessOptions = {}) {
  const registry = new Map<string, unknown>()
  const warnings: string[] = []
  const ctx = {
    get(name: string) {
      if (name === 'agents') return { get: (id: string) => registry.get(id) }
      return undefined
    },
    logger: { warn: (message: string) => { warnings.push(message) } },
  }
  const close = vi.fn(async () => {})
  const opened = vi.fn(options.open ?? (async () => ({ value: 'client', close })))
  const resources = new SessionResources(ctx, { label: 'test', exclusive: options.exclusive === true, open: opened })
  return { resources, registry, warnings, opened, close }
}

describe('owner-owned operation waits', () => {
  it('resolves values and preserves execution failures', async () => {
    expect(await awaitOperation(Promise.resolve('value'), new AbortController().signal)).toBe('value')
    const error = new Error('execution failed')
    await expect(awaitOperation(Promise.reject(error), new AbortController().signal)).rejects.toBe(error)
    const plainRejection = Promise.resolve().then<never>(() => { throw 'plain failure' })
    await expect(awaitOperation(plainRejection, new AbortController().signal)).rejects.toMatchObject({ cause: 'plain failure' })
  })

  it('rejects only the caller wait on cancellation and removes its listener after settlement', async () => {
    const pending = deferred<string>()
    const controller = new AbortController()
    const reason = new Error('caller left')
    const wait = awaitOperation(pending.promise, controller.signal)
    controller.abort(reason)
    await expect(wait).rejects.toBe(reason)

    const wrapped = new AbortController()
    const waitWrapped = awaitOperation(Promise.resolve('late'), wrapped.signal)
    wrapped.abort('plain reason')
    await expect(waitWrapped).rejects.toMatchObject({ message: 'browser operation canceled', cause: 'plain reason' })
    pending.resolve('ignored')
  })
})

describe('session-owned resources', () => {
  it('acquires one resource per live agent and reuses it across operations', async () => {
    const h = harness()
    const { agent } = fakeAgent(h.registry)
    expect(h.resources.available(agent)).toBe(true)
    expect(await h.resources.get(agent)).toBe('client')
    expect(await h.resources.run(agent, new AbortController().signal, async (client: unknown, _signal: AbortSignal) => client)).toBe('client')
    expect(h.opened).toHaveBeenCalledTimes(1)
    expect(h.resources.entries.size).toBe(1)
    await h.resources.dispose()
    expect(h.close).toHaveBeenCalledTimes(1)
    expect(h.resources.available(agent)).toBe(false)
  })

  it('rejects non-live owners, exclusive second owners, and calls after disposal', async () => {
    const h = harness({ exclusive: true })
    const first = fakeAgent(h.registry, 'first').agent
    const second = fakeAgent(h.registry, 'second').agent
    expect(await h.resources.get(first)).toBe('client')
    expect(h.resources.available(second)).toBe(false)
    expect(() => h.resources.entry(second)).toThrow('attached browser is already reserved')
    h.registry.delete('first')
    expect(h.resources.available(first)).toBe(false)
    expect(() => h.resources.entry(first)).toThrow('Session is not a live browser owner')
    await h.resources.dispose()
    expect(() => h.resources.entry(first)).toThrow('Session is not a live browser owner')
  })

  it('removes a failed acquisition so a later operation can retry', async () => {
    let fail = true
    const h = harness({
      open: async () => {
        if (fail) throw new Error('relay unavailable')
        return { value: 'client', close: async () => {} }
      },
    })
    const { agent } = fakeAgent(h.registry)
    await expect(h.resources.get(agent)).rejects.toThrow('relay unavailable')
    expect(h.resources.entries.size).toBe(0)
    fail = false
    expect(await h.resources.get(agent)).toBe('client')
    await h.resources.dispose()
  })

  it('cancels only caller waits and serializes work per agent while other agents proceed', async () => {
    const gates: Record<string, ReturnType<typeof deferred<string>>> = { first: deferred(), second: deferred(), other: deferred() }
    const h = harness({ open: async (agent: unknown) => {
      const id = (agent as { id: string }).id
      return { value: id, close: async () => {} }
    } })
    const first = fakeAgent(h.registry, 'first').agent
    const other = fakeAgent(h.registry, 'other').agent
    const order: string[] = []
    const running = h.resources.run(first, new AbortController().signal, async () => {
      order.push('first-start')
      const value = await gates.first!.promise
      order.push('first-end')
      return value
    })
    const queued = h.resources.run(first, new AbortController().signal, async () => {
      order.push('second-start')
      const value = await gates.second!.promise
      order.push('second-end')
      return value
    })
    const independent = h.resources.run(other, new AbortController().signal, async () => {
      order.push('other-start')
      const value = await gates.other!.promise
      order.push('other-end')
      return value
    })
    await vi.waitFor(() => {
      expect(order).toContain('first-start')
      expect(order).toContain('other-start')
    })
    expect(order).not.toContain('second-start')
    gates.other!.resolve('other-value')
    const cancelled = new AbortController()
    const reason = new Error('queued caller left')
    const cancelledTask = h.resources.run(first, cancelled.signal, async () => {
      order.push('cancelled-start')
      return 'never'
    })
    cancelled.abort(reason)
    gates.first!.resolve('first-value')
    gates.second!.resolve('second-value')
    expect(await running).toBe('first-value')
    expect(await queued).toBe('second-value')
    expect(await independent).toBe('other-value')
    await expect(cancelledTask).rejects.toBe(reason)
    expect(order).not.toContain('cancelled-start')
    expect(order.indexOf('first-end')).toBeLessThan(order.indexOf('second-start'))
    await h.resources.dispose()
  })

  it('closes an entry when its owner cancels with a disposal reason and logs cleanup failure', async () => {
    const close = vi.fn(async () => { throw new Error('close failed') })
    const h = harness({ open: async () => ({ value: 'client', close }) })
    const { agent } = fakeAgent(h.registry)
    expect(await h.resources.get(agent)).toBe('client')
    const controller = new AbortController()
    const error = Object.assign(new Error('owner disposed'), { kind: 'disposed' })
    const pending = h.resources.run(agent, controller.signal, async () => 'never')
    controller.abort(error)
    await expect(pending).rejects.toBe(error)
    await vi.waitFor(() => { expect(h.warnings.length).toBeGreaterThan(0) })
    expect(h.warnings[0]).toContain('browser cleanup during Session cancellation failed')
    expect(close).toHaveBeenCalledTimes(1)
    expect(h.resources.available(agent)).toBe(false)
    await expect(h.resources.dispose()).rejects.toBeInstanceOf(AggregateError)
  })

  it('runs owner cleanup through the Agent scope and releases the entry', async () => {
    const h = harness()
    const { agent, cleanups } = fakeAgent(h.registry)
    expect(await h.resources.get(agent)).toBe('client')
    expect(cleanups).toHaveLength(1)
    await cleanups[0]!()
    expect(h.close).toHaveBeenCalledTimes(1)
    expect(h.resources.entries.size).toBe(0)
    expect(h.resources.available(agent)).toBe(false)
  })

  it('rejects disposal when a close fails and retains the entry', async () => {
    let fail = true
    const close = vi.fn(async () => { if (fail) throw new Error('close refused') })
    const h = harness({ open: async () => ({ value: 'client', close }) })
    const { agent } = fakeAgent(h.registry)
    await h.resources.get(agent)
    const disposal = h.resources.dispose()
    await expect(disposal).rejects.toBeInstanceOf(AggregateError)
    expect(h.resources.entries.size).toBe(1)
    fail = false
    await expect(h.resources.dispose()).rejects.toBeInstanceOf(AggregateError)
  })
})
