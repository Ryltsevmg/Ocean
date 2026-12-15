import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { discoverRelays, listCandidatePorts, probeVersion, proveOwnership } from './sources.ts'
import { cleanupFixtures, fixture } from './fixture.ts'

const roots: string[] = []
afterEach(async () => {
  await cleanupFixtures()
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

async function registry(ports: number[], statePorts: number[] = []): Promise<{ dataRoot: string; stateRoot: string }> {
  const dataRoot = await mkdtemp(join(tmpdir(), 'ocean-browse-data-'))
  const stateRoot = await mkdtemp(join(tmpdir(), 'ocean-browse-state-'))
  roots.push(dataRoot, stateRoot)
  for (const port of ports) await mkdir(join(dataRoot, 'relays', String(port)), { recursive: true })
  for (const port of statePorts) await mkdir(join(stateRoot, 'relays', String(port)), { recursive: true })
  return { dataRoot, stateRoot }
}

function signal(): AbortSignal {
  return new AbortController().signal
}

function discoveryOptions(roots: { dataRoot: string; stateRoot: string }, tokenFile: string, extra: { port?: number } = {}) {
  return { ...roots, tokenFile, timeoutMs: 1_000, maxBytes: 10_000, signal: signal(), ...extra }
}

async function failureOf(run: Promise<unknown>): Promise<{ code?: string; message?: string } | Error> {
  try { await run } catch (error: unknown) { return error as { code?: string; message?: string } | Error }
  throw new Error('expected the operation to reject')
}

describe('relay registry enumeration', () => {
  it('lists numeric registry ports from both roots in ascending deduplicated order', async () => {
    const roots = await registry([19_988, 19_989], [19_988, 12_345])
    await mkdir(join(roots.dataRoot, 'relays', 'not-a-port'))
    await writeFile(join(roots.dataRoot, 'relays', '19_990'), 'not a directory')
    await mkdir(join(roots.dataRoot, 'relays', '0'))
    await mkdir(join(roots.dataRoot, 'relays', '65536'))
    expect(await listCandidatePorts(roots.dataRoot, roots.stateRoot)).toEqual([12_345, 19_988, 19_989])
  })

  it('treats missing or non-directory roots as empty and reports unreadable registries', async () => {
    const root = await mkdtemp(join(tmpdir(), 'ocean-browse-empty-'))
    roots.push(root)
    expect(await listCandidatePorts(root, join(root, 'missing'))).toEqual([])
    await writeFile(join(root, 'relays'), 'file root')
    expect(await listCandidatePorts(root, join(root, 'missing'))).toEqual([])

    const unreadable = await registry([])
    await mkdir(join(unreadable.dataRoot, 'relays'), { recursive: true })
    await chmod(join(unreadable.dataRoot, 'relays'), 0o000)
    try {
      expect(((await failureOf(listCandidatePorts(unreadable.dataRoot, unreadable.stateRoot))) as { code?: string }).code)
        .toBe('BROWSE_DISCOVERY_FAILED')
    } finally {
      await chmod(join(unreadable.dataRoot, 'relays'), 0o700)
    }
  })
})

describe('candidate version probes', () => {
  it('accepts a pinned manifest and skips dead processes', async () => {
    const live = await fixture({ pid: process.pid })
    expect(await probeVersion(live.port, 1_000, 10_000, signal())).toEqual({
      kind: 'relay', port: live.port, instanceId: 'test-relay',
    })
    const dead = await fixture({ pid: 2_147_483_647 })
    expect(await probeVersion(dead.port, 1_000, 10_000, signal())).toEqual({ kind: 'unreachable' })
  })

  it('collapses foreign, malformed, rejected and unreachable relays to unreachable', async () => {
    const wrongVersion = await fixture({ version: '0.0.17' })
    expect(await probeVersion(wrongVersion.port, 1_000, 10_000, signal())).toEqual({ kind: 'unreachable' })
    const malformed = await fixture({ versionRaw: '{bad' })
    expect(await probeVersion(malformed.port, 1_000, 10_000, signal())).toEqual({ kind: 'unreachable' })
    const oversized = await fixture({ versionBody: { version: '0.0.16', instanceId: 'x'.repeat(200) } })
    expect(await probeVersion(oversized.port, 1_000, 10, signal())).toEqual({ kind: 'unreachable' })
    const rejected = await fixture({ versionStatus: 500 })
    expect(await probeVersion(rejected.port, 1_000, 10_000, signal())).toEqual({ kind: 'unreachable' })
    const offline = await fixture()
    await offline.stop()
    expect(await probeVersion(offline.port, 1_000, 10_000, signal())).toEqual({ kind: 'unreachable' })
  })

  it('propagates caller cancellation during a slow version probe', async () => {
    const f = await fixture({ versionDelayMs: 200 })
    const controller = new AbortController()
    const stopped = new Error('stopped probe')
    setTimeout(() => { controller.abort(stopped) }, 30)
    expect(await failureOf(probeVersion(f.port, 1_000, 10_000, controller.signal))).toBe(stopped)
  })
})

describe('token-ownership proof', () => {
  it('proves ownership and reports the paired browsers', async () => {
    const f = await fixture({ pairingState: 'paired-offline', browsers: [{ id: 'chrome-test', connected: false }] })
    expect(await proveOwnership(f.port, f.tokenFile, 1_000, 10_000, signal())).toEqual({
      kind: 'proven', pairingState: 'paired-offline',
      browsers: [{ id: 'chrome-test', connected: false }],
    })
    const status = f.calls.find(call => call.path === '/extension/status')
    expect(status?.authorization).toBe(`Bearer ${'a'.repeat(43)}`)
  })

  it('classifies invalid tokens and unreachable or malformed relays', async () => {
    const invalid = await fixture()
    await rm(invalid.tokenFile)
    expect(await proveOwnership(invalid.port, invalid.tokenFile, 1_000, 10_000, signal())).toEqual({ kind: 'token-invalid' })

    const rejected = await fixture({ statusStatus: 500 })
    expect(await proveOwnership(rejected.port, rejected.tokenFile, 1_000, 10_000, signal())).toEqual({ kind: 'unreachable' })

    const malformed = await fixture({ statusRaw: '{bad' })
    expect(await proveOwnership(malformed.port, malformed.tokenFile, 1_000, 10_000, signal())).toEqual({ kind: 'unreachable' })

    const wrongShape = await fixture({ statusBody: { browsers: 'not-an-array' } })
    expect(await proveOwnership(wrongShape.port, wrongShape.tokenFile, 1_000, 10_000, signal())).toEqual({ kind: 'unreachable' })

    const delayed = await fixture({ statusDelayMs: 200 })
    expect(await proveOwnership(delayed.port, delayed.tokenFile, 100, 10_000, signal())).toEqual({ kind: 'unreachable' })

    const offline = await fixture()
    await offline.stop()
    expect(await proveOwnership(offline.port, offline.tokenFile, 1_000, 10_000, signal())).toEqual({ kind: 'unreachable' })
  })

  it('propagates caller cancellation', async () => {
    const f = await fixture({ statusDelayMs: 200 })
    const controller = new AbortController()
    const stopped = new Error('stopped proof')
    setTimeout(() => { controller.abort(stopped) }, 30)
    expect(await failureOf(proveOwnership(f.port, f.tokenFile, 1_000, 10_000, controller.signal))).toBe(stopped)
  })
})

describe('one discovery attempt', () => {
  it('reports no candidate when registries are empty or probes fail', async () => {
    const empty = await registry([])
    expect(await discoverRelays({ ...empty, tokenFile: '', timeoutMs: 1_000, maxBytes: 10_000, signal: signal() }))
      .toEqual({ state: 'not-found', candidates: [] })

    const wrong = await fixture({ version: '0.0.17' })
    const wrongRoots = await registry([wrong.port])
    expect(await discoverRelays({ ...wrongRoots, tokenFile: wrong.tokenFile, timeoutMs: 1_000, maxBytes: 10_000, signal: signal() }))
      .toEqual({ state: 'not-found', candidates: [] })
  })

  it('proves the single discovered relay without writing configuration', async () => {
    const f = await fixture({ pairingState: 'paired', browsers: [{ id: 'chrome-test', connected: true }] })
    const roots = await registry([f.port])
    const outcome = await discoverRelays({ ...roots, tokenFile: f.tokenFile, timeoutMs: 1_000, maxBytes: 10_000, signal: signal() })
    expect(outcome).toEqual({
      state: 'single', proof: 'proven', pairingState: 'paired',
      browsers: [{ id: 'chrome-test', connected: true }],
      selected: { kind: 'relay', port: f.port, instanceId: 'test-relay' }, candidates: [{ kind: 'relay', port: f.port, instanceId: 'test-relay' }],
    })
    expect(f.calls.some(call => call.path.startsWith('/cli/'))).toBe(false)
  })

  it('reports unset, invalid and unreachable token proofs', async () => {
    const f = await fixture()
    const roots = await registry([f.port])
    expect(await discoverRelays({ ...roots, tokenFile: '', timeoutMs: 1_000, maxBytes: 10_000, signal: signal() }))
      .toMatchObject({ state: 'single', proof: 'token-file-unset', selected: { port: f.port } })
    expect(await discoverRelays({ ...roots, tokenFile: join(rootPath(roots), 'missing-token'), timeoutMs: 1_000, maxBytes: 10_000, signal: signal() }))
      .toMatchObject({ state: 'single', proof: 'token-invalid' })

    const unreachable = await fixture({ statusStatus: 500 })
    const unreachableRoots = await registry([unreachable.port])
    expect(await discoverRelays(discoveryOptions(unreachableRoots, unreachable.tokenFile)))
      .toMatchObject({ state: 'single', proof: 'unreachable' })
  })

  it('reports ambiguous candidates and accepts only a discovered explicit selection', async () => {
    const first = await fixture({ instanceId: 'first' })
    const second = await fixture({ instanceId: 'second' })
    const ports = [first.port, second.port].sort((a, b) => a - b)
    const roots = await registry(ports)
    const ambiguous = await discoverRelays({ ...roots, tokenFile: first.tokenFile, timeoutMs: 1_000, maxBytes: 10_000, signal: signal() })
    expect(ambiguous.state).toBe('ambiguous')
    expect(ambiguous.candidates.map((candidate: { port: number }) => candidate.port)).toEqual(ports)

    const selected = await discoverRelays(discoveryOptions(roots, first.tokenFile, { port: first.port }))
    expect(selected).toMatchObject({ state: 'single', selected: { port: first.port, instanceId: 'first' } })
    const unknown = await discoverRelays(discoveryOptions(roots, first.tokenFile, { port: 1 }))
    expect(unknown).toEqual({ state: 'selection-unknown', candidates: ambiguous.candidates })
  })
})

function rootPath(roots: { dataRoot: string }): string {
  return roots.dataRoot
}
