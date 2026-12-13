import { describe, expect, it, onTestFinished } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { createUserMessage } from '@ocean/ocean-llm'
import { buildIntentReconstruction } from '../src/relay.ts'
import SessionStore, { SESSION_FORMAT_VERSION, SessionId, SessionLogOffset, SessionSeq } from '@ocean/ocean-session'
import type { SessionEvent, SessionEventMap, SessionEventType, SessionHeader } from '@ocean/ocean-session'
import SessionProjectionRegistry from '@ocean/ocean-session-projection'
import { teamProjectionDefinition, teamProjectionView } from '../src/projection.ts'
import type { TeamProjectionState, TeamState } from '../src/projection.ts'
import { TeamId, TeamMessageId, TeamOperationId, TeamPlanId, TeamTaskId } from '../src/types.ts'
import type {
  TeamDraftAcceptance,
  TeamDraftAssignment,
  TeamDraftFact,
  TeamDraftReview,
  TeamDraftSnapshot,
  TeamMemberSnapshot,
  TeamMessageSnapshot,
  TeamTaskSnapshot,
  TeamUserIntentSnapshot,
} from '../src/types.ts'

const ROOT = SessionId('team-root')
const TEAM = TeamId(ROOT)
const CHILD = SessionId('child-a')

function event<T extends Extract<SessionEventType, `team/${string}`>>(type: T, data: SessionEventMap[T], seq: SessionSeq): SessionEvent<T> {
  return { type, data, seq, time: seq } as unknown as SessionEvent<T>
}

function project(rootId: SessionId, events: readonly SessionEvent[], inherited = 0): TeamProjectionState {
  let state = teamProjectionDefinition.init({
    version: SESSION_FORMAT_VERSION,
    id: rootId,
    createdAt: 0,
    isSeeded: inherited > 0,
  }, SessionLogOffset(inherited))
  for (const event of events) state = teamProjectionDefinition.apply(state, event)
  return state
}

function teamState(projected: TeamProjectionState): TeamState {
  if (projected.failure !== undefined) throw new Error(projected.failure)
  return projected
}

function projectionState(state: TeamState): TeamProjectionState {
  return { ...state, inheritedEventCount: 0 }
}

function projectTeam(rootId: SessionId, events: readonly SessionEvent[]): TeamState {
  return teamState(project(rootId, events))
}

function member(overrides: Partial<TeamMemberSnapshot> = {}): TeamMemberSnapshot {
  return {
    id: CHILD,
    name: 'worker-a',
    description: 'worker',
    provider: 'spawn',
    context: 'fresh',
    phase: 'provisioning',
    ...overrides,
  }
}

function task(overrides: Partial<TeamTaskSnapshot> = {}): TeamTaskSnapshot {
  return {
    id: TeamTaskId('task-1'),
    revision: 1,
    subject: 'subject',
    description: 'description',
    status: 'pending',
    blockedBy: [],
    writeScopes: [],
    ...overrides,
  }
}

function draftSnapshot(overrides: Partial<TeamDraftSnapshot> = {}): TeamDraftSnapshot {
  return {
    revision: 1,
    taskId: TeamTaskId('task-1'),
    taskRevision: 1,
    authorId: CHILD,
    authorName: 'worker-a',
    snapshot: 'exact inputs, result, and evidence',
    ...overrides,
  }
}

function draftAssignment(overrides: Partial<TeamDraftAssignment> = {}): TeamDraftAssignment {
  return {
    revision: 1,
    taskId: TeamTaskId('task-1'),
    taskRevision: 1,
    draftRevision: 1,
    reviewerId: SessionId('reviewer-b'),
    reviewerName: 'reviewer-b',
    ...overrides,
  }
}

function draftReview(overrides: Partial<TeamDraftReview> = {}): TeamDraftReview {
  return {
    taskId: TeamTaskId('task-1'),
    taskRevision: 1,
    draftRevision: 1,
    assignmentRevision: 1,
    reviewerId: SessionId('reviewer-b'),
    reviewerName: 'reviewer-b',
    verdict: 'independent conclusion',
    ...overrides,
  }
}

function draftAcceptance(overrides: Partial<TeamDraftAcceptance> = {}): TeamDraftAcceptance {
  return {
    taskId: TeamTaskId('task-1'),
    taskRevision: 1,
    draftRevision: 1,
    assignmentRevision: 1,
    decision: 'accept',
    acceptedBy: ROOT,
    acceptedByName: 'lead',
    summary: 'accepted for this version',
    ...overrides,
  }
}

function draftEvent(fact: TeamDraftFact, seq: SessionSeq): SessionEvent<'team/draft'> {
  return event('team/draft', { version: 1, teamId: TEAM, fact }, seq)
}

/** One parent catalog fact for a continuable child. */
function catalog(childId: string, seq: number, description = `${childId} task`): SessionEvent<'subagent/catalog'> {
  return {
    type: 'subagent/catalog',
    seq: SessionSeq(seq),
    time: seq,
    data: { version: 0, childId: SessionId(childId), childCreatedAt: seq, mode: 'continuable', label: description },
  }
}

function message(overrides: Partial<TeamMessageSnapshot> = {}): TeamMessageSnapshot {
  return {
    id: TeamMessageId('message-1'),
    senderId: ROOT,
    senderName: 'lead',
    targetId: CHILD,
    content: [{ type: 'text', text: 'hello' }],
    ...overrides,
  }
}

