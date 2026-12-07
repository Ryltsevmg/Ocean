/** Independent Schedule services sharing a file-backed domain. */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { JsonStorageBackend } from '@ocean/ocean-storage-json'
import { SqliteStorageBackend } from '@ocean/ocean-storage-sqlite'
import { expect, it, vi } from 'vitest'
import { agentFor, harness } from './harness.ts'

it.each(['json', 'sqlite'] as const)('reads current %s tasks and rejects a peer edit of a superseded revision', async (backend) => {
  const root = await mkdtemp(join(tmpdir(), 'ocean-shared-schedule-'))
  const hosts: Awaited<ReturnType<typeof harness>>[] = []
  const open = async () => {
    const host = await harness({ backend: backend === 'json'
      ? new JsonStorageBackend(root) : new SqliteStorageBackend({ path: join(root, 'schedule.sqlite'), journalMode: 'wal' }) })
    hosts.push(host)
    return host.service
  }
  const create = (title: string) => ({ title, prompt: title, timing: { kind: 'after' as const, after_seconds: 3600 } })
  try {
    const first = await open()
    const second = await open()
    const a = await first.create(create('A'))
    await second.create(create('B'))
    expect((await first.list()).items.map(task => task.title).sort()).toEqual(['A', 'B'])
    expect(await second.view({ id: a.id })).toMatchObject({ title: 'A' })
    const edit = { id: a.id, action: 'update' as const, expectedUpdatedAt: a.updatedAt! }
    expect(await first.edit({ ...edit, patch: { title: 'new' } })).toMatchObject({ title: 'new' })
    expect(await second.edit({ ...edit, patch: { title: 'stale' } })).toMatchObject({ code: 'schedule_conflict' })
    expect(await second.history({ id: a.id, limit: 1 })).toMatchObject({ records: [] })
    expect((await (await open()).catalog()).map(task => task.title).sort()).toEqual(['B', 'new'])
  } finally {
    await Promise.all(hosts.map(host => host.ctx.fiber.dispose()))
    await rm(root, { recursive: true, force: true })
  }
})

it.each(['json', 'sqlite'] as const)('serializes simultaneous %s executions and permits catalog reads during activation and Workspace attachment', async (backend) => {
  const root = await mkdtemp(join(tmpdir(), 'ocean-schedule-admission-'))
  const hosts: Awaited<ReturnType<typeof harness>>[] = []
  const flushing = Promise.withResolvers<undefined>()
  const release = Promise.withResolvers<undefined>()
  const backendForHost = () => backend === 'json' ? new JsonStorageBackend(root)
    : new SqliteStorageBackend({ path: join(root, 'schedule.sqlite'), journalMode: 'wal' })
  try {
    const first = await harness({ backend: backendForHost() })
    hosts.push(first)
    const second = await harness({ backend: backendForHost() })
    hosts.push(second)
    const created = await first.service.create({
      title: 'manual', prompt: 'once', timing: { kind: 'after', after_seconds: 3600 },
      target: { kind: 'new_once', create: { cwd: root } },
    })
    if (created.target.kind !== 'new_once') throw new Error('Expected a reserved target')
    const firstAgent = agentFor(first.ctx, created.target.sessionId)
    const secondAgent = agentFor(second.ctx, created.target.sessionId)
    first.resolve.mockImplementation(async () => {
      expect(await first.service.view({ id: created.id })).toMatchObject({ title: 'manual' })
      return { agent: firstAgent }
    })
    second.resolve.mockResolvedValue({ agent: secondAgent })
    const attached = vi.fn(async () => {})
    first.ctx.provide('workspaceRegistry', { archivedSessionIds: [], resolveByPath: async () => {
      expect(await second.service.view({ id: created.id })).toMatchObject({ title: 'manual' })
      return { attachSession: attached }
    } })
    await second.service.catalog()
    first.flush.mockImplementationOnce(async () => {
      flushing.resolve(undefined)
      await release.promise
    })
    const firstRun = first.service.run({ id: created.id })
    await flushing.promise
    const domain = second.ctx.storageDomain.get('schedule')!
    const trying = Promise.withResolvers<undefined>()
    const original = domain.withWriterLock.bind(domain)
    const spy = vi.spyOn(domain, 'withWriterLock').mockImplementation((operation) => {
      trying.resolve(undefined)
      return original(operation)
    })
    const secondRun = second.service.run({ id: created.id })
    try {
      await trying.promise
    } finally {
      release.resolve(undefined)
      spy.mockRestore()
    }
    expect(await secondRun).toMatchObject({ code: 'schedule_execution_pending' })
    expect(await firstRun).toMatchObject({ title: 'manual' })
    expect(attached).toHaveBeenCalledExactlyOnceWith(firstAgent.id)
    expect(firstAgent.followup).toHaveBeenCalledOnce()
    expect(secondAgent.followup).not.toHaveBeenCalled()
    const history = await second.service.history({ id: created.id, limit: 2 })
    expect(history).toMatchObject({ records: [{ messageId: firstAgent.followup.mock.calls[0]![0].id }] })
  } finally {
    release.resolve(undefined)
    await Promise.all(hosts.map(host => host.ctx.fiber.dispose()))
    await rm(root, { recursive: true, force: true })
  }
})

it('abandons delivery when a peer deletes the reserved task during Workspace placement', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ocean-schedule-placement-'))
  const hosts: Awaited<ReturnType<typeof harness>>[] = []
  try {
    const first = await harness({ backend: new JsonStorageBackend(root) })
    hosts.push(first)
    const second = await harness({ backend: new JsonStorageBackend(root) })
    hosts.push(second)
    const task = await first.service.create({
      title: 'reserved', prompt: 'cancel before enqueue', timing: { kind: 'after', after_seconds: 3600 },
      target: { kind: 'new_once', create: { cwd: root } },
    })
    if (task.target.kind !== 'new_once') throw new Error('Expected a reserved target')
    const agent = agentFor(first.ctx, task.target.sessionId)
    first.resolve.mockResolvedValue({ agent })
    const attachSession = vi.fn(async () => {
      expect(agent.followup).not.toHaveBeenCalled()
      await second.service.edit({ id: task.id, action: 'delete' })
    })
    first.ctx.provide('workspaceRegistry', { archivedSessionIds: [], resolveByPath: async () => ({ attachSession }) })
    expect(await first.service.run({ id: task.id })).toEqual({ id: task.id, code: 'schedule_not_found' })
    expect(attachSession).toHaveBeenCalledExactlyOnceWith(agent.id)
    expect(agent.followup).not.toHaveBeenCalled()
    expect(await second.service.catalog()).toEqual([])
  } finally {
    await Promise.all(hosts.map(host => host.ctx.fiber.dispose()))
    await rm(root, { recursive: true, force: true })
  }
})
