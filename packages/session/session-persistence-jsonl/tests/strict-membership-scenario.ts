/** Source-runnable lifecycle checks; no assertion here requires a successful disk write. */
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import SessionStore, { SessionId } from '@ocean/ocean-session'
import SessionPersistence, { type SessionHandle } from '@ocean/ocean-session-persistence'
import * as Jsonl from '../src/index.ts'

/** Existing provider shape, with no strict capabilities or disk writes. */
class LegacyPersistence extends SessionPersistence {
  create(): Promise<SessionHandle> { throw new Error('unexpected writer acquisition') }
  open(): Promise<SessionHandle> { throw new Error('unexpected writer reopen') }
  async flush(): Promise<void> {}
  async stat(): Promise<undefined> { return undefined }
  async list(): Promise<[]> { return [] }
}

/** An ordinary flush listener never turns this fixture's legacy provider into an attesting writer. */
export async function legacyProviderScenario(): Promise<void> {
  const ctx = new Context()
  try {
    await ctx.plugin(SessionStore)
    await ctx.plugin(LegacyPersistence)
    let flushed = false
    ctx.on('session/flush', () => { flushed = true })
    const session = ctx.sessions.create(SessionId('legacy'))
    assert.equal(await ctx.sessions.flush(session), true)
    assert.equal(flushed, true)
    assert.deepEqual(await ctx.sessionPersistence.checkpointWriter(session), { kind: 'unavailable' })
  } finally { await ctx.fiber.dispose() }
}

/** Exercise denied and retired checkpoints against the public JSONL provider and real Session store. */
export async function strictMembershipScenario(): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), 'ocean-strict-membership-'))
  const ctx = new Context()
  try {
    await ctx.plugin(SessionStore)
    await ctx.plugin(Jsonl, { root, compression: 'none' })
    const provider = ctx.sessionPersistence
    const session = ctx.sessions.prepare(SessionId('membership-generation'))
    const writer = await provider.create(session.header, { checkpointSession: session })
    const lifetime = new AbortController()
    const detach = ctx.sessions.enter(session)
    try {
      provider.bindFreshWriter?.(session, writer, lifetime.signal)
      assert.deepEqual(await provider.checkpointWriter(session), { kind: 'unavailable' })
      ctx.sessions.announce(session)
      assert.deepEqual(await provider.checkpointWriter(session), { kind: 'unavailable' })
      provider.bindFreshWriter?.(session, writer, lifetime.signal)
      const pending = provider.checkpointWriter(session)
      lifetime.abort()
      provider.bindFreshWriter?.(session, writer, new AbortController().signal)
      assert.deepEqual(await pending, { kind: 'unavailable' })
      assert.deepEqual(await provider.checkpointWriter(session), { kind: 'unavailable' })
    } finally { detach(); await writer.close() }
    const replacement = ctx.sessions.create(session.id)
    assert.deepEqual(await provider.checkpointWriter(replacement), { kind: 'unavailable' })
    const ordinary = await provider.create(replacement.header)
    try {
      provider.bindFreshWriter?.(replacement, ordinary, new AbortController().signal)
      assert.deepEqual(await provider.checkpointWriter(replacement), { kind: 'unavailable' })
    } finally { await ordinary.close() }
  } finally {
    try { await ctx.fiber.dispose() } finally { await rm(root, { recursive: true, force: true }) }
  }
}