describe('Agent Teams projection events', () => {
  it('keeps mode and tasks together through explicit selections and legacy task events', () => {
    const initial = project(ROOT, [])
    expect(teamProjectionView(initial)).toEqual({ enabled: false, tasks: [] })
    const legacy = teamProjectionDefinition.apply(initial, event('team/task', {
      version: 2, teamId: TEAM, task: task(),
    }, SessionSeq(0)))
    expect(teamProjectionView(legacy).enabled).toBe(true)
    const off = teamProjectionDefinition.apply(legacy, event('team/mode', { enabled: false }, SessionSeq(1)))
    expect(off.tasks).toBe(legacy.tasks)
    expect(teamProjectionView(off)).toMatchObject({ enabled: false, tasks: [{ id: 'task-1' }] })
    const completed = teamProjectionDefinition.apply(off, event('team/task', {
      version: 2, teamId: TEAM, task: task({ revision: 2, status: 'completed', ownerId: CHILD, ownerName: 'reviewer/checker' }),
    }, SessionSeq(2)))
    expect(teamProjectionView(completed)).toMatchObject({ enabled: false, tasks: [{ status: 'completed' }] })
    const on = teamProjectionDefinition.apply(completed, event('team/mode', { enabled: true }, SessionSeq(3)))
    expect(on.tasks).toBe(completed.tasks)
    expect(teamProjectionView(on)).toMatchObject({ enabled: true, tasks: [{ status: 'completed' }] })
    expect(teamProjectionView(on)).toBe(teamProjectionView(on))
    const failed = teamProjectionDefinition.apply(on, JSON.parse('{"type":"team/mode","seq":4,"data":{"enabled":"yes"}}') as SessionEvent)
    expect(teamProjectionView(failed)).toMatchObject({ enabled: true, failure: 'persisted Agent Teams team/mode payload is invalid' })
    expect(failed.tasks).toBe(on.tasks)
    expect(() => teamProjectionDefinition.stateSchema.parse({ ...on, enabled: 'yes' })).toThrow()
  })

  it('starts a fork with Team disabled and applies only its own mode selection', () => {
    const inherited = event('team/mode', { enabled: true }, SessionSeq(0))
    const fork = project(SessionId('fork'), [inherited], 1)
    expect(teamProjectionView(fork)).toEqual({ enabled: false, tasks: [] })
    const restored = teamProjectionDefinition.stateSchema.parse(JSON.parse(JSON.stringify(fork)))
    const enabled = teamProjectionDefinition.apply(restored, event('team/mode', { enabled: true }, SessionSeq(1)))
    expect(teamProjectionView(enabled).enabled).toBe(true)
  })

  it('applies pause facts with the latest note and filters inherited pauses', () => {
    const initial = project(ROOT, [])
    expect(initial.paused).toBeUndefined()
    const paused = teamProjectionDefinition.apply(initial, event('team/pause', {
      version: 1, paused: true, note: 'hold assignments',
    }, SessionSeq(0)))
    expect(paused).toMatchObject({ paused: true, note: 'hold assignments' })
    expect(paused.tasks).toBe(initial.tasks)
    expect(paused.drafts).toBe(initial.drafts)
    const renamed = teamProjectionDefinition.apply(paused, event('team/pause', {
      version: 1, paused: true, note: 'switching writers',
    }, SessionSeq(1)))
    expect(renamed).toMatchObject({ paused: true, note: 'switching writers' })
    const cleared = teamProjectionDefinition.apply(renamed, event('team/pause', { version: 1, paused: false }, SessionSeq(2)))
    expect(cleared).toMatchObject({ paused: false })
    expect(cleared.note).toBeUndefined()
    // A fork ignores the inherited parent pause and applies only its own facts.
    const fork = project(SessionId('fork'), [
      event('team/pause', { version: 1, paused: true, note: 'parent pause' }, SessionSeq(0)),
    ], 1)
    expect(teamProjectionView(fork)).toEqual({ enabled: false, tasks: [] })
    expect(fork.paused).toBeUndefined()
    const restored = teamProjectionDefinition.stateSchema.parse(JSON.parse(JSON.stringify(fork)))
    const own = teamProjectionDefinition.apply(restored, event('team/pause', { version: 1, paused: true }, SessionSeq(1)))
    expect(own).toMatchObject({ paused: true })
    expect(own.note).toBeUndefined()
  })

  it('rejects duplicate or rewritten intake identities in stored revisions', () => {
    const intakeId = TeamOperationId('project')
    const original = event('team/task', { version: 2, teamId: TEAM, task: task({ intakeId }) }, SessionSeq(0))
    for (const changed of [task({ revision: 2 }), task({ intakeId, id: TeamTaskId('task-2') })]) {
      const next = event('team/task', { version: 2, teamId: TEAM, task: changed }, SessionSeq(1))
      expect(project(ROOT, [original, next]).failure).toContain('inconsistent team intake identity')
    }
  })

  it('requires a local request before stop confirmation and refuses premature resume', () => {
    const request = event('team/stop', { version: 1, phase: 'stopping' }, SessionSeq(0))
    const confirmed = event('team/stop', { version: 1, phase: 'stopped' }, SessionSeq(1))
    expect(project(ROOT, [request, confirmed], 2).stopPhase).toBeUndefined()
    expect(project(ROOT, [request, confirmed], 1).failure).toContain('missing team stop request')
    const resume = event('team/pause', { version: 1, paused: false }, SessionSeq(1))
    expect(project(ROOT, [request, resume]).failure).toContain('team shutdown is unconfirmed')
  })

  it('publishes the latest pause and note in the wire view and rebuilds it when only the pause moves', () => {
    const initial = project(ROOT, [])
    expect(teamProjectionView(initial)).toEqual({ enabled: false, tasks: [] })
    const paused = teamProjectionDefinition.apply(initial, event('team/pause', {
      version: 1, paused: true, note: 'hold assignments',
    }, SessionSeq(0)))
    expect(teamProjectionView(paused)).toEqual({ enabled: false, tasks: [], paused: true, note: 'hold assignments' })
    // The cached view must not survive a pause change that keeps the task collection.
    expect(teamProjectionView(paused)).toBe(teamProjectionView(paused))
    const renamed = teamProjectionDefinition.apply(paused, event('team/pause', {
      version: 1, paused: true, note: 'switching writers',
    }, SessionSeq(1)))
    expect(renamed.tasks).toBe(paused.tasks)
    expect(teamProjectionView(renamed)).toEqual({ enabled: false, tasks: [], paused: true, note: 'switching writers' })
    const cleared = teamProjectionDefinition.apply(renamed, event('team/pause', { version: 1, paused: false }, SessionSeq(2)))
    expect(cleared.tasks).toBe(renamed.tasks)
    expect(teamProjectionView(cleared)).toEqual({ enabled: false, tasks: [], paused: false })
    // The wire schema validates the extended view and rejects an extra field.
    expect(teamProjectionDefinition.wire.viewSchema.parse(teamProjectionView(cleared))).toEqual(teamProjectionView(cleared))
    expect(() => teamProjectionDefinition.wire.viewSchema.parse({ enabled: false, tasks: [], pause: true })).toThrow()
  })

  it('keeps the pause out of a failed wire view but still validates it beside retained tasks', () => {
    const paused = project(ROOT, [event('team/pause', { version: 1, paused: true, note: 'hold' }, SessionSeq(0))])
    const malformed = teamProjectionDefinition.apply(paused, JSON.parse('{"type":"team/mode","seq":1,"data":{"enabled":"yes"}}') as SessionEvent)
    const view = teamProjectionView(malformed)
    expect(view).toMatchObject({ enabled: false, paused: true, note: 'hold', failure: 'persisted Agent Teams team/mode payload is invalid' })
    expect(teamProjectionDefinition.wire.viewSchema.parse(view)).toEqual(view)
  })

  it('records a malformed or unsupported pause payload as a visible failure without aborting Session recovery', () => {
    const malformed = project(ROOT, [
      JSON.parse('{"type":"team/pause","seq":0,"time":0,"data":{"version":1,"paused":"yes"}}') as SessionEvent,
    ])
    expect(malformed.failure).toBe('persisted Agent Teams team/pause payload is invalid')
    expect(malformed.paused).toBeUndefined()
    // Mode selections still apply beside the failure.
    const off = teamProjectionDefinition.apply(malformed, event('team/mode', { enabled: false }, SessionSeq(1)))
    expect(teamProjectionView(off)).toMatchObject({ enabled: false, failure: malformed.failure })
    const unsupported = project(ROOT, [event('team/pause', { version: 2 as 1, paused: true }, SessionSeq(0))])
    expect(unsupported.failure).toBe('persisted Agent Teams team/pause payload is invalid')
  })

  it('rebuilds version-4 checkpoints with the saved mode and historical tasks', async () => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.sessionProjections.register(teamProjectionDefinition)
    const savedTask = event('team/task', { version: 2, teamId: TEAM, task: task() }, SessionSeq(0))
    const oldState = { ...project(ROOT, []), tasks: [task()], nextTaskNumber: 2 }
    for (const records of [[savedTask], [savedTask, event('team/mode', { enabled: false }, SessionSeq(1))]]) {
      const restored = ctx.sessionProjections.restore(
        { agentTeam: { ver: 4, seq: records.at(-1)!.seq, val: oldState } },
        records,
        SessionLogOffset(0),
        { version: SESSION_FORMAT_VERSION, id: ROOT, createdAt: 0, isSeeded: false },
        SessionLogOffset(0),
      )
      const state = teamProjectionDefinition.stateSchema.parse(restored.checkpoint['agentTeam']!.val)
      expect(teamProjectionView(state)).toMatchObject({ enabled: records.length === 1, tasks: [{ id: 'task-1' }] })
    }
  })

  it('rebuilds a version-5 fork checkpoint without inheriting its mode', async () => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.sessionProjections.register(teamProjectionDefinition)
    const forkId = SessionId('fork')
    const records = [event('team/mode', { enabled: true }, SessionSeq(0))]
    const restored = ctx.sessionProjections.restore(
      { agentTeam: { ver: 5, seq: SessionSeq(0), val: {
        enabled: true, id: TeamId(forkId), members: [], tasks: [], messages: [], delivered: [], nextTaskNumber: 1,
      } } },
      records, SessionLogOffset(0),
      { version: SESSION_FORMAT_VERSION, id: forkId, createdAt: 0, isSeeded: true },
      SessionLogOffset(1),
    )
    const state = teamProjectionDefinition.stateSchema.parse(restored.checkpoint['agentTeam']!.val)
    expect(teamProjectionView(state)).toEqual({ enabled: false, tasks: [] })
  })

  it('restores a malformed mode record as a visible failure without aborting Session recovery', async () => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.sessionProjections.register(teamProjectionDefinition)
    const records = [
      event('team/mode', { enabled: true }, SessionSeq(0)),
      JSON.parse('{"type":"team/mode","seq":1,"time":1,"data":{"enabled":"yes"}}') as SessionEvent,
    ]
    const restored = ctx.sessionProjections.restore({}, records, SessionLogOffset(0),
      { version: SESSION_FORMAT_VERSION, id: ROOT, createdAt: 0, isSeeded: false }, SessionLogOffset(0))
    const state = teamProjectionDefinition.stateSchema.parse(restored.checkpoint['agentTeam']!.val)
    expect(teamProjectionView(state)).toEqual({ enabled: true, tasks: [], failure: 'persisted Agent Teams team/mode payload is invalid' })
    const disabled = teamProjectionDefinition.apply(state, event('team/mode', { enabled: false }, SessionSeq(2)))
    expect(teamProjectionView(disabled)).toMatchObject({ enabled: false, failure: state.failure })
    const invalidAgain = teamProjectionDefinition.apply(disabled, records[1]!)
    expect(invalidAgain.failure).toBe(state.failure)
  })

  it('allows disabling tools after a task-board failure without discarding its error', () => {
    const failed = project(ROOT, [
      event('team/task', { version: 2, teamId: TEAM, task: task() }, SessionSeq(0)),
      event('team/task', { version: 2, teamId: TEAM, task: task({ revision: 3 }) }, SessionSeq(1)),
    ])
    const off = teamProjectionDefinition.apply(failed, event('team/mode', { enabled: false }, SessionSeq(2)))
    expect(off.failure).toBe(failed.failure)
    expect(off.tasks).toBe(failed.tasks)
    expect(teamProjectionView(off).enabled).toBe(false)
    expect(teamProjectionView(off).failure).toContain('not contiguous')
  })

  it('enforces task revision continuity', () => {
    const first = event('team/task', { version: 2, teamId: TEAM, task: task() }, SessionSeq(0))
    expect(() => projectTeam(ROOT, [event('team/task', {
      version: 2,
      teamId: TEAM,
      task: task({ revision: 2 }),
    }, SessionSeq(0))])).toThrow(/begin at revision 1/)
    expect(() => projectTeam(ROOT, [first, event('team/task', {
      version: 2,
      teamId: TEAM,
      task: task({ revision: 3 }),
    }, SessionSeq(1))])).toThrow(/revision is not contiguous/)
  })

  it('rejects every invalid persisted task dependency relation', () => {
    const first = event('team/task', { version: 2, teamId: TEAM, task: task() }, SessionSeq(0))
    const second = event('team/task', {
      version: 2,
      teamId: TEAM,
      task: task({
        id: TeamTaskId('task-2'),
        blockedBy: [TeamTaskId('task-1')],
      }),
    }, SessionSeq(1))
    const invalid: Array<{ records: SessionEvent[]; message: RegExp }> = [
      {
        records: [event('team/task', {
          version: 2,
          teamId: TEAM,
          task: task({ blockedBy: [TeamTaskId('missing')] }),
        }, SessionSeq(0))],
        message: /blocker task "missing" .* is missing or deleted/,
      },
      {
        records: [event('team/task', {
          version: 2,
          teamId: TEAM,
          task: task({ blockedBy: [TeamTaskId('task-1')] }),
        }, SessionSeq(0))],
        message: /cannot block itself/,
      },
      {
        records: [first, event('team/task', {
          ...second.data,
          task: { ...second.data.task, blockedBy: [TeamTaskId('task-1'), TeamTaskId('task-1')] },
        }, SessionSeq(1))],
        message: /repeats blocker/,
      },
      {
        records: [first, second, event('team/task', {
          version: 2,
          teamId: TEAM,
          task: task({ revision: 2, blockedBy: [TeamTaskId('task-2')] }),
        }, SessionSeq(2))],
        message: /dependency cycle/,
      },
      {
        records: [first, second, event('team/task', {
          version: 2,
          teamId: TEAM,
          task: task({ revision: 2, status: 'deleted' }),
        }, SessionSeq(2))],
        message: /blocker task "task-1" .* is missing or deleted/,
      },
    ]

    for (const { records, message: expected } of invalid) {
      expect(() => projectTeam(ROOT, records)).toThrow(expected)
    }
  })

  it('folds a published plan into ordinary tasks and refuses repeated or malformed plan events', () => {
    const plan = {
      id: TeamPlanId('plan-1'),
      sourceMessageId: createUserMessage({ content: [], source: { kind: 'user' } }).id,
      request: 'Prepare', goal: 'Ship', criteria: 'Accepted',
    }
    // The event lists the dependent before its dependency.
    const tasks = [task({ blockedBy: [TeamTaskId('task-2')] }), task({ id: TeamTaskId('task-2') })]
    const published = event('team/plan', { version: 1, teamId: TEAM, plan, tasks }, SessionSeq(0))
    const state = projectTeam(ROOT, [published])
    expect(state.plans).toEqual([{ ...plan, taskIds: [TeamTaskId('task-1'), TeamTaskId('task-2')] }])
    expect(state.nextTaskNumber).toBe(3)
    const cyclic = [task({ blockedBy: [TeamTaskId('task-2')] }), task({ id: TeamTaskId('task-2'), blockedBy: [TeamTaskId('task-1')] })]
    expect(() => projectTeam(ROOT, [event('team/plan', { version: 1, teamId: TEAM, plan, tasks: cyclic }, SessionSeq(0))]))
      .toThrow(/lists a dependency cycle/u)
    expect(() => projectTeam(ROOT, [event('team/plan', {
      version: 1, teamId: TEAM, plan, tasks: [task({ blockedBy: [TeamTaskId('task-9')] })],
    }, SessionSeq(0))])).toThrow(/blocker task "task-9" for "task-1" is missing or deleted/u)
    const done = event('team/task', { version: 2, teamId: TEAM, task: task({ revision: 2, status: 'completed' }) }, SessionSeq(1))
    const view = teamProjectionView(projectionState(projectTeam(ROOT, [published, done])))
    expect(view.plans?.[0]).toMatchObject({ ...plan, completed: 1 })
    expect(view.plans?.[0]?.tasks.map(entry => [entry.id, entry.planId, entry.ready]))
      .toEqual([[TeamTaskId('task-1'), plan.id, false], [TeamTaskId('task-2'), plan.id, true]])
    expect(teamProjectionView(projectionState(projectTeam(ROOT, [])))).not.toHaveProperty('plans')
    const foreign = projectTeam(ROOT, [event('team/plan', { version: 1, teamId: TeamId('other'), plan, tasks }, SessionSeq(0))])
    expect(foreign.tasks).toEqual([])
    expect(foreign.plans).toBeUndefined()
    expect(() => projectTeam(ROOT, [published, event('team/plan', { version: 1, teamId: TEAM, plan, tasks }, SessionSeq(1))])).toThrow(/recorded twice/)
    const otherPlan = { ...plan, id: TeamPlanId('plan-2') }
    expect(() => projectTeam(ROOT, [published, event('team/plan', { version: 1, teamId: TEAM, plan: otherPlan, tasks }, SessionSeq(1))]))
      .toThrow(/recorded twice/)
    expect(() => projectTeam(ROOT, [event('team/plan', { version: 2 as 1, teamId: TEAM, plan, tasks }, SessionSeq(0))]))
      .toThrow(/unsupported Agent Teams event version 2/)
    expect(() => projectTeam(ROOT, [event('team/plan', { version: 1, teamId: TEAM, plan, tasks: [] }, SessionSeq(0))]))
      .toThrow(/team\/plan payload is invalid/)
    const extra = { ...plan, taskIds: [] }
    expect(() => projectTeam(ROOT, [event('team/plan', { version: 1, teamId: TEAM, plan: extra, tasks }, SessionSeq(0))]))
      .toThrow(/team\/plan payload is invalid/)
  })

  it('leaves numeric allocation unchanged for a branded nonstandard task id', () => {
    const state = projectTeam(ROOT, [event('team/task', {
      version: 2,
      teamId: TEAM,
      task: task({ id: TeamTaskId('external-task') }),
    }, SessionSeq(0))])
    expect(state.nextTaskNumber).toBe(1)
  })

  it('rejects a persisted numeric task id outside the safe integer range', () => {
    expect(() => projectTeam(ROOT, [event('team/task', {
      version: 2,
      teamId: TEAM,
      task: task({ id: TeamTaskId('task-9007199254740992') }),
    }, SessionSeq(0))])).toThrow(/persisted Agent Teams team\/task payload is invalid/)
  })

  it.each([
    { version: 2, teamId: TEAM, task: { ...task(), blockedBy: [42] } },
    { version: 2, teamId: 42, task: task() },
    { version: 2, teamId: TEAM, task: task(), unexpected: true },
  ])('rejects malformed task payloads: %j', (data) => {
    const record = JSON.parse(JSON.stringify({ type: 'team/task', seq: 0, time: 0, data })) as SessionEvent
    expect(() => projectTeam(ROOT, [record])).toThrow(/team\/task payload is invalid/)
  })

  it('ignores retired roster and mailbox payloads without retaining or rewriting them', () => {
    const state = project(ROOT, [event('team/task', { version: 2, teamId: TEAM, task: task() }, SessionSeq(0))])
    const view = teamProjectionView(state)
    for (const type of ['team/member', 'team/message/queued', 'team/message/delivered']) {
      for (const data of [null, { version: 1, teamId: TEAM }, { version: 2, teamId: TEAM }]) {
        const record = JSON.parse(JSON.stringify({ type, seq: 1, time: 1, data })) as SessionEvent
        const before = JSON.stringify(record)
        expect(teamProjectionDefinition.apply(state, record)).toBe(state)
        expect(teamProjectionView(state)).toBe(view)
        expect(JSON.stringify(record)).toBe(before)
      }
    }
    expect(Object.keys(teamProjectionDefinition.stateSchema.parse(state)).sort()).toEqual([
      'drafts', 'enabled', 'id', 'inheritedEventCount', 'intents', 'materializedIntents', 'nextTaskNumber', 'progress', 'tasks',
    ])
  })

  it('rebuilds version-6 state and restores saved owner names through current checkpoint suffixes', async () => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.sessionProjections.register(teamProjectionDefinition)
    const header: SessionHeader = { version: SESSION_FORMAT_VERSION, id: ROOT, createdAt: 0, isSeeded: false }
    const records = [
      event('team/member', { version: 2, teamId: TEAM, member: member({ phase: 'active' }) }, SessionSeq(0)),
      event('team/message/delivered', { version: 2, teamId: TEAM, messageId: TeamMessageId('message-1'), targetId: CHILD }, SessionSeq(1)),
      event('team/task', { version: 2, teamId: TEAM, task: task() }, SessionSeq(2)),
      event('team/mode', { enabled: false }, SessionSeq(3)),
      event('team/message/queued', { version: 2, teamId: TEAM, message: message() }, SessionSeq(4)),
      event('team/task', { version: 2, teamId: TEAM, task: task({ revision: 2, status: 'completed', ownerId: CHILD, ownerName: 'reviewer/checker' }) }, SessionSeq(5)),
    ]
    const oldState = {
      ...project(ROOT, []), members: [member()], messages: [message()], delivered: [],
      failure: 'teammate "worker-a" must begin provisioning',
    }
    const full = ctx.sessionProjections.restore({}, records, SessionLogOffset(0), header, SessionLogOffset(0))
    const rebuilt = ctx.sessionProjections.restore(
      { agentTeam: { ver: 6, seq: SessionSeq(3), val: oldState } },
      records, SessionLogOffset(0), header, SessionLogOffset(0),
    )
    expect(rebuilt).toEqual(full)
    const prefix = ctx.sessionProjections.restore({}, records.slice(0, 4), SessionLogOffset(0), header, SessionLogOffset(0))
    const suffix = ctx.sessionProjections.restore(prefix.checkpoint, records.slice(4), SessionLogOffset(4), header, SessionLogOffset(0))
    expect(suffix).toEqual(full)
    const state = teamProjectionDefinition.stateSchema.parse(full.checkpoint['agentTeam']!.val)
    expect(state).toEqual({
      id: TEAM, inheritedEventCount: 0, enabled: false, nextTaskNumber: 2, drafts: [], intents: [], materializedIntents: [],
      progress: [{ id: task().id, originalCriteria: task().description, worked: 5, completed: 5 }],
      tasks: [task({ revision: 2, status: 'completed', ownerId: CHILD, ownerName: 'reviewer/checker' })],
    })
    expect(full.checkpoint['agentTeam']!.ver).toBe(21)
    expect(teamProjectionView(state)).toMatchObject({ enabled: false, tasks: [{ status: 'completed' }] })
  })

  it('rebuilds version-7 through version-20 checkpoints and reuses version-21 checkpoints without owner names', async () => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.sessionProjections.register(teamProjectionDefinition)
    const header: SessionHeader = { version: SESSION_FORMAT_VERSION, id: ROOT, createdAt: 0, isSeeded: false }
    const historicalTask = task({ ownerId: CHILD, status: 'in_progress' })
    const records = [
      event('team/mode', { enabled: true }, SessionSeq(0)),
      event('team/task', { version: 2, teamId: TEAM, task: historicalTask }, SessionSeq(1)),
      event('team/task', {
        version: 2, teamId: TEAM,
        task: task({ revision: 2, status: 'completed', ownerId: CHILD, ownerName: 'reviewer/checker' }),
      }, SessionSeq(2)),
    ]
    const rebuilt = ctx.sessionProjections.restore(
      { agentTeam: { ver: 7, seq: SessionSeq(1), val: {
        id: TEAM, inheritedEventCount: 0, enabled: true, nextTaskNumber: 2, tasks: [historicalTask],
      } } },
      records, SessionLogOffset(0), header, SessionLogOffset(0),
    )
    const full = ctx.sessionProjections.restore({}, records, SessionLogOffset(0), header, SessionLogOffset(0))
    expect(rebuilt).toEqual(full)
    expect(rebuilt.checkpoint['agentTeam']!.ver).toBe(21)
    // A version-8 checkpoint without acceptance facts rebuilds to version 10 without backfilling.
    const stale = ctx.sessionProjections.restore(
      { agentTeam: { ver: 8, seq: SessionSeq(1), val: {
        id: TEAM, inheritedEventCount: 0, enabled: true, nextTaskNumber: 2, drafts: [], tasks: [historicalTask],
      } } },
      records, SessionLogOffset(0), header, SessionLogOffset(0),
    )
    expect(stale).toEqual(full)
    // A version-9 checkpoint without pause facts rebuilds to version 10 without backfilling.
    const ninth = ctx.sessionProjections.restore(
      { agentTeam: { ver: 9, seq: SessionSeq(1), val: {
        id: TEAM, inheritedEventCount: 0, enabled: true, nextTaskNumber: 2, drafts: [], tasks: [historicalTask],
      } } },
      records, SessionLogOffset(0), header, SessionLogOffset(0),
    )
    expect(ninth).toEqual(full)
    // A version-10 checkpoint without relay facts rebuilds to version 11 without backfilling.
    const tenth = ctx.sessionProjections.restore(
      { agentTeam: { ver: 10, seq: SessionSeq(1), val: {
        id: TEAM, inheritedEventCount: 0, enabled: true, nextTaskNumber: 2, drafts: [], tasks: [historicalTask],
      } } },
      records, SessionLogOffset(0), header, SessionLogOffset(0),
    )
    expect(tenth).toEqual(full)
    // A version-21 checkpoint without owner names reuses without backfilling; the
    // wire view carries ownerName only when the stored task recorded it.
    const checkpoint = { agentTeam: { ver: 21, seq: SessionSeq(1), val: {
      progress: [{ id: historicalTask.id, originalCriteria: historicalTask.description, worked: 1 }],
      id: TEAM, inheritedEventCount: 0, enabled: true, nextTaskNumber: 2,
      drafts: [], intents: [], materializedIntents: [], tasks: [historicalTask],
    } } }
    // A version-20 checkpoint without plan records rebuilds to version 21 without backfilling.
    for (const ver of [11, 12, 13, 14, 15, 16, 17, 18, 19, 20]) {
      const old = { agentTeam: { ...checkpoint.agentTeam, ver } }
      expect(ctx.sessionProjections.restore(old, records, SessionLogOffset(0), header, SessionLogOffset(0))).toEqual(full)
    }
    expect(ctx.sessionProjections.restoreFloor(checkpoint)).toBe(1)
    const cached = ctx.sessionProjections.viewCheckpoint(checkpoint)
    expect(cached.agentTeam).toMatchObject({ tasks: [{ ownerId: CHILD }] })
    expect(cached.agentTeam?.tasks[0]).not.toHaveProperty('ownerName')
    const restored = ctx.sessionProjections.restore(checkpoint, records.slice(1), SessionLogOffset(1), header, SessionLogOffset(0))
    expect(restored).toEqual(full)
    expect(restored.snapshot.values.agentTeam).toMatchObject({ tasks: [{ ownerName: 'reviewer/checker' }] })
    const invalid = { agentTeam: { ...checkpoint.agentTeam, val: {
      ...checkpoint.agentTeam.val, tasks: [task({ ownerName: 'reviewer' })],
    } } }
    expect(ctx.sessionProjections.viewCheckpoint(invalid)).not.toHaveProperty('agentTeam')
    expect(() => ctx.sessionProjections.restore(
      invalid, records.slice(1), SessionLogOffset(1), header, SessionLogOffset(0),
    )).toThrow(/ownerName requires ownerId/)
  })

  it('rebuilds a version-9 checkpoint with the replayed pause and resumes a version-10 checkpoint suffix', async () => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.sessionProjections.register(teamProjectionDefinition)
    const header: SessionHeader = { version: SESSION_FORMAT_VERSION, id: ROOT, createdAt: 0, isSeeded: false }
    const records = [
      event('team/mode', { enabled: true }, SessionSeq(0)),
      event('team/pause', { version: 1, paused: true, note: 'hold assignments' }, SessionSeq(1)),
      event('team/pause', { version: 1, paused: false }, SessionSeq(2)),
    ]
    const full = ctx.sessionProjections.restore({}, records, SessionLogOffset(0), header, SessionLogOffset(0))
    const rebuilt = ctx.sessionProjections.restore(
      { agentTeam: { ver: 9, seq: SessionSeq(0), val: {
        id: TEAM, inheritedEventCount: 0, enabled: true, tasks: [], drafts: [], nextTaskNumber: 1,
      } } },
      records, SessionLogOffset(0), header, SessionLogOffset(0),
    )
    expect(rebuilt).toEqual(full)
    const state = teamProjectionDefinition.stateSchema.parse(full.checkpoint['agentTeam']!.val)
    expect(state).toMatchObject({ enabled: true, paused: false })
    expect(state.note).toBeUndefined()
    // A checkpoint taken before the pause facts replays only the suffix.
    const prefix = ctx.sessionProjections.restore({}, records.slice(0, 1), SessionLogOffset(0), header, SessionLogOffset(0))
    const suffix = ctx.sessionProjections.restore(prefix.checkpoint, records.slice(1), SessionLogOffset(1), header, SessionLogOffset(0))
    expect(suffix).toEqual(full)
    // The stored version-10 checkpoint carries the latest pause and note.
    const pausedCheckpoint = ctx.sessionProjections.restore(
      {}, records.slice(0, 2), SessionLogOffset(0), header, SessionLogOffset(0),
    ).checkpoint
    expect(pausedCheckpoint['agentTeam']!.ver).toBe(21)
    expect(teamProjectionDefinition.stateSchema.parse(pausedCheckpoint['agentTeam']!.val))
      .toMatchObject({ paused: true, note: 'hold assignments' })
    const resumed = ctx.sessionProjections.restore(pausedCheckpoint, records.slice(2), SessionLogOffset(2), header, SessionLogOffset(0))
    expect(resumed).toEqual(full)
  })

  it('replays draft facts and keeps superseded assignments and reviews as history', () => {
    const base = [
      event('team/task', { version: 2, teamId: TEAM, task: task() }, SessionSeq(0)),
      draftEvent({ kind: 'submit', draft: draftSnapshot() }, SessionSeq(1)),
      draftEvent({ kind: 'assign', assignment: draftAssignment() }, SessionSeq(2)),
      draftEvent({ kind: 'review', review: draftReview() }, SessionSeq(3)),
      draftEvent({ kind: 'accept', acceptance: draftAcceptance() }, SessionSeq(4)),
    ]
    const current = teamState(project(ROOT, base))
    expect(current.drafts).toEqual([{
      taskId: 'task-1',
      draft: draftSnapshot(),
      assignment: draftAssignment(),
      review: draftReview(),
      acceptance: draftAcceptance(),
    }])
    const repeated = teamState(project(ROOT, [
      ...base, draftEvent({ kind: 'review', review: draftReview() }, SessionSeq(5)),
    ]))
    expect(repeated.drafts[0]).toMatchObject({ acceptance: draftAcceptance(), decisionSuperseded: true })
    const resubmitted = teamState(project(ROOT, [
      ...base,
      event('team/task', { version: 2, teamId: TEAM, task: task({ revision: 2, status: 'completed', ownerId: CHILD }) }, SessionSeq(5)),
      draftEvent({ kind: 'submit', draft: draftSnapshot({ revision: 2, taskRevision: 2 }) }, SessionSeq(6)),
    ]))
    expect(resubmitted.drafts[0]).toEqual({
      taskId: 'task-1',
      draft: draftSnapshot({ revision: 2, taskRevision: 2 }),
      assignment: draftAssignment(),
      review: draftReview(),
      // The decision stays as history; it no longer applies to the new version.
      acceptance: draftAcceptance(),
    })
    const reassigned = teamState(project(ROOT, [
      ...base,
      event('team/task', { version: 2, teamId: TEAM, task: task({ revision: 2, status: 'completed', ownerId: CHILD }) }, SessionSeq(5)),
      draftEvent({ kind: 'submit', draft: draftSnapshot({ revision: 2, taskRevision: 2 }) }, SessionSeq(6)),
      draftEvent({ kind: 'assign', assignment: draftAssignment({ revision: 2, taskRevision: 2, draftRevision: 2 }) }, SessionSeq(7)),
    ]))
    expect(reassigned.drafts[0]).toEqual({
      taskId: 'task-1',
      draft: draftSnapshot({ revision: 2, taskRevision: 2 }),
      assignment: draftAssignment({ revision: 2, taskRevision: 2, draftRevision: 2 }),
      review: draftReview(),
      acceptance: draftAcceptance(),
    })
  })

  it('invalidates an open card on another review of the same assignment without publishing the review body', () => {
    const state = project(ROOT, [
      event('team/task', { version: 2, teamId: TEAM, task: task() }, SessionSeq(0)),
      draftEvent({ kind: 'submit', draft: draftSnapshot() }, SessionSeq(1)),
      draftEvent({ kind: 'assign', assignment: draftAssignment() }, SessionSeq(2)),
      draftEvent({ kind: 'review', review: draftReview() }, SessionSeq(3)),
    ])
    const prior = teamProjectionView(state)
    const current = teamProjectionDefinition.apply(state, draftEvent({ kind: 'review', review: draftReview() }, SessionSeq(4)))
    expect(teamProjectionView(current)).toEqual({ ...prior, draftSeq: 4 })
    expect(prior.draftSeq).toBe(3)
    expect(teamProjectionView(current)).not.toHaveProperty('drafts')
  })

  it('keeps unrelated task events from touching draft facts and preserves wire views', () => {
    const state = teamState(project(ROOT, [
      event('team/task', { version: 2, teamId: TEAM, task: task() }, SessionSeq(0)),
      draftEvent({ kind: 'submit', draft: draftSnapshot() }, SessionSeq(1)),
    ]))
    const mode = teamProjectionDefinition.apply(projectionState(state), event('team/mode', { enabled: false }, SessionSeq(2)))
    expect(mode.drafts).toBe(state.drafts)
    expect(teamProjectionView(mode).tasks).toEqual(teamProjectionView(projectionState(state)).tasks)
    const paused = teamProjectionDefinition.apply(projectionState(state), event('team/pause', { version: 1, paused: true }, SessionSeq(3)))
    expect(paused.drafts).toBe(state.drafts)
    expect(paused.tasks).toBe(state.tasks)
    expect(teamProjectionView(paused).tasks).toEqual(teamProjectionView(projectionState(state)).tasks)
  })

  it('rejects a damaged draft fact order loudly', () => {
    const base = [event('team/task', { version: 2, teamId: TEAM, task: task() }, SessionSeq(0))]
    const damaged: Array<{ records: SessionEvent[]; message: RegExp }> = [
      {
        records: [event('team/task', { version: 2, teamId: TEAM, task: task() }, SessionSeq(0)), draftEvent({ kind: 'submit', draft: draftSnapshot({ revision: 2 }) }, SessionSeq(1))],
        message: /team draft "task-1" must begin at revision 1/,
      },
      {
        records: [...base, draftEvent({ kind: 'submit', draft: draftSnapshot() }, SessionSeq(1)), draftEvent({ kind: 'submit', draft: draftSnapshot({ revision: 3 }) }, SessionSeq(2))],
        message: /team draft "task-1" revision is not contiguous/,
      },
      {
        records: [...base, draftEvent({ kind: 'assign', assignment: draftAssignment() }, SessionSeq(1))],
        message: /team draft assignment names missing draft for task "task-1"/,
      },
      {
        records: [...base, draftEvent({ kind: 'submit', draft: draftSnapshot() }, SessionSeq(1)), draftEvent({ kind: 'assign', assignment: draftAssignment({ revision: 2 }) }, SessionSeq(2))],
        message: /team draft assignment "task-1" must begin at revision 1/,
      },
      {
        records: [...base, draftEvent({ kind: 'submit', draft: draftSnapshot() }, SessionSeq(1)), draftEvent({ kind: 'assign', assignment: draftAssignment() }, SessionSeq(2)), draftEvent({ kind: 'assign', assignment: draftAssignment({ revision: 3 }) }, SessionSeq(3))],
        message: /team draft assignment "task-1" revision is not contiguous/,
      },
      {
        records: [...base, draftEvent({ kind: 'submit', draft: draftSnapshot() }, SessionSeq(1)), draftEvent({ kind: 'assign', assignment: draftAssignment() }, SessionSeq(2)), draftEvent({ kind: 'review', review: draftReview({ assignmentRevision: 2 }) }, SessionSeq(3))],
        message: /team draft review does not match the current assignment revision of task "task-1"/,
      },
      {
        records: [...base, draftEvent({ kind: 'review', review: draftReview() }, SessionSeq(1))],
        message: /team draft review does not match the current (draft|assignment) revision of task "task-1"/,
      },
      {
        records: [...base, draftEvent({ kind: 'accept', acceptance: draftAcceptance() }, SessionSeq(1))],
        message: /team draft acceptance does not match the current draft revision of task "task-1"/,
      },
      {
        records: [...base, draftEvent({ kind: 'submit', draft: draftSnapshot() }, SessionSeq(1)), draftEvent({ kind: 'accept', acceptance: draftAcceptance() }, SessionSeq(2))],
        message: /team draft acceptance does not match the current assignment of task "task-1"/,
      },
      {
        records: [...base, draftEvent({ kind: 'submit', draft: draftSnapshot() }, SessionSeq(1)), draftEvent({ kind: 'assign', assignment: draftAssignment() }, SessionSeq(2)), draftEvent({ kind: 'accept', acceptance: draftAcceptance() }, SessionSeq(3))],
        message: /team draft acceptance does not match the current review of task "task-1"/,
      },
      {
        records: [
          ...base,
          draftEvent({ kind: 'submit', draft: draftSnapshot() }, SessionSeq(1)),
          draftEvent({ kind: 'assign', assignment: draftAssignment() }, SessionSeq(2)),
          draftEvent({ kind: 'review', review: draftReview() }, SessionSeq(3)),
          draftEvent({ kind: 'submit', draft: draftSnapshot({ revision: 2 }) }, SessionSeq(4)),
          draftEvent({ kind: 'accept', acceptance: draftAcceptance() }, SessionSeq(5)),
        ],
        message: /team draft acceptance does not match the current draft revision of task "task-1"/,
      },
      {
        records: [...base, draftEvent({ kind: 'submit', draft: draftSnapshot({ taskId: TeamTaskId('missing') }) }, SessionSeq(1))],
        message: /team draft fact names missing task "missing"/,
      },
    ]
    for (const { records, message: expected } of damaged) {
      expect(() => projectTeam(ROOT, records)).toThrow(expected)
    }
  })

  it.each([
    { version: 1, teamId: TEAM, fact: { kind: 'submit', draft: draftSnapshot(), extra: true } },
    { version: 2, teamId: TEAM, fact: { kind: 'submit', draft: draftSnapshot() } },
    { version: 1, teamId: TEAM, fact: { kind: 'submit', draft: { ...draftSnapshot(), authorName: '' } } },
    { version: 1, teamId: TEAM, fact: { kind: 'unknown', draft: draftSnapshot() } },
    { version: 1, teamId: TEAM, fact: { kind: 'accept', acceptance: { ...draftAcceptance(), decision: 'maybe' } } },
    { version: 1, teamId: TEAM, fact: { kind: 'accept', acceptance: { ...draftAcceptance(), extra: true } } },
  ])('rejects malformed draft payloads: %j', (data) => {
    const record = JSON.parse(JSON.stringify({ type: 'team/draft', seq: 0, time: 0, data })) as SessionEvent
    const state = project(ROOT, [event('team/task', { version: 2, teamId: TEAM, task: task() }, SessionSeq(0)), record])
    // A wrong event version fails the version selector before payload validation.
    expect(state.failure).toMatch(/team\/draft payload is invalid|unsupported Agent Teams event version/)
  })

  it('records unsupported event versions without applying them', () => {
    const invalid = event('team/task', {
      version: 1 as 2,
      teamId: TEAM,
      task: task(),
    }, SessionSeq(0))
    const later = event('team/task', {
      version: 2,
      teamId: TEAM,
      task: task(),
    }, SessionSeq(1))
    const state = project(ROOT, [invalid, later])
    expect(state.failure).toMatch(/unsupported Agent Teams event version 1/)
    expect(state.tasks).toEqual([])
  })

  it('isolates unsupported inherited Team records from the current Team', () => {
    const inherited = event('team/task', {
      version: 1 as 2,
      teamId: TeamId('ancestor'),
      task: task(),
    }, SessionSeq(0))
    const projected = project(ROOT, [inherited])
    expect(projected.failure).toBeUndefined()
    expect(teamState(projected).tasks).toEqual([])
  })

  it('ignores malformed current-version records inherited from another Team', () => {
    const inherited = event('team/task', {
      version: 2,
      teamId: TeamId('ancestor'),
      task: task(),
    }, SessionSeq(0))
    Reflect.set(inherited.data.task, 'subject', 42)
    expect(projectTeam(ROOT, [inherited]).tasks).toEqual([])
  })

  it('leaves subagent catalog events to their owning projection', () => {
    const state = project(ROOT, [])
    const next = teamProjectionDefinition.apply(state, catalog('child', 0))
    expect(next).toBe(state)
    expect(teamProjectionView(next)).toEqual({ enabled: false, tasks: [] })
  })

  describe('copy-on-write state and client view', () => {
    const memberEvent = event('team/member', { version: 2, teamId: TEAM, member: member() }, SessionSeq(0))
    const taskEvent = event('team/task', { version: 2, teamId: TEAM, task: task() }, SessionSeq(1))
    const queuedEvent = event('team/message/queued', { version: 2, teamId: TEAM, message: message() }, SessionSeq(2))
    const deliveredEvent = event('team/message/delivered', {
      version: 2, teamId: TEAM, messageId: TeamMessageId('message-1'), targetId: CHILD,
    }, SessionSeq(3))

    it('keeps unrelated events unchanged and replaces tasks without mutating prior state', () => {
      const initial = project(ROOT, [])
      expect(teamProjectionDefinition.apply(initial, catalog('child', 0))).toBe(initial)
      const withTask = teamProjectionDefinition.apply(initial, taskEvent)
      expect(withTask).not.toBe(initial)
      expect(withTask.tasks).not.toBe(initial.tasks)
      expect(initial.tasks).toEqual([])
      for (const record of [memberEvent, queuedEvent, deliveredEvent]) {
        expect(teamProjectionDefinition.apply(withTask, record)).toBe(withTask)
      }
    })

    it('enters failure through a new state that keeps the last valid collections', () => {
      const valid = project(ROOT, [memberEvent, taskEvent])
      const failed = teamProjectionDefinition.apply(valid, event('team/task', {
        version: 1 as 2, teamId: TEAM, task: task(),
      }, SessionSeq(2)))
      expect(failed).not.toBe(valid)
      expect(valid.failure).toBeUndefined()
      expect(failed.failure).toMatch(/unsupported Agent Teams event version 1/)
      expect(failed.tasks).toBe(valid.tasks)
      expect(teamProjectionDefinition.apply(failed, queuedEvent)).toBe(failed)
    })

    it('views non-deleted derived tasks and reuses the view across historical records', () => {
      const activeMember = event('team/member', { version: 2, teamId: TEAM, member: member({ phase: 'active' }) }, SessionSeq(1))
      const claimed = event('team/task', {
        version: 2, teamId: TEAM, task: task({ revision: 2, status: 'in_progress', ownerId: CHILD, writeScopes: ['src'] }),
      }, SessionSeq(2))
      const blocked = event('team/task', {
        version: 2, teamId: TEAM, task: task({ id: TeamTaskId('task-2'), blockedBy: [TeamTaskId('task-1')], writeScopes: ['src/web'] }),
      }, SessionSeq(3))
      const leadOwned = event('team/task', {
        version: 2, teamId: TEAM, task: task({ id: TeamTaskId('task-3'), revision: 1, status: 'in_progress', ownerId: ROOT }),
      }, SessionSeq(4))
      const deleted = event('team/task', {
        version: 2, teamId: TEAM, task: task({ id: TeamTaskId('task-3'), revision: 2, status: 'deleted', ownerId: ROOT }),
      }, SessionSeq(5))
      const state = project(ROOT, [memberEvent, activeMember, taskEvent, claimed, blocked, leadOwned, deleted])
      const view = teamProjectionView(state)
      expect(teamProjectionDefinition.wire.viewSchema.parse(view)).toEqual(view)
      expect(view).toEqual({
        enabled: true,
        tasks: [
          {
            id: 'task-1', revision: 2, subject: 'subject', description: 'description', status: 'in_progress',
            blockedBy: [], writeScopes: ['src'], ownerId: CHILD, ready: false, writeScopeWarnings: [],
          },
          {
            id: 'task-2', revision: 1, subject: 'subject', description: 'description', status: 'pending',
            blockedBy: ['task-1'], writeScopes: ['src/web'], ready: false, writeScopeWarnings: ['write scopes overlap with task-1'],
          },
        ],
      })
      expect(view).not.toHaveProperty('failure')
      expect(teamProjectionView(state)).toBe(view)

      const withMail = teamProjectionDefinition.apply(state, { ...queuedEvent, seq: SessionSeq(6) })
      expect(teamProjectionView(withMail)).toBe(view)
      const withMember = teamProjectionDefinition.apply(withMail, event('team/member', {
        version: 2, teamId: TEAM, member: member({ id: SessionId('child-b'), name: 'worker-b' }),
      }, SessionSeq(7)))
      expect(teamProjectionView(withMember)).toBe(view)
      expect(withMember).toBe(state)
    })

    it('publishes the failure with the last valid tasks', () => {
      const state = project(ROOT, [memberEvent, taskEvent, event('team/task', {
        version: 1 as 2, teamId: TEAM, task: task(),
      }, SessionSeq(2))])
      const view = teamProjectionView(state)
      expect(view.failure).toMatch(/unsupported Agent Teams event version 1/)
      expect(view).not.toHaveProperty('members')
      expect(view.tasks).toHaveLength(1)
      expect(teamProjectionDefinition.wire.viewSchema.parse(view)).toEqual(view)
    })

    it('drives live agentTeam publications per Session through the projection registry', async () => {
      const ctx = new Context()
      onTestFinished(() => ctx.fiber.dispose())
      await ctx.plugin(SessionStore)
      await ctx.plugin(SessionProjectionRegistry)
      await ctx.sessionProjections.register(teamProjectionDefinition)
      const published: Array<{ session: SessionId; key: string; value: unknown }> = []
      ctx.sessionProjections.onChanged((session, key, value) => {
        published.push({ session: session.id, key, value })
      })
      const lead = ctx.sessions.create(ROOT)
      const other = ctx.sessions.create(SessionId('other-root'))
      expect(ctx.sessionProjections.snapshot(lead).values['agentTeam']).toEqual({
        enabled: false,
        tasks: [],
      })

      lead.append('team/task', taskEvent.data)
      expect(published).toHaveLength(1)
      expect(published[0]).toMatchObject({
        session: ROOT,
        key: 'agentTeam',
        value: { tasks: [{ id: 'task-1', ready: true }] },
      })

      lead.append('team/message/queued', queuedEvent.data)
      lead.append('turn/start', { turn: 1 })
      expect(published).toHaveLength(1)

      other.append('team/task', { version: 2, teamId: TeamId(other.id), task: task() })
      expect(published).toHaveLength(2)
      expect(published[1]).toMatchObject({
        session: other.id,
        value: { tasks: [{ id: 'task-1' }] },
      })
      expect(ctx.sessionProjections.snapshot(lead).values['agentTeam']).toMatchObject({
        tasks: [{ id: 'task-1' }],
      })
    })
  })
})

