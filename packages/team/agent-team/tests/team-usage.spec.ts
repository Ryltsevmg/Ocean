/** Recovery, fork isolation, partial usage and parallel turn accounting. */
import { Context } from '@deepseek-ai/cordis'
import { CompactionId } from '@ocean/ocean-compaction'
import { createAssistantMessage } from '@ocean/ocean-llm'
import type { TokenUsage } from '@ocean/ocean-llm/types'
import SessionStore, { SessionId, SessionLogOffset, SessionSeq } from '@ocean/ocean-session'
import SessionProjectionRegistry from '@ocean/ocean-session-projection'
import { expect, it, onTestFinished } from 'vitest'
import { summarizeTeamUsage, teamUsageDefinition, type TeamUsage } from '../src/team-usage.ts'

async function harness() {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjectionRegistry)
  const registry = ctx.sessionProjections
  const usage = await registry.register(teamUsageDefinition)
  const session = ctx.sessions.create()
  return { registry, session, read: () => usage.stateOf(session).usage }
}

const zero = { inputTokens: 0, outputTokens: 0, totalTokens: 0 }
const stream = (...samples: TokenUsage[]) => samples.map(usage => ({
  type: 'chunk' as const, time: 1, chunk: { type: 'usage' as const, usage },
}))

it('recovers attempts and the final message once from a checkpoint plus suffix or full replay', async () => {
  const { registry, session, read } = await harness()
  const prefix = [
    session.append('turn/start', { turn: 1 }),
    session.append('step/start', { turn: 1, step: 1 }),
    session.append('assistant/attempt', { turn: 1, step: 1, stream: stream(zero, {
      inputTokens: 1, outputTokens: 3, cacheReadTokens: 4, cacheWriteTokens: 2, reasoningTokens: 2,
    }) }),
  ]
  const rows = registry.checkpoint(session)
  const suffix = [
    session.append('assistant/message', {
      turn: 1, step: 1, stream: stream(zero), usage: { inputTokens: 1, outputTokens: 1, totalTokens: 8 },
      message: createAssistantMessage({ content: [{ type: 'text', text: 'reply' }], source: { provider: 'mock', model: 'mock' } }),
      interrupted: true,
    }, { surfaceOp: 'append' }),
    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } }),
  ]
  const full = [...prefix, ...suffix]
  expect(read()).toMatchObject({ requests: 2, knownTokens: 18, unknownRequests: 0 })
  for (const checkpoint of [{}, rows, { teamUsage: { ...rows.teamUsage!, ver: 0 } }]) {
    const offset = registry.restoreFloor(checkpoint)!
    const restored = registry.restore(checkpoint, full.slice(offset), offset, session.header, SessionLogOffset(0))
    expect(teamUsageDefinition.stateSchema.parse(restored.checkpoint.teamUsage!.val).usage).toEqual(read())
  }
  const fork = registry.restore({}, full, SessionLogOffset(0), session.header, SessionLogOffset(prefix.length))
  expect(teamUsageDefinition.stateSchema.parse(fork.checkpoint.teamUsage!.val).usage)
    .toMatchObject({ requests: 1, knownTokens: 8, interrupted: true })
})

it('separates an explicit zero from unknown, inconsistent and overflowing totals', async () => {
  const { session, read } = await harness()
  session.append('turn/start', { turn: 1 })
  session.append('assistant/attempt', { turn: 1, step: 1, stream: stream(zero) })
  expect(read()).toMatchObject({ knownTokens: 0, requests: 1, unknownRequests: 0 })
  for (const samples of [
    [], [{ inputTokens: 1, outputTokens: 0 }], [{ ...zero, reasoningTokens: 1 }],
    [{ ...zero, outputTokens: 1 }], [{ ...zero, cacheReadTokens: 1, cacheWriteTokens: 0, totalTokens: 2 }],
    [{ inputTokens: Number.MAX_SAFE_INTEGER, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 }],
  ]) {
    session.append('assistant/attempt', { turn: 1, step: 1, stream: stream(...samples) })
  }
  expect(read()).toMatchObject({ knownTokens: 0, requests: 7, unknownRequests: 6 })
  session.append('turn/start', { turn: 2 })
  expect(read().interrupted).toBe(true)
  session.append('turn/end', { turn: 2, reason: { kind: 'interrupted' } })
})

it('separates wall and cumulative turn time and never charges a stopped member for host downtime', async () => {
  const { read } = await harness()
  const lead: TeamUsage = { ...read(), requests: 1, knownTokens: 15, firstAt: 10, lastAt: 100, activeMs: 60 }
  const worker = { ...lead, firstAt: 20, lastAt: 80, openAt: 20, activeMs: 0 }
  const child = { ...worker, openAt: 50, firstAt: 50, unknownRequests: 1, knownTokens: 0 }
  const root = { id: SessionId('lead'), usage: lead, running: false }
  expect(summarizeTeamUsage([root], 120)).toMatchObject({ incomplete: false, activeMs: 60, wallMs: 90 })
  const result = summarizeTeamUsage([
    root, { id: SessionId('worker'), usage: worker, running: true }, root,
    { id: SessionId('nested'), usage: child, running: false }, { id: SessionId('external'), running: false },
  ], 120)
  expect(result).toMatchObject({
    incomplete: true, requests: 3, unknownRequests: 1, knownTokens: 30, wallMs: 110, activeMs: 190,
    members: [{ activeMs: 60 }, { activeMs: 100 }, { activeMs: 30 }, { unavailable: true }],
  })
  expect(summarizeTeamUsage([{ ...root, usage: read() }], 999)).toMatchObject({ wallMs: 0, members: [{ wallMs: 0 }] })
})

it('counts only marked compaction calls and rebuilds checkpoints that omitted them', async () => {
  const { registry, session, read } = await harness()
  const summary = {
    compactionId: CompactionId('manual'), summary: [], provider: 'mock', model: 'mock',
    shadowedRange: { start: SessionSeq(0), end: SessionSeq(1) }, shadowedSeqs: [SessionSeq(0)], shadowedTokenCount: 900,
  }
  const usage = { ...zero, inputTokens: 7, totalTokens: 7 }
  const events = [
    session.append('compaction/summary', { ...summary, usage }),
    session.append('compaction/summary', { ...summary, rawOutput: [], llmStreamCall: true, usage }),
    session.append('compaction/summary', { ...summary, rawOutput: [], llmStreamCall: true }),
  ]
  expect(read()).toMatchObject({ requests: 2, knownTokens: 7, unknownRequests: 1 })
  const stale = { teamUsage: { ...registry.checkpoint(session).teamUsage!, ver: 1 } }
  expect(registry.restoreFloor(stale)).toBe(0)
  const fork = registry.restore({}, events, SessionLogOffset(0), session.header, SessionLogOffset(2))
  expect(teamUsageDefinition.stateSchema.parse(fork.checkpoint.teamUsage!.val).usage)
    .toMatchObject({ requests: 1, knownTokens: 0, unknownRequests: 1 })
})

it('refuses to report an imprecise sum across otherwise exact member histories', async () => {
  const { read } = await harness()
  const member = (name: string, knownTokens: number) => ({
    id: SessionId(name), running: false, usage: { ...read(), requests: 1, knownTokens },
  })
  const max = member('lead', Number.MAX_SAFE_INTEGER)
  expect(summarizeTeamUsage([max, member('zero', 0)], 0).knownTokens).toBe(Number.MAX_SAFE_INTEGER)
  expect(() => summarizeTeamUsage([max, member('worker', 2)], 0)).toThrow(/safe integer/)
})
