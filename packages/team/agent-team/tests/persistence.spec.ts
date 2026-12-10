import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import AgentLoop from '@ocean/ocean-agent-loop'
import { mountAgentLoopTestDependencies } from '@ocean/ocean-agent-loop-testkit'
import { createUserMessage } from '@ocean/ocean-llm'
import { SessionId } from '@ocean/ocean-session'
import * as JsonlSessionPersistence from '@ocean/ocean-session-persistence-jsonl'
import SubagentService from '@ocean/ocean-subagent'
import * as SubagentSpawn from '@ocean/ocean-subagent-spawn-in-process'
import { MockAdapter, textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { mountWorkingDirectoryFixture } from '../../../subagent/subagent/tests/working-directory-fixture.ts'
import { loadStoredSession } from '../../../subagent/subagent/tests/persistence-helpers.ts'
import TeamService, { TeamError, TeamId, TeamMessageId, TeamTaskId } from '../src/index.ts'
import { teamProjectionDefinition } from '../src/projection.ts'
import type { TeamMemberSnapshot } from '../src/index.ts'
import { TestSessionQuery } from './test-session-query.ts'

const SIGNAL = new AbortController().signal
const PERSISTENCE_TEST_TIMEOUT_MS = 15_000
const roots: string[] = []
const contexts = new Set<Context>()

async function disposeContext(ctx: Context): Promise<void> {
  try {
    await ctx.fiber.dispose()
  } finally {
    contexts.delete(ctx)
  }
}

afterEach(async () => {
  const failures: unknown[] = []
  for (const ctx of [...contexts].reverse()) {
    try {
      await disposeContext(ctx)
    } catch (error: unknown) {
      failures.push(error)
    }
  }
  for (const root of roots.splice(0)) {
    try {
      await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    } catch (error: unknown) {
      failures.push(error)
    }
  }
  if (failures.length > 0) throw new AggregateError(failures, 'Agent Teams persistence test cleanup failed')
})

interface PersistenceMount {
  readonly name: string
  mount(ctx: Context, root: string): Promise<{ dispose(): Promise<void> }>
}

const backends: PersistenceMount[] = [
  {
    name: 'JSONL',
    mount: async (ctx, root) => await ctx.plugin(JsonlSessionPersistence, {
      root: join(root, 'jsonl'),
      compression: 'none',
    }),
  },
]

async function stack(
  backend: PersistenceMount,
  root: string,
  script: ConstructorParameters<typeof MockAdapter>[0],
  config: ConstructorParameters<typeof TeamService>[1] = {},
) {
  const ctx = new Context()
  contexts.add(ctx)
  await mountAgentLoopTestDependencies(ctx)
  await mountWorkingDirectoryFixture(ctx)
  await backend.mount(ctx, root)
  await ctx.plugin(TestSessionQuery)
  await ctx.plugin(AgentLoop, { agents: [] })
  await ctx.plugin(SubagentService)
  await ctx.plugin(SubagentSpawn, { providerName: 'spawn' })
  await ctx.plugin(TeamService, config)
  const adapter = new MockAdapter(script)
  ctx.llm.registerAdapter(['mock'], adapter)
  return {
    ctx,
    adapter,
    dispose: async () => { await disposeContext(ctx) },
  }
}

for (const backend of backends) {
  describe(`${backend.name} Agent Teams recovery`, () => {
    it.each([undefined, false, true])('preserves saved mode %s when resumed with the opposite default', async (enabled) => {
      const storageRoot = mkdtempSync(join(tmpdir(), 'ocean-team-default-'))
      roots.push(storageRoot)
      const id = SessionId('configured-resume')
      const first = await stack(backend, storageRoot, [], { defaultEnabled: enabled === true })
      const lead = await first.ctx.agentLoop.create(id, { provider: 'mock', model: 'mock' })
      lead.session.append('session/title', { title: 'Saved session', messageSeqs: [], source: { kind: 'user' } })
      await first.ctx.sessions.flush(lead.session)
      if (enabled === false) {
        await first.ctx.agentTeams.setEnabled(lead, true)
        await first.ctx.agentTeams.setEnabled(lead, enabled)
      }
      const before = lead.session.ownEvents().filter(event => event.type === 'team/mode').map(event => event.data)
      await first.dispose()
      const second = await stack(backend, storageRoot, [], { defaultEnabled: enabled !== true })
      const resumed = await second.ctx.agents.resume({ resumeSessionId: id })
      expect(second.ctx.agentTeams.isEnabled(resumed.agent)).toBe(enabled === true)
      expect(resumed.agent.session.ownEvents().filter(event => event.type === 'team/mode').map(event => event.data)).toEqual(before)
      await resumed.dispose()
    })

    it('restores the saved mode and retains tasks while disabled', async () => {
      const storageRoot = mkdtempSync(join(tmpdir(), 'ocean-team-mode-'))
      roots.push(storageRoot)
      const id = SessionId('saved-mode')
      const first = await stack(backend, storageRoot, [])
      const lead = await first.ctx.agentLoop.create(id, { provider: 'mock', model: 'mock' })
      expect(first.ctx.agentTeams.isEnabled(lead)).toBe(false)
      await first.ctx.agentTeams.setEnabled(lead, true)
      const task = await first.ctx.agentTeams.createTask(lead, { subject: 'saved', description: 'retained while off' })
      const claimed = await first.ctx.agentTeams.updateTask(lead, { taskId: task.id, expectedRevision: task.revision, action: 'claim' })
      expect(claimed.ownerName).toBe('lead')
      await first.ctx.agentTeams.setEnabled(lead, false)
      await first.dispose()
      const second = await stack(backend, storageRoot, [])
      const resumed = await second.ctx.agents.resume({ resumeSessionId: id, agentOptions: { provider: 'mock', model: 'mock' } })
      expect(second.ctx.agentTeams.isEnabled(resumed.agent)).toBe(false)
      expect(second.ctx.sessionProjections.snapshot(resumed.agent.session).values.agentTeam)
        .toMatchObject({ enabled: false, tasks: [claimed] })
      await second.ctx.agentTeams.setEnabled(resumed.agent, true)
      expect(second.ctx.agentTeams.listTasks(resumed.agent)).toEqual([claimed])
    })

    it('restores continuable teammates and tasks from the Lead log after restart', {
      timeout: PERSISTENCE_TEST_TIMEOUT_MS,
    }, async () => {
      const storageRoot = mkdtempSync(join(tmpdir(), `ocean-team-restart-${backend.name.toLowerCase()}-`))
      roots.push(storageRoot)
      const rootId = SessionId(`${backend.name.toLowerCase()}-restart-root`)

      const first = await stack(backend, storageRoot, [textResponse('initial teammate answer')])
      const firstLead = await first.ctx.agentLoop.create(rootId, { provider: 'mock', model: 'mock' })
      const started = await first.ctx.subagents.startActivation({
        provider: 'spawn',
        label: 'restart worker',
        prompt: [{ type: 'text', text: 'finish before restart' }], parent: firstLead,
        signal: SIGNAL,
        delivery: 'caller',
      })
      await vi.waitFor(() => { expect(first.ctx.agents.get(started.childId)).toBeUndefined() }, { timeout: 5_000 })
      const created = { id: TeamTaskId('task-1'), revision: 1, subject: 'carry over', description: 'survives restart', status: 'pending' as const, blockedBy: [], writeScopes: [] }
      firstLead.session.append('team/task', { version: 2, teamId: TeamId(rootId), task: created })
      await first.ctx.sessions.flush(firstLead.session)
      await first.dispose()

      const second = await stack(backend, storageRoot, [])
      const rootHandle = await second.ctx.agents.resume({
        resumeSessionId: rootId,
        agentOptions: { provider: 'mock', model: 'mock' },
      })
      const projections = second.ctx.sessionProjections.snapshot(rootHandle.agent.session).values
      expect(projections.agentTeam).toMatchObject({
        tasks: [{ id: created.id, subject: 'carry over' }],
      })
      expect(projections.subagentCatalog).toMatchObject([
        { id: started.childId, mode: 'continuable', label: 'restart worker' },
      ])
      await expect(second.ctx.agentTeams.updateTask(rootHandle.agent, {
        taskId: created.id, expectedRevision: 1, action: 'reassign', owner: started.childId,
      })).resolves.toMatchObject({ ownerId: started.childId, ownerName: 'agent-1' })
      expect(second.adapter.requests).toEqual([])
      await rootHandle.dispose()
      await second.dispose()
    })

    it('restores tasks after historical roster and mailbox records without recovering teammates or mail', {
      timeout: PERSISTENCE_TEST_TIMEOUT_MS,
    }, async () => {
      const storageRoot = mkdtempSync(join(tmpdir(), `ocean-team-mail-${backend.name.toLowerCase()}-`))
      roots.push(storageRoot)
      const rootId = SessionId(`${backend.name.toLowerCase()}-mail-root`)
      const childId = SessionId('historical-worker')

      const first = await stack(backend, storageRoot, [])
      const firstLead = await first.ctx.agentLoop.create(rootId, { provider: 'mock', model: 'mock' })
      const historical: TeamMemberSnapshot = {
        id: childId,
        name: 'mail-worker',
        description: 'historical mailbox target',
        provider: 'spawn',
        context: 'fresh',
        phase: 'provisioning',
      }
      const message = {
        id: TeamMessageId('legacy-pending'), senderId: rootId, senderName: 'lead', targetId: childId,
        content: [{ type: 'text' as const, text: 'historical pending context' }],
      }
      firstLead.session.append('team/member', { version: 2, teamId: TeamId(rootId), member: { ...historical, phase: 'active' } })
      firstLead.session.append('team/message/delivered', { version: 2, teamId: TeamId(rootId), messageId: message.id, targetId: childId })
      firstLead.session.append('team/message/queued', { version: 2, teamId: TeamId(rootId), message })
      await first.ctx.agentTeams.setEnabled(firstLead, true)
      const task = await first.ctx.agentTeams.createTask(firstLead, { subject: 'saved board', description: 'survives retired records' })
      await first.ctx.sessions.flush(firstLead.session)
      await first.dispose()

      const second = await stack(backend, storageRoot, [])
      const rootHandle = await second.ctx.agents.resume({
        resumeSessionId: rootId,
        agentOptions: { provider: 'mock', model: 'mock' },
      })
      expect(second.ctx.agentTeams.listTasks(rootHandle.agent)).toEqual([task])
      const history = rootHandle.agent.session.snapshotEvents()
      expect(history.filter(event => event.type === 'team/member')).toHaveLength(1)
      expect(history.find(event => event.type === 'team/message/queued')).toMatchObject({ data: { message } })
      const checkpoint = second.ctx.sessionProjections.checkpoint(rootHandle.agent.session)
      const state = teamProjectionDefinition.stateSchema.parse(checkpoint['agentTeam']!.val)
      expect(Object.keys(state).sort()).toEqual(['drafts', 'enabled', 'id', 'inheritedEventCount', 'intents', 'materializedIntents', 'nextTaskNumber', 'tasks'])
      await expect(second.ctx.agentTeams.updateTask(rootHandle.agent, {
        taskId: task.id, expectedRevision: 1, action: 'claim',
      })).resolves.toMatchObject({ revision: 2, status: 'in_progress' })
      const projections = second.ctx.sessionProjections.snapshot(rootHandle.agent.session).values
      expect(projections.agentTeam).toMatchObject({ enabled: true, tasks: [{ id: task.id, revision: 2 }] })
      expect(second.ctx.agents.get(childId)).toBeUndefined()
      expect(second.adapter.requests).toEqual([])

      await rootHandle.dispose()
      await second.dispose()
    })

    it('restores the Team pause across restart and clears it with an explicit fact', {
      timeout: PERSISTENCE_TEST_TIMEOUT_MS,
    }, async () => {
      const storageRoot = mkdtempSync(join(tmpdir(), `ocean-team-pause-${backend.name.toLowerCase()}-`))
      roots.push(storageRoot)
      const rootId = SessionId(`${backend.name.toLowerCase()}-pause-root`)

      const first = await stack(backend, storageRoot, [])
      const firstLead = await first.ctx.agentLoop.create(rootId, { provider: 'mock', model: 'mock' })
      await first.ctx.agentTeams.setEnabled(firstLead, true)
      await expect(first.ctx.agentTeams.setPaused(firstLead, { paused: true, note: 'holding assignments' }))
        .resolves.toEqual({ paused: true, note: 'holding assignments' })
      await first.dispose()

      const second = await stack(backend, storageRoot, [])
      const rootHandle = await second.ctx.agents.resume({
        resumeSessionId: rootId,
        agentOptions: { provider: 'mock', model: 'mock' },
      })
      expect(second.ctx.agentTeams.isPaused(rootHandle.agent)).toBe(true)
      const checkpoint = second.ctx.sessionProjections.checkpoint(rootHandle.agent.session)
      const state = teamProjectionDefinition.stateSchema.parse(checkpoint['agentTeam']!.val)
      expect(state).toMatchObject({ enabled: true, paused: true, note: 'holding assignments' })
      expect(checkpoint['agentTeam']!.ver).toBe(11)
      await expect(second.ctx.agentTeams.setPaused(rootHandle.agent, { paused: false })).resolves.toEqual({ paused: false })
      expect(second.ctx.agentTeams.isPaused(rootHandle.agent)).toBe(false)
      const history = rootHandle.agent.session.snapshotEvents().filter(event => event.type === 'team/pause')
      expect(history.map(event => event.data)).toEqual([
        { version: 1, paused: true, note: 'holding assignments' },
        { version: 1, paused: false },
      ])
      expect(history.every(event => event.ignorable === undefined)).toBe(true)
      expect(second.adapter.requests).toEqual([])

      await rootHandle.dispose()
      await second.dispose()
    })

    it('restores draft facts across restart and never reports a confirmed chain from reads', {
      timeout: PERSISTENCE_TEST_TIMEOUT_MS,
    }, async () => {
      const storageRoot = mkdtempSync(join(tmpdir(), `ocean-team-draft-${backend.name.toLowerCase()}-`))
      roots.push(storageRoot)
      const rootId = SessionId(`${backend.name.toLowerCase()}-draft-root`)

      const first = await stack(backend, storageRoot, [])
      const firstLead = await first.ctx.agentLoop.create(rootId, { provider: 'mock', model: 'mock' })
      await first.ctx.agentTeams.setEnabled(firstLead, true)
      const task = await first.ctx.agentTeams.createTask(firstLead, { subject: 'drafted result', description: 'owned work' })
      const owned = await first.ctx.agentTeams.updateTask(firstLead, {
        taskId: task.id, expectedRevision: task.revision, action: 'claim',
      })
      const submit = await first.ctx.agentTeams.submitDraftForTool(firstLead, {
        taskId: task.id, expectedTaskRevision: owned.revision, expectedDraftRevision: 0, snapshot: 'inputs and result',
      }, SIGNAL, { begin() {}, recordUnconfirmed: () => false })
      expect(submit.confirmed).toBe(true)
      await first.dispose()

      const second = await stack(backend, storageRoot, [])
      const rootHandle = await second.ctx.agents.resume({
        resumeSessionId: rootId,
        agentOptions: { provider: 'mock', model: 'mock' },
      })
      const view = second.ctx.agentTeams.getDraft(rootHandle.agent, task.id)
      expect(view).toMatchObject({
        taskId: task.id,
        taskRevision: owned.revision,
        draft: { revision: 1, authorId: rootId, snapshot: 'inputs and result' },
        confirmed: false,
      })
      const history = rootHandle.agent.session.snapshotEvents().filter(event => event.type === 'team/draft')
      expect(history).toHaveLength(1)
      expect(history[0]).toMatchObject({ data: { version: 1, fact: { kind: 'submit', draft: { revision: 1 } } } })
      expect(second.adapter.requests).toEqual([])

      await rootHandle.dispose()
      await second.dispose()
    })

    it('restores relay intents across restart and re-drives delivery with the recorded operation id', {
      timeout: PERSISTENCE_TEST_TIMEOUT_MS,
    }, async () => {
      const storageRoot = mkdtempSync(join(tmpdir(), `ocean-team-relay-${backend.name.toLowerCase()}-`))
      roots.push(storageRoot)
      const rootId = SessionId(`${backend.name.toLowerCase()}-relay-root`)

      // The fact's durable origin is written on the root's original writer,
      // the only writer whose strict checkpoint can confirm it. The child's
      // settlement wakes the Lead, so the reconstruction marker for the first
      // intent already joins the restored log here.
      const first = await stack(backend, storageRoot, [
        textResponse('initial teammate answer'),
        textResponse('settlement answer'),
        textResponse('relayed message answer'),
        textResponse('second settlement answer'),
      ])
      const firstLead = await first.ctx.agentLoop.create(rootId, { provider: 'mock', model: 'mock' })
      await first.ctx.agentTeams.setEnabled(firstLead, true)
      const started = await first.ctx.subagents.startActivation({
        provider: 'spawn',
        label: 'relay worker',
        prompt: [{ type: 'text', text: 'finish before restart' }], parent: firstLead,
        signal: SIGNAL,
        delivery: 'caller',
      })
      await vi.waitFor(() => { expect(first.ctx.agents.get(started.childId)).toBeUndefined() }, { timeout: 5_000 })
      const relayed = await first.ctx.agentTeams.sendUserMessage(firstLead, {
        childId: started.childId, text: 'resume the check', delivery: 'queue',
      })
      expect(relayed.delivery.kind).toBe('accepted')
      // The delivered message must reach the child's stored log before the
      // stack disposes: the post-restart repeat resolves against it.
      await vi.waitFor(async () => {
        const stored = await loadStoredSession(first.ctx.get('sessionPersistence')!, started.childId)
        expect(stored.events.some(event => event.type === 'user/message'
          && event.data.source.kind === 'user'
          && 'operationId' in event.data.source
          && event.data.source.operationId === relayed.operationId)).toBe(true)
      }, { timeout: 5_000 })
      // The child's settlement wakes the Lead; wait for the reconstruction
      // marker to reach the Lead's stored log before disposing the stack, so
      // the restored projection carries it deterministically.
      await vi.waitFor(() => {
        expect(firstLead.session.ownEvents()
          .filter(event => event.type === 'user/message')
          .some(event => event.data.source.kind === 'team-user-intent'
            && event.data.source.operationId === relayed.operationId)).toBe(true)
      }, { timeout: 5_000 })
      expect(firstLead.session.ownEvents().filter(event => event.type === 'team/user-intent')).toHaveLength(1)
      await first.dispose()

      const second = await stack(backend, storageRoot, [
        textResponse('child follow-up answer'),
        textResponse('resumed coordinator answer'),
        textResponse('child note answer'),
        textResponse('child second note answer'),
        textResponse('coordinator idle answer'),
      ])
      const rootHandle = await second.ctx.agents.resume({
        resumeSessionId: rootId,
        agentOptions: { provider: 'mock', model: 'mock' },
      })
      // The repeat skips the append, needs no strict checkpoint, and re-drives
      // the delivery onto the cold-restored member under the recorded id.
      const repeat = await second.ctx.agentTeams.sendUserMessage(rootHandle.agent, {
        childId: started.childId, text: 'resume the check', delivery: 'queue', operationId: relayed.operationId,
      })
      expect(repeat).toEqual(relayed)
      const checkpoint = second.ctx.sessionProjections.checkpoint(rootHandle.agent.session)
      expect(checkpoint['agentTeam']!.ver).toBe(11)
      const state = teamProjectionDefinition.stateSchema.parse(checkpoint['agentTeam']!.val)
      expect(state.intents).toEqual([
        { operationId: relayed.operationId, childId: started.childId, childName: 'agent-1', text: 'resume the check' },
      ])
      // The first intent was reconstructed at the stack-1 settlement wake; the
      // restored log carries that marker, so the repeat adds no second copy.
      expect(state.materializedIntents).toEqual([relayed.operationId])
      expect(rootHandle.agent.session.ownEvents().filter(event => event.type === 'team/user-intent')).toHaveLength(1)

      // A new relay on the resumed root cannot strictly confirm: the report is
      // honest, the fact stays visible, and its recorded id re-drives delivery.
      const unconfirmed = await second.ctx.agentTeams.sendUserMessage(rootHandle.agent, {
        childId: started.childId, text: 'hold the handoff', delivery: 'queue',
      }).catch((error: unknown) => error)
      expect(unconfirmed).toBeInstanceOf(TeamError)
      expect((unconfirmed as TeamError).code).toBe('TEAM_USER_INTENT_PERSISTENCE_UNCONFIRMED')
      const recorded = teamProjectionDefinition.stateSchema.parse(
        second.ctx.sessionProjections.checkpoint(rootHandle.agent.session)['agentTeam']!.val,
      ).intents[1]!
      expect(recorded).toMatchObject({ childId: started.childId, text: 'hold the handoff' })
      const redriven = await second.ctx.agentTeams.sendUserMessage(rootHandle.agent, {
        childId: started.childId, text: 'hold the handoff', delivery: 'queue', operationId: recorded.operationId,
      })
      expect(redriven.operationId).toBe(recorded.operationId)
      expect(redriven.delivery.kind).toBe('accepted')
      expect(rootHandle.agent.session.ownEvents().filter(event => event.type === 'team/user-intent')).toHaveLength(2)

      // The coordinator reconstruction survives the restart exactly once per intent.
      rootHandle.agent.followup(createUserMessage({ content: [{ type: 'text', text: 'status?' }], source: { kind: 'user' } }))
      await rootHandle.agent.whenIdle()
      const reconstructions = rootHandle.agent.session.ownEvents()
        .filter(event => event.type === 'user/message')
        .filter(event => event.data.source.kind === 'team-user-intent')
      expect(reconstructions).toHaveLength(2)
      expect(reconstructions.map(event => event.data.source)).toMatchObject([
        { operationId: relayed.operationId }, { operationId: recorded.operationId },
      ])
      expect(teamProjectionDefinition.stateSchema.parse(
        second.ctx.sessionProjections.checkpoint(rootHandle.agent.session)['agentTeam']!.val,
      ).materializedIntents).toEqual([relayed.operationId, recorded.operationId])
      rootHandle.agent.followup(createUserMessage({ content: [{ type: 'text', text: 'again' }], source: { kind: 'user' } }))
      await rootHandle.agent.whenIdle()
      expect(rootHandle.agent.session.ownEvents()
        .filter(event => event.type === 'user/message')
        .filter(event => event.data.source.kind === 'team-user-intent')).toHaveLength(2)
      await rootHandle.dispose()
      await second.dispose()
    })
  })
}
