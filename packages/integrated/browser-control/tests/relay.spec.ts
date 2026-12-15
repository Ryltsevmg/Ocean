import { chmod, mkdir, symlink, unlink, writeFile } from 'node:fs/promises'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'
import { boundedJson, isRelayVersion, openBrowse, probeBrowse, token } from './sources.ts'
import { cleanupFixtures, fixture } from './fixture.ts'

afterEach(cleanupFixtures)

async function failureOf(run: Promise<unknown>): Promise<{ code?: string; message?: string }> {
  try { await run } catch (error: unknown) { return error as { code?: string; message?: string } }
  throw new Error('expected the operation to reject')
}

function signal(): AbortSignal {
  return new AbortController().signal
}

describe('relay token files', () => {
  it('reads an exact 43-character private base64url token', async () => {
    const f = await fixture()
    expect(await token(f.tokenFile)).toBe('a'.repeat(43))
  })

  it('rejects missing, symlinked, shared, oversized, malformed and non-file tokens', async () => {
    for (const mode of ['missing', 'symlink', 'permissions', 'large', 'malformed', 'directory', 'fifo'] as const) {
      const f = await fixture()
      if (mode === 'missing') await unlink(f.tokenFile)
      if (mode === 'symlink') { await unlink(f.tokenFile); await symlink('/not-a-token', f.tokenFile) }
      if (mode === 'permissions') await chmod(f.tokenFile, 0o644)
      if (mode === 'large') await writeFile(f.tokenFile, 'x'.repeat(65))
      if (mode === 'malformed') await writeFile(f.tokenFile, 'short')
      if (mode === 'directory') { await unlink(f.tokenFile); await mkdir(f.tokenFile) }
      if (mode === 'fifo') {
        await unlink(f.tokenFile)
        await promisify(execFile)('mkfifo', [f.tokenFile])
      }
      const failure = await failureOf(token(f.tokenFile))
      expect(failure.code).toBe('BROWSE_TOKEN_INVALID')
    }
  })
})

describe('relay protocol helpers', () => {
  it('validates the pinned version document shape', () => {
    expect(isRelayVersion({ version: '0.0.16', instanceId: 'relay' })).toBe(true)
    for (const value of [null, undefined, [], 'relay', {}, { version: '0.0.15', instanceId: 'relay' },
      { version: '0.0.16' }, { version: '0.0.16', instanceId: '' }, { version: 16, instanceId: 'relay' }]) {
      expect(isRelayVersion(value)).toBe(false)
    }
  })

  it('reads bounded JSON and treats malformed or overlarge bodies as unknown', async () => {
    expect(await boundedJson(new Response('{"ok":true}'), 100)).toEqual({ ok: true })
    expect(await boundedJson(new Response('{"ok":true}'), 4)).toBeUndefined()
    expect(await boundedJson(new Response('{malformed'), 100)).toBeUndefined()
    expect(await boundedJson(new Response(null, { status: 204 }), 100)).toBeUndefined()
    expect(await boundedJson(new Response(new ReadableStream({ start(controller) { controller.close() } })), 100)).toBeUndefined()
  })
})

