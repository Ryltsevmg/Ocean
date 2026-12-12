import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import Include from '@deepseek-ai/cordis-plugin-include'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import AgentRegistry from '@ocean/ocean-agent'
import AgentLoop from '@ocean/ocean-agent-loop'
import LlmRuntime from '@ocean/ocean-llm'
import SessionStore, { SessionId } from '@ocean/ocean-session'
import type { SessionPersistence } from '@ocean/ocean-session-persistence'
import SessionProjectionRegistry from '@ocean/ocean-session-projection'
import SystemPrompt from '@ocean/ocean-system-prompt'
import * as NativeToolExecutor from '@ocean/ocean-tool-executor-native'
import Tools from '@ocean/ocean-tools'
import { expect, it, onTestFinished, vi } from 'vitest'
import * as JsonlPersistence from '../src/index.ts'
import { SessionWriteLease } from '../src/lease.ts'
import { JsonlSessionHandle } from '../src/storage.ts'

async function load(ctx: Context, root: string, compression: 'none' | 'zstd') {
  ctx.baseUrl = `${pathToFileURL(root).href}/`
  await ctx.plugin(Loader)
  Object.assign(ctx.loader.builtins, { include: Include, llm: LlmRuntime, sessions: SessionStore,
    projections: SessionProjectionRegistry, prompt: SystemPrompt, tools: Tools, executor: NativeToolExecutor,
    agents: AgentRegistry, persistence: JsonlPersistence, loop: AgentLoop })
  const file = join(root, 'cordis.yml')
  await writeFile(file, [
    ...['llm', 'sessions', 'projections', 'prompt', 'tools', 'executor', 'agents'].map(name => `- name: cordis:${name}`),
    '- name: cordis:persistence', '  id: writer', '  config:', `    root: ${JSON.stringify(join(root, 'sessions'))}`,
    `    compression: ${compression}`, '- name: cordis:loop', '  config: { agents: [] }', '',
  ].join('\n'))
  await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(file).href } })
  await ctx.loader.await()
  const entry = [...ctx.loader.entries()].find(candidate => candidate.options.id === 'writer')
  if (!entry?.fiber) throw new Error('JSONL Loader entry did not mount')
  return entry
}

async function readLog(provider: SessionPersistence, id: SessionId) {
  const reader = await provider.open(id, 'read')
  try { return (await reader.read()).events } finally { await reader.close() }
}

it.each(['none', 'zstd'] as const)('withdraws a held writer checkpoint when the Loader replaces JSONL (%s)', async (compression) => {
  const root = await mkdtemp(join(tmpdir(), 'ocean-checkpoint-loader-'))
  const ctx = new Context()
  const entered = Promise.withResolvers<undefined>()
  const release = Promise.withResolvers<undefined>()
  const closing = Promise.withResolvers<undefined>()
  const running: Promise<unknown>[] = []
  onTestFinished(() => { release.resolve(undefined) })
  try {
    const entry = await load(ctx, root, compression)
    const originalFiber = entry.fiber
    const provider = ctx.sessionPersistence
    const positive = await ctx.agents.create({ sessionId: SessionId('confirmed'), meta: { cwd: root } })
    try {
      const session = positive.agent.session
      const first = session.append('turn/start', { turn: 1 })
      const checkpoint = provider.checkpointWriter(session)
      const later = session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
      expect(await checkpoint).toEqual({ kind: 'confirmed', throughExclusive: first.seq + 1 })
      expect(later.seq).toBe(first.seq + 1)
      expect((await readLog(provider, session.id))[first.seq]).toEqual(first)
    } finally { await positive.dispose() }

    const id = SessionId('retiring')
    const active = await ctx.agents.create({ sessionId: id, meta: { cwd: root } })
    const session = active.agent.session
    const acquire = SessionWriteLease.acquire.bind(SessionWriteLease)
    vi.spyOn(SessionWriteLease, 'acquire').mockImplementation(async (dir, owner) => {
      if (owner === id) { entered.resolve(undefined); await release.promise }
      return acquire(dir, owner)
    })
    // oxlint-disable-next-line typescript/unbound-method -- Forward on the same real handle before observing closure.
    const close = JsonlSessionHandle.prototype.close
    vi.spyOn(JsonlSessionHandle.prototype, 'close').mockImplementation(function (this: JsonlSessionHandle) {
      const result = close.call(this)
      if (this.id === id && this.access === 'write') closing.resolve(undefined)
      return result
    })
    const first = session.append('turn/start', { turn: 1 })
    const end = session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    const checkpoint = provider.checkpointWriter(session)
    running.push(checkpoint)
    await Promise.race([entered.promise, checkpoint.then(() => { throw new Error('checkpoint settled before lease acquisition') })])
    const withdrawal = entry.update({ disabled: true })
    running.push(withdrawal)
    await Promise.race([closing.promise, withdrawal.then(() => { throw new Error('Loader withdrew before its writer closed') })])
    release.resolve(undefined)
    expect(await checkpoint).toEqual({ kind: 'unavailable' })
    await withdrawal
    await ctx.loader.await()
    expect(ctx.get('sessionPersistence')).toBeUndefined()
    expect(ctx.sessions.get(id)).toBeUndefined()
    await entry.update({ disabled: false })
    await ctx.loader.await()
    expect(entry.fiber).toBeDefined()
    expect(entry.fiber).not.toBe(originalFiber)
    const replacement = ctx.sessionPersistence
    expect(replacement.identity).not.toBe(provider.identity)
    expect(await provider.checkpointWriter(session)).toEqual({ kind: 'unavailable' })
    const stored = await readLog(replacement, id)
    expect(stored.slice(first.seq, end.seq + 1)).toEqual([first, end])
    const resumed = await ctx.agents.resume({ resumeSessionId: id })
    try {
      expect(resumed.agent.session).not.toBe(session)
      expect(await replacement.checkpointWriter(session)).toEqual({ kind: 'unavailable' })
      expect(await replacement.checkpointWriter(resumed.agent.session)).toEqual({
        kind: 'confirmed', throughExclusive: resumed.agent.session.seq,
      })
      expect(await ctx.sessions.flush(resumed.agent.session)).toBe(true)
    } finally { await resumed.dispose() }
  } finally {
    release.resolve(undefined)
    await Promise.allSettled(running)
    vi.restoreAllMocks()
    try { await ctx.fiber.dispose() } finally { await rm(root, { recursive: true, force: true }) }
  }
})
