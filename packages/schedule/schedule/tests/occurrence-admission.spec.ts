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
import { expect, it, vi } from 'vitest'
import { createAfterScheduleRecord, createAtScheduleRecord, createEveryScheduleRecord, ScheduleId } from '../src/domain.ts'
import { ScheduleRuntime } from '../src/runtime.ts'
import { scheduleDomain, type ScheduleAdmission, type ScheduleTask } from '../src/storage.ts'
import type { ScheduleId as ScheduleTaskId } from '../src/types.ts'
import { boundTask, memoryAdmissions, seededTask } from './harness.ts'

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
  serialize: ConstructorParameters<typeof ScheduleRuntime>[2] = work => work(),
) {
  const failed = Promise.withResolvers<undefined>()
  const recovered = Promise.withResolvers<undefined>()
  const runtime = (fail: boolean): ScheduleRuntime => new ScheduleRuntime(
    ctx, () => stored, serialize, (task) => {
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

/** Member of an admission that `task` belonged to when a Host reserved its reminder. */
function member(task: ScheduleTask, fields: Partial<ScheduleAdmission['members'][number]> = {}): ScheduleAdmission['members'][number] {
  return {
    id: task.record.id, prompt: task.record.prompt, revision: task.updatedAt ?? null, occurrenceAt: task.record.scheduledAt, ...fields,
  }
}

/** A manual task whose scheduled occurrence is still an hour away. */
function manualTask(agent: Agent, id: string): ScheduleTask {
  return boundTask(agent.id, createAfterScheduleRecord(ScheduleId(id), id, 3600, Date.now(), id))
}

/** Record in `journal` the admission a Host left behind before settling its reminder. */
async function interrupted(journal: ReturnType<typeof memoryAdmissions>, agent: Agent, members: ScheduleAdmission['members'], fields: Partial<ScheduleAdmission> = {}): Promise<MessageId> {
  const messageId = MessageId(`interrupted-${members.map(member => member.id).join('-')}`)
  await journal.put(messageId, { targetSessionId: agent.id, fromSeq: agent.session.seq, text: 'Interrupted reminder', manual: true, members, ...fields })
  return messageId
}

it('recovers only its own task and leaves the pending reminder of another task in the journal', async () => {
  await withAgent(async (ctx, agent) => {
    const other = manualTask(agent, 'other')
    const manual = manualTask(agent, 'manual')
    const stored = [other, manual]
    const journal = memoryAdmissions()
    const left = await interrupted(journal, agent, [member(other)])
    const runtime = fixture(ctx, agent, stored, other.record.id, journal).runtime(false)
    try {
      expect(await runtime.runNow(manual.record.id)).toMatchObject({ task: { record: { id: manual.record.id } }, admitted: true })
      expect([...journal.entries()].map(([id]) => id)).toEqual([left])
      expect(agent.inbox.nextTurn.map(message => message.id)).toHaveLength(1)
      expect(agent.inbox.nextTurn[0]?.id).not.toBe(left)
    } finally {
      await runtime.dispose()
    }
  })
})

it.each([
  { detail: 'superseded by a later delivery', members: (task: ScheduleTask) => [member(task, { previousMessageId: MessageId('newer-receipt') })] },
  { detail: 'for a revision edited after the crash', members: (task: ScheduleTask) => [member(task, { revision: '2020-01-01T00:00:00.000Z' })] },
  { detail: 'one of a batch whose other member was deleted', members: (task: ScheduleTask) => [member(task), member(task, { id: ScheduleId('deleted'), prompt: 'deleted prompt' })] },
])('forgets an interrupted reminder $detail, then delivers the manual run afresh', async ({ members }) => {
  await withAgent(async (ctx, agent) => {
    const manual = manualTask(agent, 'stale')
    const stored = [manual]
    const journal = memoryAdmissions()
    const stale = await interrupted(journal, agent, members(manual))
    const runtime = fixture(ctx, agent, stored, manual.record.id, journal).runtime(false)
    try {
      expect(await runtime.runNow(manual.record.id)).toMatchObject({ admitted: true })
      expect([...journal.entries()]).toEqual([])
      expect(agent.inbox.nextTurn.map(message => message.id)).toHaveLength(1)
      expect(agent.inbox.nextTurn[0]?.id).not.toBe(stale)
    } finally {
      await runtime.dispose()
    }
  })
})

it('settles a partially committed batch and holds the manual run of a member', async () => {
  await withAgent(async (ctx, agent) => {
    const now = Date.now()
    const stored = ['first', 'second'].map(id => boundTask(agent.id, createEveryScheduleRecord(ScheduleId(id), id, 300, now - 301_000, id)))
    const journal = memoryAdmissions()
    const setup = fixture(ctx, agent, stored, ScheduleId('second'), journal)
    let runtime = setup.runtime(true)
    try {
      runtime.requestDrive()
      await setup.failed
      await runtime.dispose()
      expect(stored[0]?.lastDelivery).toBeDefined()
      expect(stored[1]?.lastDelivery).toBeUndefined()
      const first = agent.inbox.nextTurn[0]!
      runtime = setup.runtime(false)
      expect(await runtime.runNow(stored[0]!.record.id)).toMatchObject({ admitted: false })
      expect(stored.map(task => task.status)).toEqual(['active', 'active'])
      expect(stored.map(task => task.lastDelivery?.messageId)).toEqual([first.id, first.id])
      expect(agent.inbox.nextTurn.map(message => message.id)).toEqual([first.id])
      expect([...journal.entries()]).toEqual([])
    } finally {
      await runtime.dispose()
    }
  })
})

it.each([
  ['the pending reminder belongs to a Session that no longer exists',
    () => ({ targetSessionId: SessionId('vanished-session') }), () => {}, 'Pending reminder target changed'],
  ['the live Session does not acknowledge the pending reminder',
    () => ({}), (ctx: Context) => { vi.spyOn(ctx.sessions, 'flush').mockResolvedValueOnce(false) },
    'Session persistence did not acknowledge the pending reminder'],
  ['the durable Session cannot be read',
    () => ({}), (ctx: Context) => { vi.spyOn(ctx.sessionPersistence, 'open').mockRejectedValueOnce(new Error('disk unavailable')) },
    'disk unavailable'],
] as const)('holds the manual run and keeps the journal entry when %s', async (_detail, admission, arrange, warning) => {
  await withAgent(async (ctx, agent) => {
    const manual = manualTask(agent, 'unsettled')
    const stored = [manual]
    const journal = memoryAdmissions()
    const kept = await interrupted(journal, agent, [member(manual)], admission())
    const warnings = vi.spyOn(ctx.logger, 'warn')
    arrange(ctx)
    const runtime = fixture(ctx, agent, stored, manual.record.id, journal).runtime(false)
    try {
      expect(await runtime.runNow(manual.record.id)).toMatchObject({ admitted: false })
      expect([...journal.entries()].map(([id]) => id)).toEqual([kept])
      expect(agent.inbox.nextTurn).toHaveLength(0)
      expect(warnings.mock.calls.map(call => String(call[0])).join('\n')).toContain(warning)
    } finally {
      await runtime.dispose()
    }
  })
})

/** Manual task whose reserved Session still has to join the Workspace at `root` before its reminder is delivered. */
function placedTask(root: string) {
  const reserved = SessionId('reserved-placement')
  const task = seededTask(createAfterScheduleRecord(ScheduleId('placed'), 'placed', 3600, Date.now(), 'placed'), { kind: 'new', create: { cwd: root } }, { pendingDelivery: { targetSessionId: reserved } })
  return { task, reserved }
}

it('releases the writer lock to place the reserved Session in its Workspace, then delivers the pending reminder', async () => {
  await withAgent(async (ctx, agent, root) => {
    const { task, reserved } = placedTask(root)
    const stored = [task]
    const journal = memoryAdmissions()
    const attachSession = vi.fn(async () => {})
    ctx.provide('workspaceRegistry', { archivedSessionIds: [], resolveByPath: async () => ({ attachSession }) })
    const pending = await interrupted(journal, agent, [member(task)], { targetSessionId: reserved })
    const runtime = fixture(ctx, agent, stored, task.record.id, journal).runtime(false)
    try {
      expect(await runtime.runNow(task.record.id)).toMatchObject({ admitted: false })
      expect(attachSession).toHaveBeenCalledWith(reserved)
      expect(agent.inbox.nextTurn.map(message => message.id)).toEqual([pending])
      expect([...journal.entries()]).toEqual([])
      expect(stored[0]?.lastDelivery?.messageId).toBe(pending)
    } finally {
      await runtime.dispose()
    }
  })
})

it('stops without delivering when the runtime unloads while placing the reserved Session', async () => {
  await withAgent(async (ctx, agent, root) => {
    const { task, reserved } = placedTask(root)
    const stored = [task]
    const journal = memoryAdmissions()
    const attachSession = vi.fn(async () => {})
    const entered = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    ctx.provide('workspaceRegistry', { archivedSessionIds: [], resolveByPath: async () => {
      entered.resolve(undefined)
      await release.promise
      return { attachSession }
    } })
    const pending = await interrupted(journal, agent, [member(task)], { targetSessionId: reserved })
    const runtime = fixture(ctx, agent, stored, task.record.id, journal).runtime(false)
    const run = runtime.runNow(task.record.id)
    try {
      await entered.promise
      const disposed = runtime.dispose()
      release.resolve(undefined)
      await expect(run).rejects.toThrow('Schedule runtime is stopping')
      await disposed
      expect(attachSession).toHaveBeenCalledTimes(1)
      expect(agent.inbox.nextTurn).toHaveLength(0)
      expect([...journal.entries()].map(([id]) => id)).toEqual([pending])
    } finally {
      release.resolve(undefined)
      await runtime.dispose()
    }
  })
})

it('settles an accepted recurring occurrence after a receipt failure and a rename', async () => {
  await withAgent(async (ctx, agent, _root, claim) => {
    const id = ScheduleId('edited-recurring')
    const now = Date.now()
    const record = createEveryScheduleRecord(id, 'original', 300, now - 301_000, 'original')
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
      stored[0] = { ...stored[0]!, record: { ...record, title: 'edited' }, updatedAt: new Date(now).toISOString() }
      runtime = setup.runtime(false)
      runtime.requestDrive()
      await setup.recovered
      // The renamed rule keeps its recurrence: the delivered occurrence is consumed and the next one is scheduled.
      expect(stored[0]).toMatchObject({ status: 'active', record: { title: 'edited' }, lastDelivery: { messageId: first.id, scheduledAt: record.scheduledAt } })
      expect(Date.parse(stored[0].record.scheduledAt)).toBeGreaterThan(Date.parse(record.scheduledAt))
      expect(stored[0]?.deliveryHistory.records.map(receipt => receipt.prompt)).toEqual(['original'])
      expect(agent.inbox.nextTurn).toHaveLength(0)
    } finally {
      await runtime.dispose()
    }
  })
})

it('delivers the interrupted reminder of a task that has never been edited', async () => {
  await withAgent(async (ctx, agent) => {
    const manual = boundTask(agent.id, createAfterScheduleRecord(ScheduleId('unedited'), 'unedited', 3600, Date.now(), 'unedited'), { updatedAt: undefined })
    const stored = [manual]
    const journal = memoryAdmissions()
    expect(member(manual).revision).toBeNull()
    const pending = await interrupted(journal, agent, [member(manual)])
    const runtime = fixture(ctx, agent, stored, manual.record.id, journal).runtime(false)
    try {
      expect(await runtime.runNow(manual.record.id)).toMatchObject({ admitted: false })
      expect(agent.inbox.nextTurn.map(message => message.id)).toEqual([pending])
      expect([...journal.entries()]).toEqual([])
    } finally {
      await runtime.dispose()
    }
  })
})

it('returns undefined when the task is deleted while its manual reminder is admitted', async () => {
  await withAgent(async (ctx, agent) => {
    const manual = manualTask(agent, 'vanishing')
    const stored = [manual]
    // Another Host deletes the task as its receipt would land.
    const commit = vi.fn(async () => { stored.splice(0) })
    const runtime = new ScheduleRuntime(
      ctx, () => stored, work => work(), commit, () => {}, { retention: { days: 7, records: 50 }, newSessionIntervalMs: 3_600_000 },
      memoryAdmissions(), () => Promise.resolve(agent),
    )
    try {
      expect(await runtime.runNow(manual.record.id)).toBeUndefined()
      expect(commit).toHaveBeenCalledTimes(1)
      expect(agent.inbox.nextTurn).toHaveLength(1)
    } finally {
      await runtime.dispose()
    }
  })
})

it('settles an accepted one-shot onto a task retargeted after its receipt failure', async () => {
  await withAgent(async (ctx, agent, _root, claim) => {
    const id = ScheduleId('retargeted')
    const now = Date.now()
    const record = createAfterScheduleRecord(id, 'original', 1, now - 2000, 'original')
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
      const retargeted = SessionId('another-session')
      stored[0] = { ...stored[0]!, target: { kind: 'session', sessionId: retargeted }, involvedSessionIds: [retargeted], updatedAt: new Date(now).toISOString() }
      runtime = setup.runtime(false)
      runtime.requestDrive()
      await setup.recovered
      // The reminder reached the former target: its receipt is kept and the occurrence stays scheduled.
      expect(stored[0]).toMatchObject({
        status: 'active', target: { kind: 'session', sessionId: retargeted }, record, lastDelivery: { messageId: first.id },
      })
      expect(agent.inbox.nextTurn).toHaveLength(0)
    } finally {
      await runtime.dispose()
    }
  })
})

it('skips the Workspace join when the registry unloads while the placement waited for the writer lock', async () => {
  await withAgent(async (ctx, agent, root) => {
    const { task, reserved } = placedTask(root)
    const stored = [task]
    const journal = memoryAdmissions()
    const attachSession = vi.fn(async () => {})
    const registry = await ctx.plugin({
      name: 'workspace-fixture',
      apply: (sub: Context) => { sub.provide('workspaceRegistry', { archivedSessionIds: [], resolveByPath: async () => ({ attachSession }) }) },
    })
    // The writer lock wait is where an unloading Workspace disappears: the stand-in unload happens as the request leaves the transaction.
    const serialize = async <T>(work: () => Promise<T>): Promise<T> => {
      try {
        return await work()
      } catch (error) {
        if (error instanceof Error && error.message === 'Workspace placement requires releasing the Schedule writer lock') await registry.dispose()
        throw error
      }
    }
    const pending = await interrupted(journal, agent, [member(task)], { targetSessionId: reserved })
    const runtime = fixture(ctx, agent, stored, task.record.id, journal, serialize).runtime(false)
    try {
      expect(await runtime.runNow(task.record.id)).toMatchObject({ admitted: false })
      expect(attachSession).not.toHaveBeenCalled()
      expect(agent.inbox.nextTurn.map(message => message.id)).toEqual([pending])
      expect([...journal.entries()]).toEqual([])
    } finally {
      await runtime.dispose()
    }
  })
})