describe('probe and session relay calls', () => {
  it('probes version and extension status without creating a session', async () => {
    const f = await fixture({ pairingState: 'paired-offline', browsers: [{ id: 'chrome-test', connected: false }, { id: 'other', connected: true }] })
    const observed = await probeBrowse(f.config, signal())
    expect(observed).toMatchObject({
      instanceId: 'test-relay', pairingState: 'paired-offline',
      browsers: [{ id: 'chrome-test', connected: false }, { id: 'other', connected: true }],
    })
    expect(f.calls.map(call => call.path)).toEqual(['/version', '/extension/status'])
    expect(f.calls.every(call => call.authorization === `Bearer ${'a'.repeat(43)}`)).toBe(true)
  })

  it('classifies version mismatch, rejected responses, malformed status and unreachable relays', async () => {
    const wrongVersion = await fixture({ version: '0.0.17' })
    expect((await failureOf(probeBrowse(wrongVersion.config, signal()))).code).toBe('BROWSE_RELAY_VERSION_MISMATCH')

    const rejectedVersion = await fixture({ versionStatus: 500 })
    expect((await failureOf(probeBrowse(rejectedVersion.config, signal()))).code).toBe('BROWSE_RELAY_REJECTED')

    const malformedVersion = await fixture({ versionRaw: '{bad' })
    expect((await failureOf(probeBrowse(malformedVersion.config, signal()))).code).toBe('BROWSE_RELAY_VERSION_MISMATCH')

    const malformedStatus = await fixture({ statusBody: { browsers: 'nope' } })
    expect((await failureOf(probeBrowse(malformedStatus.config, signal()))).code).toBe('BROWSE_RELAY_VERSION_MISMATCH')

    const rejectedStatus = await fixture({ statusStatus: 500 })
    expect((await failureOf(probeBrowse(rejectedStatus.config, signal()))).code).toBe('BROWSE_RELAY_UNREACHABLE')

    const offline = await fixture()
    await offline.stop()
    expect((await failureOf(probeBrowse(offline.config, signal()))).code).toBe('BROWSE_RELAY_UNREACHABLE')
  })

  it('honors caller cancellation while probing', async () => {
    const probing = await fixture({ versionDelayMs: 200 })
    const controller = new AbortController()
    const stopped = new Error('stopped by caller')
    setTimeout(() => { controller.abort(stopped) }, 30)
    expect(await failureOf(probeBrowse(probing.config, controller.signal))).toBe(stopped)

    const status = await fixture({ statusDelayMs: 200 })
    const statusController = new AbortController()
    setTimeout(() => { statusController.abort(new Error('stopped later')) }, 30)
    expect((await failureOf(probeBrowse(status.config, statusController.signal))).code).toBe('BROWSE_RELAY_UNREACHABLE')
  })

  it('opens independent sessions and executes only with the owned session id', async () => {
    const f = await fixture({ browsers: [{ id: 'chrome-test', connected: true }] })
    const a = await openBrowse(f.config, signal())
    const b = await openBrowse(f.config, signal())
    const created = f.calls.filter(call => call.path === '/cli/session/new')
    const ids = created.map(call => call.body.id)
    expect(ids).toHaveLength(2)
    expect(ids[0]).not.toBe(ids[1])
    expect(created[0]?.authorization).toBe(`Bearer ${'a'.repeat(43)}`)
    expect(await a.execute('navigate', { url: 'https://example.com' }, signal())).toBe('page snapshot')
    const execute = f.calls.find(call => call.path === '/cli/execute')
    expect(execute?.body).toMatchObject({ sessionId: ids[0], createIfMissing: false })
    await a.close()
    await b.close()
    const deleted = f.calls.filter(call => call.path === '/cli/session/delete').map(call => call.body.id)
    expect(deleted).toEqual(ids)
  })

  it('rejects an incompatible relay before creating a session', async () => {
    const f = await fixture({ version: '0.0.17' })
    const failure = await failureOf(openBrowse(f.config, signal()))
    expect(failure.code).toBe('BROWSE_RELAY_VERSION_MISMATCH')
    expect(f.calls.map(call => call.path)).toEqual(['/version'])
  })

  it('rejects a create response that does not confirm the requested configuration', async () => {
    const browser = await fixture({ newSession: (body: Record<string, unknown>) => ({ session: { id: body.id, browser: 'other', allowedOrigins: ['https://example.com'] } }) })
    expect((await failureOf(openBrowse(browser.config, signal()))).code).toBe('BROWSE_SESSION_CONFIRMATION_FAILED')
    const id = await fixture({ newSession: (body: Record<string, unknown>) => ({ session: { id: `${String(body.id)}-foreign`, browser: 'chrome-test', allowedOrigins: ['https://example.com'] } }) })
    expect((await failureOf(openBrowse(id.config, signal()))).code).toBe('BROWSE_SESSION_CONFIRMATION_FAILED')
    const origins = await fixture({ newSession: (body: Record<string, unknown>) => ({ session: { id: body.id, browser: 'chrome-test', allowedOrigins: ['https://evil.test'] } }) })
    expect((await failureOf(openBrowse(origins.config, signal()))).code).toBe('BROWSE_SESSION_CONFIRMATION_FAILED')
  })

  it('refuses oversized results and poisons an uncertain session without retrying', async () => {
    const f = await fixture({ oversized: true })
    const client = await openBrowse(f.config, signal())
    expect((await failureOf(client.execute('snapshot', {}, signal()))).code).toBe('BROWSE_RELAY_UNREACHABLE')
    expect((await failureOf(client.execute('snapshot', {}, signal()))).code).toBe('BROWSE_SESSION_POISONED')
    expect(f.calls.filter(call => call.path === '/cli/execute')).toHaveLength(1)
    await client.close()
  })

  it('rejects a result carrying another session id', async () => {
    const f = await fixture({ wrongSession: true })
    const client = await openBrowse(f.config, signal())
    expect((await failureOf(client.execute('snapshot', {}, signal()))).code).toBe('BROWSE_SESSION_CHANGED')
    expect((await failureOf(client.execute('snapshot', {}, signal()))).code).toBe('BROWSE_SESSION_POISONED')
    await client.close()
  })

  it('preserves warnings and challenge outcomes in the model result', async () => {
    const f = await fixture({ warnings: true })
    const client = await openBrowse(f.config, signal())
    const result: unknown = await client.execute('snapshot', {}, signal())
    expect(result).toContain('Navigation blocked')
    expect(result).toContain('captcha')
    await client.close()
  })

  it('allows a human handoff beyond the ordinary action timeout', async () => {
    const f = await fixture({ delayMs: 180 })
    f.config.timeoutMs = 100
    const client = await openBrowse(f.config, signal())
    expect(await client.execute('handoff', { message: 'Complete sign-in.' }, signal())).toBe('page snapshot')
    await client.close()
  })

  it('cancellation poisons execution and never retries the uncertain action', async () => {
    const f = await fixture({ delayMs: 180 })
    const client = await openBrowse(f.config, signal())
    const controller = new AbortController()
    const pending = client.execute('snapshot', {}, controller.signal)
    const timer = setTimeout(() => { controller.abort(new Error('caller cancelled')) }, 50)
    try {
      expect((await failureOf(pending)).code).toBeDefined()
    } finally { clearTimeout(timer) }
    expect((await failureOf(client.execute('snapshot', {}, signal()))).code).toBe('BROWSE_SESSION_POISONED')
    expect(f.calls.filter(call => call.path === '/cli/execute')).toHaveLength(1)
    await client.close()
  })

  it('reports bounded diagnostics on failed actions and accepts confirmed absence on close', async () => {
    const f = await fixture({ warnings: true, actionError: true, alreadyAbsent: true })
    const client = await openBrowse(f.config, signal())
    const failure = await failureOf(client.execute('snapshot', {}, signal()))
    expect(failure.code).toBe('BROWSE_ACTION_FAILED')
    expect(failure.message).toContain('Navigation blocked')
    expect(failure.message).not.toContain('a'.repeat(43))
    await client.close()
  })

  it('reports cleanup failure when a failed startup cannot delete its session', async () => {
    const f = await fixture({ failNew: true, failDelete: true })
    const failure = await failureOf(openBrowse(f.config, signal()))
    expect(failure.code).toBe('BROWSE_CLEANUP_FAILED')
    expect(f.calls.map(call => call.path)).toEqual(['/version', '/cli/session/new', '/version', '/cli/session/delete'])
  })

  it('rejects execution before contacting the relay when the caller signal is already aborted', async () => {
    const f = await fixture()
    const client = await openBrowse(f.config, signal())
    expect((await failureOf(client.execute('snapshot', {}, AbortSignal.abort(new Error('stopped'))))).message).toBe('stopped')
    expect(f.calls.filter(call => call.path === '/cli/execute')).toHaveLength(0)
    await client.close()
  })

  it('closes idempotently and shares one cleanup request', async () => {
    const f = await fixture()
    const client = await openBrowse(f.config, signal())
    await Promise.all([client.close(), client.close()])
    await client.close()
    expect(f.calls.filter(call => call.path === '/cli/session/delete')).toHaveLength(1)
  })
})
