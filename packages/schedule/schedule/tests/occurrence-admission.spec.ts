import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@ocean/ocean-agent'
import { MessageId } from '@ocean/ocean-llm/brand'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@ocean/ocean-agent-loop-testkit'
import Storage from '@ocean/ocean-storage'
import { DomainFacility } from '@ocean/ocean-storage-domain'
import { JsonStorageBackend } from '@ocean/ocean-storage-json'
import { SqliteStorageBackend } from '@ocean/ocean-storage-sqlite'
import { SessionId } from '@ocean/ocean-session'
import * as Jsonl from '@ocean/ocean-session-persistence-jsonl'
import { expect, it } from 'vitest'
import { createAfterScheduleRecord, createAtScheduleRecord, createEveryScheduleRecord, ScheduleId } from '../src/domain.ts'
import { ScheduleRuntime } from '../src/runtime.ts'
import { scheduleDomain, type ScheduleTask } from '../src/storage.ts'
import type { ScheduleId as ScheduleTaskId } from '../src/types.ts'
import { boundTask, memoryAdmissions } from './harness.ts'

/** Hold a real Agent in maintenance while its reminders are persisted to JSONL. */
async function withAgent(test: (ctx: Context, agent: Agent, root: string, claim: () => void) => Promise<void>): Promise<void> {
  const ctx = new Context()
  const root = await mkdtemp(join(tmpdir(), 'ocean-schedule-receipt-'))
  try {
    await mountAgentLoopTestDependencies(ctx)
    await ctx.plugin(Jsonl, { root, compression: 'none' })
    const loop = await mountAgentLoopTestHarness(ctx)
    const agent = await loop.create(SessionId('occurrence-receipt'))
    const release = Promise.withResolvers<undefined>()
    const maintenance = agent.runMaintenance(() => release.promise)
    try {
      await test(ctx, agent, root, () => { loop.claim(agent, 'next-turn', 1) })
    } finally {
      agent.cancel({ kind: 'user' })
      release.resolve(undefined)
      await maintenance
    }
  } finally {
    await ctx.fiber.dispose()
    await rm(root, { recursive: true, force: true })
  }
}

/** Refuse the indicated receipt after enqueue while preserving all accepted Schedule writes across runtime restarts. */
function fixture(
  ctx: Context, agent: Agent, stored: ScheduleTask[], fails: ScheduleTaskId,
  journal: ConstructorParameters<typeof ScheduleRuntime>[6] = memoryAdmissions(),
) {
  const failed = Promise.withResolvers<undefined>()
  const recovered = Promise.withResolvers<undefined>()
  const runtime = (fail: boolean): ScheduleRuntime => new ScheduleRuntime(
    ctx, () => stored, work => work(), (task) => {
      if (task.record.id === fails && task.lastDelivery !== undefined && fail) {
        failed.resolve(undefined)
        return Promise.reject(new Error('Schedule receipt could not be saved'))
      }
      stored[stored.findIndex(prior => prior.record.id === task.record.id)] = task
      if (task.record.id === fails && task.lastDelivery !== undefined) recovered.resolve(undefined)
      return Promise.resolve()
    }, () => {}, { retention: { days: 7, records: 50 }, newSessionIntervalMs: 3_600_000 }, journal, () => Promise.resolve(agent),
  )
  return { runtime, failed: failed.promise, recovered: recovered.promise }
}

it.each(['one-shot', 'recurring batch'] as const)('recovers the first admitted message of a %s after a failed receipt write', async (kind) => {
  await withAgent(async (ctx, agent) => {
    const now = Date.now()
    const stored = kind === 'one-shot'
      ? [boundTask(agent.id, createAfterScheduleRecord(ScheduleId('once'), 'Reminder', 1, now - 2000, 'Reminder'))]
      : ['first', 'second'].map(id => boundTask(agent.id, createEveryScheduleRecord(ScheduleId(id), id, 300, now - 301_000, id)))
    const setup = fixture(ctx, agent, stored, stored.at(-1)!.record.id)
    let runtime = setup.runtime(true)
    try {
      runtime.requestDrive()
      await setup.failed
      await runtime.dispose()
      expect(stored.at(-1)!.lastDelivery).toBeUndefined()
      expect(agent.inbox.nextTurn).toHaveLength(1)
      const first = agent.inbox.nextTurn[0]!
      if (kind === 'recurring batch') expect(stored[0]!.lastDelivery?.messageId).toBe(first.id)
      runtime = setup.runtime(false)
      runtime.requestDrive()
      await setup.recovered
      expect(agent.inbox.nextTurn.map(message => message.id)).toEqual([first.id])
      for (const task of stored) {
        expect(task.deliveryHistory.records.map(receipt => receipt.messageId)).toEqual([first.id])
        expect(task.status).toBe(kind === 'one-shot' ? 'ended' : 'active')
      }
    } finally {
      await runtime.dispose()
    }
  })
})

