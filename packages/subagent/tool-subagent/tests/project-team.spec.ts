/** Project admission across simultaneous coordinators, settings changes and teardown. */
import { Context } from '@deepseek-ai/cordis'
import { SessionId } from '@ocean/ocean-session'
import { WorkspaceId } from '@ocean/ocean-workspace'
import type { WorkspaceTeamRevision } from '@ocean/ocean-workspace/types'
import type { SubagentActivation } from '@ocean/ocean-subagent'
import { expect, it, vi } from 'vitest'
import { specialistRoute, startInProject } from '../src/project-team.ts'

const primary = { provider: 'local', model: 'one', reasoningEffort: 'high' }
const fallback = { provider: 'local', model: 'two' }
const settings = {
  revision: 'rev1' as WorkspaceTeamRevision, maxParallel: 1,
  roles: [{ preset: 'qa', primary, fallback }, { preset: 'reviewer' }],
}
const project = { id: WorkspaceId('first'), settings }
const second = { id: WorkspaceId('second'), settings }

it('uses the project default only for an omitted route and refuses unknown roles and effort overrides', () => {
  expect(specialistRoute(settings, 'qa', {})).toEqual({ provider: 'local', model: 'one', reasoning_effort: 'high' })
  expect(specialistRoute(settings, 'qa', fallback)).toEqual(fallback)
  expect(specialistRoute(settings, 'reviewer', primary)).toBe(primary)
  expect(specialistRoute(undefined, 'other', fallback)).toBe(fallback)
  expect(() => specialistRoute(settings, 'other', {})).toThrow(/specialist/)
  expect(() => specialistRoute(settings, 'qa', { ...primary, reasoning_effort: 'low' })).toThrow(/approved/)
  expect(() => specialistRoute(settings, 'qa', { model: 'one' })).toThrow(/approved/)
})

it('counts pending starts and active runs across a project and releases failed slots', async () => {
  const host = new Context()
  const pending = Promise.withResolvers<SubagentActivation>()
  const start = vi.fn(() => pending.promise)
  const first = startInProject(host, project, project, start)
  await expect(startInProject(host, project, project, start)).rejects.toThrow(/parallel limit/)
  const other = startInProject(host, second, second, start)
  expect(start).toHaveBeenCalledTimes(2)
  const done = Promise.withResolvers<Awaited<SubagentActivation['result']>>()
  pending.resolve({ name: 'child', childId: SessionId('child'), result: done.promise, dispose: async () => {} })
  await Promise.all([first, other])
  await expect(startInProject(host, project, project, start)).rejects.toThrow(/parallel limit/)
  done.reject(new Error('interrupted'))
  await done.promise.catch(() => undefined)
  const fail = async () => { throw new Error('failed start') }
  await expect(startInProject(host, project, project, fail)).rejects.toThrow('failed start')
  await expect(startInProject(host, project, project, start)).resolves.toMatchObject({ name: 'child' })
  await host.fiber.dispose()
})

it('rechecks membership and the policy revision after resolving a provider', async () => {
  const host = new Context()
  const start = vi.fn(async () => { throw new Error('unexpected') })
  const changed = { ...project, settings: { ...settings, revision: 'rev2' as WorkspaceTeamRevision } }
  for (const current of [changed, undefined, second]) {
    await expect(startInProject(host, project, current, start)).rejects.toThrow(/changed/)
  }
  expect(start).not.toHaveBeenCalled()
  await host.fiber.dispose()
})

it('keeps the remaining slot occupied when one of two pending starts fails', async () => {
  const host = new Context()
  const pair = { ...project, settings: { ...settings, maxParallel: 2 } }
  const pending = Promise.withResolvers<SubagentActivation>()
  const first = startInProject(host, pair, pair, () => pending.promise)
  const fail = async () => { throw new Error('provider failed') }
  await expect(startInProject(host, pair, pair, fail)).rejects.toThrow('provider failed')
  await expect(startInProject(host, project, project, fail)).rejects.toThrow(/parallel limit/)
  await expect(startInProject(host, undefined, undefined, fail)).rejects.toThrow('provider failed')
  pending.reject(new Error('cancelled'))
  await expect(first).rejects.toThrow('cancelled')
  await host.fiber.dispose()
})

it('reserves the sole project slot for a replacement only while its exact writer holds it', async () => {
  const host = new Context()
  const done = Promise.withResolvers<Awaited<SubagentActivation['result']>>()
  const writer = SessionId('writer')
  await startInProject(host, project, project, async () => ({
    name: 'writer', childId: writer, result: done.promise, dispose: async () => {},
  }))
  const pending = Promise.withResolvers<SubagentActivation>()
  const start = () => pending.promise
  await expect(startInProject(host, project, project, start, SessionId('other'))).rejects.toThrow(/parallel limit/)
  const replacement = startInProject(host, project, project, start, writer)
  await expect(startInProject(host, project, project, start, writer)).rejects.toThrow(/parallel limit/)
  done.reject(new Error('retired'))
  await done.promise.catch(() => undefined)
  await expect(startInProject(host, project, project, start)).rejects.toThrow(/parallel limit/)
  pending.reject(new Error('checkout unavailable'))
  await expect(replacement).rejects.toThrow(/checkout unavailable/)
  await expect(startInProject(host, project, project, start)).rejects.toThrow(/checkout unavailable/)
  await host.fiber.dispose()
})