it('rejects a persisted owner name without an owner id', () => {
  const state = project(ROOT, [event('team/task', {
    version: 2, teamId: TEAM, task: task({ ownerName: 'reviewer' }),
  }, SessionSeq(0))])
  expect(state.failure).toContain('payload is invalid')
  expect(state.tasks).toEqual([])
})

describe('User relay intents', () => {
  const intent = (overrides: Partial<TeamUserIntentSnapshot> = {}): TeamUserIntentSnapshot => ({
    operationId: TeamOperationId('op-1'),
    childId: CHILD,
    childName: 'worker-a',
    text: 'fix the flake first',
    ...overrides,
  })

  function marker(operationId: TeamOperationId, seq: SessionSeq): SessionEvent {
    return {
      type: 'user/message',
      surfaceOp: 'append',
      data: buildIntentReconstruction(intent({ operationId })),
      seq,
      time: seq,
    }
  }

  it('records intents in journal order and marks their reconstruction markers', () => {
    const state = projectTeam(ROOT, [
      event('team/mode', { enabled: true }, SessionSeq(0)),
      event('team/user-intent', { version: 1, teamId: TEAM, intent: intent() }, SessionSeq(1)),
      marker(TeamOperationId('op-1'), SessionSeq(2)),
    ])
    expect(state.intents).toEqual([intent()])
    expect(state.materializedIntents).toEqual([TeamOperationId('op-1')])
    // The wire view stays free of relay state.
    expect(teamProjectionView(projectionState(state))).not.toHaveProperty('intents')
  })

  it('rejects a repeated operation id and a marker for an unknown operation loudly', () => {
    const duplicated = project(ROOT, [
      event('team/user-intent', { version: 1, teamId: TEAM, intent: intent() }, SessionSeq(0)),
      event('team/user-intent', { version: 1, teamId: TEAM, intent: intent() }, SessionSeq(1)),
    ])
    expect(duplicated.failure).toContain('recorded twice')
    const orphan = project(ROOT, [marker(TeamOperationId('op-9'), SessionSeq(0))])
    expect(orphan.failure).toContain('missing operation')
  })

  it('tolerates a repeated reconstruction marker as idempotent', () => {
    const state = projectTeam(ROOT, [
      event('team/user-intent', { version: 1, teamId: TEAM, intent: intent() }, SessionSeq(0)),
      marker(TeamOperationId('op-1'), SessionSeq(1)),
      marker(TeamOperationId('op-1'), SessionSeq(2)),
    ])
    expect(state.materializedIntents).toEqual([TeamOperationId('op-1')])
  })

  it('filters inherited intents and markers from a fork prefix and applies its own suffix', () => {
    const inherited = [
      event('team/user-intent', { version: 1, teamId: TEAM, intent: intent() }, SessionSeq(0)),
      marker(TeamOperationId('op-1'), SessionSeq(1)),
    ]
    const forked = teamState(project(ROOT, [...inherited, event('team/user-intent', {
      version: 1, teamId: TEAM, intent: intent({ operationId: TeamOperationId('op-2') }),
    }, SessionSeq(2))], 2))
    expect(forked.intents.map(intent => intent.operationId)).toEqual([TeamOperationId('op-2')])
    expect(forked.materializedIntents).toEqual([])
  })

  it('ignores relay intents of another Team and plain user messages', () => {
    const state = projectTeam(ROOT, [
      event('team/user-intent', { version: 1, teamId: TeamId(SessionId('other-root')), intent: intent() }, SessionSeq(0)),
      {
        type: 'user/message',
        surfaceOp: 'append',
        data: createUserMessage({ content: [{ type: 'text', text: 'direct input' }], source: { kind: 'user' } }),
        seq: SessionSeq(1),
        time: 1,
      },
    ])
    expect(state.intents).toEqual([])
    expect(state.materializedIntents).toEqual([])
  })

  it('rejects a malformed intent payload and an unsupported version without aborting recovery', () => {
    const malformed = project(ROOT, [
      JSON.parse(JSON.stringify({ type: 'team/user-intent', seq: 1, time: 1, data: { version: 1, teamId: TEAM, intent: { operationId: 'op-1', text: 'no child' } } })) as SessionEvent,
    ])
    expect(malformed.failure).toContain('payload is invalid')
    expect(malformed.tasks).toEqual([])
    const unsupported = project(ROOT, [
      JSON.parse(JSON.stringify({ type: 'team/user-intent', seq: 1, time: 1, data: { version: 2, teamId: TEAM, intent: intent() } })) as SessionEvent,
    ])
    expect(unsupported.failure).toContain('unsupported Agent Teams event version 2')
  })
})

