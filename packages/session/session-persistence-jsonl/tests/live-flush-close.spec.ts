/** A live durability checkpoint joins a closing writer without hiding its close failure. */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import SessionStore, { SessionId, SessionLogOffset, type Session, type SessionEvent } from '@ocean/ocean-session'
import type { SessionHandle } from '@ocean/ocean-session-persistence'
import { expect, it, onTestFinished, vi } from 'vitest'
import * as JsonlSessionPersistence from '../src/index.ts'
import { SessionWriteLease } from '../src/lease.ts'
import { legacyProviderScenario, strictMembershipScenario } from './strict-membership-scenario.ts'

it('persists a buffered captured prefix and confirms position zero on an empty log', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ocean-buffered-checkpoint-'))
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose(); await rm(root, { recursive: true, force: true }) })
  await ctx.plugin(SessionStore)
  await ctx.plugin(JsonlSessionPersistence, { root, compression: 'none' })
  const provider = ctx.sessionPersistence
  const session = ctx.sessions.prepare(SessionId('buffered-checkpoint'))
  const handle = await provider.create(session.header, { checkpointSession: session })
  ctx.effect(() => ctx.sessions.enter(session))
  ctx.sessions.announce(session)
  const lifetime = new AbortController()
  provider.bindFreshWriter?.(session, handle, lifetime.signal)
  // An empty captured prefix materializes the log and confirms position zero.
  expect(await provider.checkpointWriter(session)).toEqual({ kind: 'confirmed', throughExclusive: SessionLogOffset(0) })
  // One buffered event: the checkpoint persists exactly the captured prefix itself.
  const only = session.append('turn/start', { turn: 1 })
  expect(await provider.checkpointWriter(session)).toEqual({ kind: 'confirmed', throughExclusive: session.seq })
  const reader = await provider.open(session.id, 'read')
  const stored = (await reader.read()).events
  try { expect(stored.find(event => event.seq === only.seq)).toEqual(only) } finally { await reader.close() }
  await handle.close()
})

it('poisons confirmation when events bypass the bound writer ownership', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ocean-poisoned-checkpoint-'))
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose(); await rm(root, { recursive: true, force: true }) })
  await ctx.plugin(SessionStore)
  await ctx.plugin(JsonlSessionPersistence, { root, compression: 'none' })
  const provider = ctx.sessionPersistence
  const session = ctx.sessions.prepare(SessionId('poisoned-checkpoint'))
  const handle = await provider.create(session.header, { checkpointSession: session })
  ctx.effect(() => ctx.sessions.enter(session))
  ctx.sessions.announce(session)
  const lifetime = new AbortController()
  provider.bindFreshWriter?.(session, handle, lifetime.signal)
  const only = session.append('turn/start', { turn: 1 })
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  // The prefix persists through the ordinary batching deadline first.
  expect(await provider.checkpointWriter(session)).toEqual({ kind: 'confirmed', throughExclusive: session.seq })
  // A direct append carrying events another Session committed trips the ownership guard.
  const foreign = ctx.sessions.prepare(SessionId('poisoned-foreign'))
  ctx.sessions.enter(foreign)
  ctx.sessions.announce(foreign)
  foreign.append('turn/start', { turn: 1 })
  const forged = foreign.snapshotEvents().at(-1)
  if (forged === undefined) throw new Error('the foreign Session has no committed event')
  await expect(handle.append([forged])).rejects.toThrow('append seq mismatch')
  expect((await provider.checkpointWriter(session)).kind).toBe('unconfirmed')
  // A live event from another Session poisons confirmation the same way.
  const live = handle as SessionHandle & {
    enqueueLive(event: SessionEvent, report: (error: unknown) => void, source?: Session): void
  }
  live.enqueueLive(only, () => {}, foreign)
  expect((await provider.checkpointWriter(session)).kind).toBe('unconfirmed')
  // The poisoned buffered clone surfaces loudly at the next flush retry.
  await expect(ctx.sessions.flush(session)).rejects.toThrow('append seq mismatch')
  expect((await provider.checkpointWriter(session)).kind).toBe('unconfirmed')
  // The poisoned buffered clone surfaces at close: the writer retires unconfirmed.
  await handle.close().catch(() => {})
})

it('leaves ordinary legacy providers usable without confirming a writer', legacyProviderScenario)

it('rejects pending, revoked, rebound and ordinary writer generations', strictMembershipScenario)