it('recovers an admitted manual delivery without duplicating the reminder or changing its next scheduled occurrence', async () => {
  await withAgent(async (ctx, agent) => {
    const id = ScheduleId('manual')
    const record = createAfterScheduleRecord(id, 'Manual', 600, Date.now(), 'Manual')
    const stored = [boundTask(agent.id, record)]
    const setup = fixture(ctx, agent, stored, id)
    let runtime = setup.runtime(true)
    try {
      await expect(runtime.runNow(id)).rejects.toThrow('Schedule receipt could not be saved')
      await runtime.dispose()
      expect(agent.inbox.nextTurn).toHaveLength(1)
      const first = agent.inbox.nextTurn[0]!
      runtime = setup.runtime(false)
      await runtime.runNow(id)
      expect(agent.inbox.nextTurn.map(message => message.id)).toEqual([first.id])
      expect(stored[0]!.deliveryHistory.records.map(receipt => receipt.messageId)).toEqual([first.id])
      expect(stored[0]!.record.scheduledAt).toBe(record.scheduledAt)
    } finally {
      await runtime.dispose()
    }
  })
})

it.each([
  ['json', 1], ['json', 2], ['sqlite', 1], ['sqlite', 2],
] as const)('finishes a consumed reminder in %s after opening v%i tasks', async (kind, version) => {
  await withAgent(async (ctx, agent, root, claim) => {
    const id = ScheduleId('consumed')
    const backend = kind === 'json'
      ? new JsonStorageBackend(join(root, 'schedule'))
      : new SqliteStorageBackend({ path: join(root, 'schedule.sqlite'), journalMode: 'wal' })
    await ctx.plugin(Storage)
    ctx.effect(() => ctx.storage.backend.register(kind, backend))
    const facility = new DomainFacility(ctx, { backend: kind })
    const record = createAfterScheduleRecord(id, 'Already consumed', 1, Date.now() - 2000, 'Already consumed')
    const old = { name: 'schedule', version, tables: ['tasks'], hasGlobal: false }
    const legacy = await backend.kv.open(old)
    const row = { record, sessionId: agent.id }
    await legacy.putRecord('tasks', id, row)
    await legacy.close()
    let domain = await facility.open(scheduleDomain)
    expect(domain.table('tasks').get(id)?.target).toEqual({ kind: 'session', sessionId: agent.id })
    await domain.close()
    const unchanged = await backend.kv.open(old)
    expect((await unchanged.loadAll()).tables.tasks?.[id]).toEqual(row)
    await unchanged.close()
    domain = await facility.open(scheduleDomain)
    const stored = [domain.table('tasks').get(id)!]
    let setup = fixture(ctx, agent, stored, id, domain.table('admissions'))
    let runtime = setup.runtime(true)
    try {
      runtime.requestDrive()
      await setup.failed
      await runtime.dispose()
      const message = agent.inbox.nextTurn[0]!
      claim()
      expect(await ctx.sessions.flush(agent.session)).toBe(true)
      expect(agent.inbox.nextTurn).toHaveLength(0)
      await domain.close()
      const older = { ...scheduleDomain, version: 2, compatibleVersions: [1], tables: { tasks: scheduleDomain.tables.tasks } }
      await expect(facility.open(older)).rejects.toMatchObject({ code: 'version-mismatch' })
      domain = await facility.open(scheduleDomain)
      setup = fixture(ctx, agent, stored, id, domain.table('admissions'))
      runtime = setup.runtime(false)
      runtime.requestDrive()
      await setup.recovered
      await runtime.dispose()
      expect(domain.table('admissions').size).toBe(0)
      expect(stored[0]?.lastDelivery?.messageId).toBe(message.id)
      expect(stored[0]?.status).toBe('ended')
      expect(agent.inbox.nextTurn).toHaveLength(0)
    } finally {
      await runtime.dispose()
      await domain.close()
      await backend.close()
    }
  })
})