describe('writer checkout recovery', () => {
  const assigned = task({ status: 'in_progress', ownerId: CHILD, writeScopes: ['src'] })
  const assignment = event('team/task', { version: 2, teamId: TEAM, task: assigned }, SessionSeq(0))
  const worktree = {
    taskId: assigned.id, taskRevision: 1, ownerId: CHILD,
    repository: '/repo', path: '/repo/.git/ocean-team-abc', branch: 'codex/team-' + 'c'.repeat(32),
    baseSha: 'a'.repeat(40), headSha: 'a'.repeat(40),
  }
  const created = event('team/worktree', { version: 1, teamId: TEAM, worktree }, SessionSeq(1))

  it('retains an uncertain publication through replay and rejects an unrelated commit', () => {
    const completed = event('team/task', {
      version: 2, teamId: TEAM, task: { ...assigned, revision: 2, status: 'completed' },
    }, SessionSeq(2))
    const pull = {
      taskId: assigned.id, taskRevision: 2, repository: 'company/example', base: 'main', headSha: worktree.headSha, phase: 'publishing',
    } as const
    const intent = event('team/pull', { version: 1, teamId: TEAM, pull }, SessionSeq(3))
    const state = project(ROOT, [assignment, created, completed, intent])
    expect(teamProjectionView(state).tasks[0]?.pull).toEqual(pull)
    expect(teamProjectionDefinition.stateSchema.parse(JSON.parse(JSON.stringify(state)))).toEqual(state)
    expect(teamProjectionDefinition.wire.viewSchema.parse(teamProjectionView(state))).toEqual(teamProjectionView(state))
    for (const invalid of [{ headSha: 'f'.repeat(40) }, { taskRevision: 1 }, { repository: '../other' }, { base: 'main..other' }]) {
      const bad = event('team/pull', { version: 1, teamId: TEAM, pull: { ...pull, ...invalid } }, SessionSeq(4))
      expect(teamProjectionDefinition.apply(state, bad).failure).toMatch(/pull/u)
    }
  })

  it('restores review checkouts for the recorded task and commit only', () => {
    const checkout = { taskId: assigned.id, headSha: worktree.headSha, reviewerId: SessionId('reviewer') }
    const record = event('team/review-checkout', { version: 1, teamId: TEAM, checkout }, SessionSeq(2))
    const state = project(ROOT, [assignment, created, record])
    expect(state.reviewCheckouts).toEqual([checkout])
    expect(teamProjectionDefinition.stateSchema.parse(JSON.parse(JSON.stringify(state)))).toEqual(state)
    expect(project(ROOT, [assignment, record]).failure).toMatch(/checkout/u)
    expect(project(ROOT, [assignment, created, record, record]).failure).toMatch(/checkout/u)
    const moved = event('team/worktree', {
      version: 1, teamId: TEAM, worktree: { ...worktree, headSha: 'd'.repeat(40) },
    }, SessionSeq(3))
    expect(teamProjectionDefinition.apply(state, moved).reviewCheckouts).toEqual([])
    expect(project(ROOT, [assignment, created, moved, record]).failure).toMatch(/checkout/u)
  })

  it('projects a checkpoint suffix without repeating Git and drops the active checkout on owner loss', () => {
    const initial = project(ROOT, [assignment])
    expect(teamProjectionView(initial).tasks[0]).not.toHaveProperty('worktree')
    const started = teamProjectionDefinition.apply(initial, created)
    expect(teamProjectionView(started).tasks[0]?.worktree).toEqual(worktree)
    expect(teamProjectionDefinition.wire.viewSchema.parse(teamProjectionView(started))).toEqual(teamProjectionView(started))
    const checkpoint = teamProjectionDefinition.stateSchema.parse(JSON.parse(JSON.stringify(started)))
    const revised = event('team/worktree', {
      version: 1, teamId: TEAM, worktree: { ...worktree, headSha: 'b'.repeat(40), pullRequest: 'https://example.org/pull/1' },
    }, SessionSeq(2))
    const restored = teamProjectionDefinition.apply(checkpoint, revised)
    expect(restored).toEqual(project(ROOT, [assignment, created, revised]))
    expect(teamProjectionView(restored).tasks[0]?.worktree).toEqual(revised.data.worktree)
    const released = teamProjectionDefinition.apply(restored, event('team/task', {
      version: 2, teamId: TEAM, task: task({ revision: 2 }),
    }, SessionSeq(3)))
    expect(teamProjectionView(released).tasks[0]).not.toHaveProperty('worktree')
    expect(released.worktrees).toEqual([])
  })

  it('rejects mismatched owners and invalid Git facts without replacing a valid checkout', () => {
    for (const change of [{ taskRevision: 2 }, { ownerId: ROOT }, { branch: '--bad' }, { headSha: 'HEAD' }, { path: '../repo' }]) {
      const invalid = event('team/worktree', { version: 1, teamId: TEAM, worktree: { ...worktree, ...change } }, SessionSeq(2))
      const state = project(ROOT, [assignment, created, invalid])
      expect(state.failure).toMatch(/worktree/u)
      expect(state.worktrees).toEqual([worktree])
    }
    expect(project(SessionId('other'), [assignment, created]).worktrees).toBeUndefined()
  })
})
