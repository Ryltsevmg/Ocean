import { describe, expect, it } from 'vitest'
import { BrowserLifecycle } from './sources.ts'

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void
  const promise = new Promise<void>((done) => { resolve = done })
  return { promise, resolve }
}

async function failureOf(run: Promise<unknown> | (() => unknown)): Promise<{ code?: string; message?: string }> {
  try {
    await (typeof run === 'function' ? run() : run)
  } catch (error: unknown) {
    return error as { code?: string; message?: string }
  }
  throw new Error('expected the operation to reject')
}

describe('stable browser authority barrier', () => {
  it('validates before drain and preserves the current generation on invalid input', async () => {
    const gate = new BrowserLifecycle()
    let closed = false
    const lease = gate.attach(async () => { closed = true })
    await expect(gate.reconfigure(() => { throw new Error('invalid') }, async () => {})).rejects.toThrow('invalid')
    expect(closed).toBe(false)
    await expect(gate.run(lease, async () => 1)).resolves.toBe(1)
    await gate.dispose()
  })

  it('waits for cleanup and operations, rejects stale closures, then allows a new generation', async () => {
    const gate = new BrowserLifecycle()
    const operation = deferred()
    const cleanup = deferred()
    const lease = gate.attach(() => cleanup.promise)
    const run = gate.run(lease, () => operation.promise)
    await Promise.resolve()
    let next = false
    const transition = gate.reconfigure(() => 'validated', async (value: unknown) => {
      expect(value).toBe('validated')
      gate.attach(async () => {})
      next = true
    })
    await Promise.resolve()
    expect(lease.signal.aborted).toBe(true)
    expect(() => gate.run(lease, async () => {})).toThrow('Stale browser authority')
    cleanup.resolve()
    await Promise.resolve()
    expect(next).toBe(false)
    operation.resolve()
    await run
    await transition
    expect(next).toBe(true)
    expect(() => gate.run(lease, async () => {})).toThrow('Stale')
    await gate.dispose()
  })

  it('retains a fail-closed latch after cleanup failure, including queued replacements', async () => {
    const gate = new BrowserLifecycle()
    gate.attach(async () => { throw new Error('uncertain cleanup') })
    let applied = false
    const first = gate.reconfigure(() => 1, async () => { applied = true })
    const queued = gate.reconfigure(() => 2, async () => { applied = true })
    expect((await failureOf(first)).code).toBe('BROWSE_AUTHORITY_BLOCKED')
    expect((await failureOf(queued)).code).toBe('BROWSE_AUTHORITY_BLOCKED')
    expect(applied).toBe(false)
    expect(() => gate.attach(async () => {})).toThrow('cleanup failed')
    expect((await failureOf(gate.dispose())).code).toBe('BROWSE_AUTHORITY_BLOCKED')
    expect(gate.blocked).toBe(true)
  })

  it('reports the underlying BrowseError when cleanup itself fails with a typed error', async () => {
    const gate = new BrowserLifecycle()
    gate.attach(async () => { throw Object.assign(new Error('already classified'), { code: 'BROWSE_RELAY_REJECTED' }) })
    const failure = await failureOf(gate.dispose())
    expect(failure.code).toBe('BROWSE_AUTHORITY_BLOCKED')
    expect(gate.blocked).toBe(true)
  })

  it('does not admit a staged generation and cleans it if persistence fails', async () => {
    const gate = new BrowserLifecycle()
    let closed = false
    await expect(gate.reconfigure(() => 1, async () => {
      const staged = gate.attach(async () => { closed = true })
      expect(() => gate.run(staged, async () => {})).toThrow()
      throw new Error('persist failed')
    })).rejects.toThrow('persist failed')
    expect(closed).toBe(true)
    expect(gate.blocked).toBe(true)
    expect(() => gate.attach(async () => {})).toThrow('cleanup failed')
    await expect(gate.dispose()).rejects.toThrow('cleanup failed')
  })

  it('release is idempotent across loader teardown and cannot close a successor', async () => {
    const gate = new BrowserLifecycle()
    let closes = 0
    const old = gate.attach(async () => { closes++ })
    await gate.reconfigure(() => 1, async () => {
      await gate.release(old)
      gate.attach(async () => { closes++ })
    })
    await gate.release(old)
    expect(closes).toBe(1)
    expect(gate.blocked).toBe(false)
    await gate.dispose()
    expect(closes).toBe(2)
  })

  it('disposal prevents admission immediately and prevents queued configuration from applying', async () => {
    const gate = new BrowserLifecycle()
    const lease = gate.attach(async () => {})
    let applied = false
    const pending = gate.reconfigure(() => 1, async () => { applied = true })
    const disposed = gate.dispose()
    expect(lease.signal.aborted).toBe(true)
    expect(() => gate.run(lease, async () => {})).toThrow('disposed')
    await expect(pending).rejects.toThrow('disposed')
    await disposed
    expect(applied).toBe(false)
  })

  it('starts blocked after an unconfirmed cleanup and refuses attachment', async () => {
    const gate = new BrowserLifecycle(true)
    expect(gate.blocked).toBe(true)
    expect(() => gate.attach(async () => {})).toThrow('cleanup failed')
    expect((await failureOf(gate.dispose())).code).toBe('BROWSE_AUTHORITY_BLOCKED')
  })

  it('refuses a second attachment while an owner exists and runs operations only under the exact lease', async () => {
    const gate = new BrowserLifecycle()
    const lease = gate.attach(async () => {})
    expect(() => gate.attach(async () => {})).toThrow('already owned')
    await expect(gate.release({ generation: lease.generation + 1, signal: lease.signal })).resolves.toBeUndefined()
    const result = await gate.run(lease, (signal: AbortSignal) => Promise.resolve(signal.aborted))
    expect(result).toBe(false)
    await gate.dispose()
  })
})