it.each(['later append', 'provider replacement'] as const)('holds a real checkpoint across %s', async (race) => {
  const root = await mkdtemp(join(tmpdir(), 'ocean-strict-lifecycle-'))
  const ctx = new Context()
  const entered = Promise.withResolvers<undefined>()
  const release = Promise.withResolvers<undefined>()
  const tasks: Promise<unknown>[] = []
  onTestFinished(async () => {
    release.resolve(undefined)
    try { await Promise.allSettled(tasks) } finally {
      vi.restoreAllMocks()
      try { await ctx.fiber.dispose() } finally { await rm(root, { recursive: true, force: true }) }
    }
  })
  await ctx.plugin(SessionStore)
  const mount = () => ctx.plugin(JsonlSessionPersistence, { root, compression: 'none' })
  const fiber = await mount()
  const provider = ctx.sessionPersistence
  const session = ctx.sessions.prepare(SessionId('strict-lifecycle'))
  const handle = await provider.create(session.header, { checkpointSession: session })
  ctx.effect(() => ctx.sessions.enter(session))
  ctx.sessions.announce(session)
  const lifetime = new AbortController()
  provider.bindFreshWriter?.(session, handle, lifetime.signal)
  const acquire = SessionWriteLease.acquire.bind(SessionWriteLease)
  vi.spyOn(SessionWriteLease, 'acquire').mockImplementationOnce(async (dir, id) => {
    entered.resolve(undefined)
    await release.promise
    return acquire(dir, id)
  })
  ctx.on('session/event', (current) => { tasks.push(provider.checkpointWriter(current)) })
  const first = session.append('turn/start', { turn: 1 })
  const pending = provider.checkpointWriter(session)
  tasks.push(pending)
  await entered.promise
  expect(await tasks[0]).toEqual({ kind: 'unavailable' })
  if (race === 'later append') {
    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    release.resolve(undefined)
    expect(await pending).toEqual({ kind: 'confirmed', throughExclusive: first.seq + 1 })
    const reader = await provider.open(session.id, 'read')
    try { expect((await reader.read()).events[first.seq]).toEqual(first) } finally { await reader.close() }
    expect(await provider.checkpointWriter(session)).toEqual({ kind: 'confirmed', throughExclusive: session.seq })
  } else {
    const closing = Promise.withResolvers<undefined>()
    const close = handle.close.bind(handle)
    vi.spyOn(handle, 'close').mockImplementationOnce(() => {
      const result = close()
      closing.resolve(undefined)
      return result
    })
    const disposing = Promise.resolve(fiber.dispose())
    tasks.push(disposing)
    await closing.promise
    release.resolve(undefined)
    expect((await pending).kind).not.toBe('confirmed')
    await disposing
    await mount()
    const next = ctx.sessionPersistence
    expect(next.identity).not.toBe(provider.identity)
    expect(await provider.checkpointWriter(session)).toEqual({ kind: 'unavailable' })
    const reopened = await next.open(session.id, 'write')
    try {
      next.bindFreshWriter?.(session, reopened, lifetime.signal)
      expect(await next.checkpointWriter(session)).toEqual({ kind: 'unavailable' })
      expect(await ctx.sessions.flush(session)).toBe(true)
    } finally { await reopened.close() }
  }
})

it('retires strict confirmation after a failed timer drain despite successful ordinary retry', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ocean-strict-drain-'))
  const ctx = new Context()
  onTestFinished(async () => {
    try { await ctx.fiber.dispose() } finally { await rm(root, { recursive: true, force: true }) }
  })
  await ctx.plugin(SessionStore)
  await ctx.plugin(JsonlSessionPersistence, { root, compression: 'none' })
  const session = ctx.sessions.prepare(SessionId('background-failure'))
  const writer = await ctx.sessionPersistence.create(session.header, { checkpointSession: session })
  ctx.effect(() => ctx.sessions.enter(session))
  ctx.sessions.announce(session)
  ctx.sessionPersistence.bindFreshWriter?.(session, writer, new AbortController().signal)
  const warned = Promise.withResolvers<undefined>()
  const warning = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => { warned.resolve(undefined) })
  const error = new Error('injected writer reservation failure')
  const lease = vi.spyOn(SessionWriteLease, 'acquire').mockRejectedValueOnce(error)
  try {
    session.append('turn/start', { turn: 1 })
    await warned.promise
    expect(lease).toHaveBeenCalledOnce()
    expect(await ctx.sessions.flush(session)).toBe(true)
    expect(await ctx.sessionPersistence.checkpointWriter(session)).toEqual({ kind: 'unconfirmed', cause: error })
  } finally {
    lease.mockRestore()
    warning.mockRestore()
    await writer.close()
  }
})

it.each([false, true])('waits for a closing writer and preserves its result (release fails: %s)', async (fails) => {
  const root = await mkdtemp(join(tmpdir(), 'ocean-live-flush-close-'))
  const ctx = new Context()
  onTestFinished(async () => {
    await ctx.fiber.dispose()
    await rm(root, { recursive: true, force: true })
  })
  await ctx.plugin(SessionStore)
  await ctx.plugin(JsonlSessionPersistence, { root, compression: 'none' })
  const session = ctx.sessions.create(SessionId('closing-writer'))
  const handle = await ctx.sessionPersistence.create(session.header)
  session.append('turn/start', { turn: 1 })
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  await ctx.sessions.flush(session)

  const release = Promise.withResolvers<undefined>()
  const failure = Object.assign(new Error('write-lock release failed'), { code: 'EIO' })
  // oxlint-disable-next-line typescript/unbound-method -- The wrapper restores the original lease receiver with call.
  const originalRelease = SessionWriteLease.prototype.release
  const releaseSpy = vi.spyOn(SessionWriteLease.prototype, 'release').mockImplementationOnce(async function (this: SessionWriteLease) {
    await release.promise
    await originalRelease.call(this)
    if (fails) throw failure
  })
  const originalClose = handle.close.bind(handle)
  const closeSpy = vi.spyOn(handle, 'close')
  const closing = originalClose().then(() => undefined, (error: unknown) => error)
  let settled = false
  let flushing: Promise<unknown> | undefined
  try {
    await vi.waitFor(() => { expect(releaseSpy).toHaveBeenCalledOnce() })
    flushing = ctx.sessions.flush(session).then(
      (value) => { settled = true; return value },
      (error: unknown) => { settled = true; return error },
    )
    await vi.waitFor(() => { expect(closeSpy).toHaveBeenCalledOnce() })
    expect(settled).toBe(false)
    release.resolve(undefined)
    expect(await closing).toBe(fails ? failure : undefined)
    expect(await flushing).toBe(fails ? failure : true)
    const reader = await ctx.sessionPersistence.open(session.id, 'read')
    try {
      expect((await reader.read()).events).toEqual(session.snapshotEvents())
    } finally {
      await reader.close()
    }
  } finally {
    release.resolve(undefined)
    await Promise.all([closing, flushing])
    closeSpy.mockRestore()
    releaseSpy.mockRestore()
  }
})