it('admits a reserved manual reminder with its existing ID after interruption before enqueue', async () => {
  await withAgent(async (ctx, agent) => {
    const id = ScheduleId('reserved-manual')
    const record = createAfterScheduleRecord(id, 'Manual', 600, Date.now(), 'Manual')
    const stored = [boundTask(agent.id, record)]
    const journal = memoryAdmissions()
    const messageId = MessageId('reserved-message')
    await journal.put(messageId, {
      targetSessionId: agent.id, fromSeq: agent.session.seq, text: 'Reserved reminder', manual: true,
      members: [{ id, prompt: record.prompt, revision: stored[0]!.updatedAt ?? null, occurrenceAt: new Date().toISOString() }],
    })
    const runtime = fixture(ctx, agent, stored, id, journal).runtime(false)
    try {
      await runtime.runNow(id)
      expect(agent.inbox.nextTurn.map(message => message.id)).toEqual([messageId])
      expect(stored[0]!.lastDelivery?.messageId).toBe(messageId)
      expect(stored[0]!.record.scheduledAt).toBe(record.scheduledAt)
      expect([...journal.entries()]).toEqual([])
    } finally {
      await runtime.dispose()
    }
  })
})

it.each(['rename', 'reschedule', 'replace timing kind'] as const)('settles an accepted one-shot after a receipt failure and %s', async (edit) => {
  await withAgent(async (ctx, agent, _root, claim) => {
    const id = ScheduleId('edited')
    const now = Date.now()
    const record = createAfterScheduleRecord(id, 'original prompt', 1, now - 2000, 'original')
    const stored = [boundTask(agent.id, record)]
    const setup = fixture(ctx, agent, stored, id)
    let runtime = setup.runtime(true)
    try {
      runtime.requestDrive()
      await setup.failed
      await runtime.dispose()
      const first = agent.inbox.nextTurn[0]!
      claim()
      expect(await ctx.sessions.flush(agent.session)).toBe(true)
      let edited: ScheduleTask['record'] = { ...record, title: 'edited', prompt: 'edited prompt' }
      if (edit === 'reschedule') edited = createAfterScheduleRecord(id, 'edited prompt', 3600, now, 'edited')
      if (edit === 'replace timing kind') edited = createAtScheduleRecord(id, 'edited prompt', record.scheduledAt, now - 2000, 'edited')
      stored[0] = { ...stored[0]!, record: edited, updatedAt: new Date(now).toISOString() }
      runtime = setup.runtime(false)
      runtime.requestDrive()
      await setup.recovered
      expect(stored[0]).toMatchObject({
        status: edit === 'rename' ? 'ended' : 'active', record: edited,
        lastDelivery: { messageId: first.id, scheduledAt: record.scheduledAt },
        deliveryHistory: { records: [{ messageId: first.id, prompt: 'original prompt' }] },
      })
      expect(agent.inbox.nextTurn).toHaveLength(0)
    } finally {
      await runtime.dispose()
    }
  })
})

it('releases the consumed fresh Session reservation after a manual receipt failure and descriptive edit', async () => {
  await withAgent(async (ctx, agent) => {
    const id = ScheduleId('fresh')
    const record = createAfterScheduleRecord(id, 'original', 600, Date.now(), 'original')
    const stored = [boundTask(agent.id, record, { target: { kind: 'new', create: {} }, pendingDelivery: { targetSessionId: agent.id } })]
    const setup = fixture(ctx, agent, stored, id)
    let runtime = setup.runtime(true)
    try {
      await expect(runtime.runNow(id)).rejects.toThrow('Schedule receipt could not be saved')
      await runtime.dispose()
      const original = agent.inbox.nextTurn[0]!
      stored[0] = { ...stored[0]!, record: { ...record, prompt: 'edited' }, updatedAt: new Date().toISOString() }
      runtime = setup.runtime(false)
      await runtime.runNow(id)
      expect(stored[0].pendingDelivery).toBeUndefined()
      expect(stored[0]).toMatchObject({ record: { prompt: 'edited', scheduledAt: record.scheduledAt },
        deliveryHistory: { records: [{ messageId: original.id, prompt: 'original', targetSessionId: agent.id }] } })
      expect(agent.inbox.nextTurn).toHaveLength(1)
    } finally {
      await runtime.dispose()
    }
  })
})
