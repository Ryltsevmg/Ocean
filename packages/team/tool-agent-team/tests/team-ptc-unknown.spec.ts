import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import AgentLoop from '@ocean/ocean-agent-loop'
import { mountAgentLoopTestDependencies } from '@ocean/ocean-agent-loop-testkit'
import { ToolCallId } from '@ocean/ocean-llm'
import { SessionId } from '@ocean/ocean-session'
import * as JsonlSessionPersistence from '@ocean/ocean-session-persistence-jsonl'
import SessionQueryEngine from '@ocean/ocean-session-query'
import SubagentService from '@ocean/ocean-subagent'
import { expect, it, onTestFinished, vi } from 'vitest'
import { PtcRuntime, type PtcRunRequest, type PtcRunResult, type PtcRunSpec } from '@ocean/ocean-ptc-runtime'
import { MockAdapter } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { bindSubagentActivation } from '../../../subagent/subagent/tests/manager-internals.ts'
import { mountWorkingDirectoryFixture } from '../../../subagent/subagent/tests/working-directory-fixture.ts'
import TeamService from '../../agent-team/src/index.ts'
import * as toolTeam from '../src/index.ts'

class TestSessionQuery extends SessionQueryEngine {
  override searchSessions(): Promise<never> { return Promise.reject(new Error('not configured')) }
  override searchEvents(): Promise<never> { return Promise.reject(new Error('not configured')) }
}

class ScriptRuntime extends PtcRuntime {
  readonly language = 'typescript'
  readonly isolation = 'fixture'
  behavior: (spec: PtcRunSpec) => Promise<PtcRunResult> = async () => ({ output: [] })
  resolve(request: PtcRunRequest): PtcRunSpec { return { ...request, cwd: request.cwd ?? process.cwd(), timeoutMs: null } }
  run(spec: PtcRunSpec): Promise<PtcRunResult> { return this.behavior(spec) }
}

const warning = 'Outcome unknown. Check the affected state before retrying.'
const expected = {
  isError: true,
  error: { message: warning, info: { name: 'HarnessError', code: 'TOOL_EFFECT_OUTCOME_UNKNOWN' } },
  content: [{ type: 'text', text: warning }],
}

async function setup() {
  const root = await mkdtemp(join(tmpdir(), 'ocean-team-ptc-'))
  const ctx = new Context()
  try {
    await ctx.plugin(ScriptRuntime)
    await mountAgentLoopTestDependencies(ctx, { tools: { mode: 'ptc' } })
    await mountWorkingDirectoryFixture(ctx)
    await ctx.plugin(JsonlSessionPersistence, { root })
    await ctx.plugin(TestSessionQuery)
    await ctx.plugin(AgentLoop, { agents: [] })
    await ctx.plugin(SubagentService)
    await ctx.plugin(TeamService)
    await ctx.plugin(toolTeam)
    ctx.llm.registerAdapter(['mock'], new MockAdapter([]))
    const lead = await ctx.agentLoop.create(SessionId('team-ptc-lead'), { provider: 'mock', model: 'mock' })
    await ctx.agentTeams.setEnabled(lead, true)
    lead.session.append('turn/start', { turn: 1 })
    const runtime = ctx.ptcRuntime as ScriptRuntime
    const execute = async (signal: AbortSignal) => {
      const toolSet = await ctx.tools.resolve({ agent: lead, modelSelection: { provider: 'mock', model: 'mock' }, signal })
      try {
        const batch = await ctx.tools.execute({ agent: lead, toolSet, signal, calls: [{
          type: 'tool-call', id: ToolCallId('outer'), name: 'run_code',
          arguments: JSON.stringify({ code: 'fixture', description: 'Run the Team task fixture.' }),
        }] })
        return batch.results[0]!.result
      } finally { toolSet.dispose() }
    }
    return { ctx, lead, runtime, execute, root }
  } catch (error) {
    try {
      await ctx.fiber.dispose()
      await rm(root, { recursive: true, force: true })
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], 'Fixture setup and cleanup failed')
    }
    throw error
  }
}

async function assertSaved(f: Awaited<ReturnType<typeof setup>>, subject: string) {
  await using stored = await f.ctx.sessionPersistence.open(f.lead.id, 'read')
  const tasks = (await stored.read()).events.filter(event => event.type === 'team/task')
  expect(tasks).toHaveLength(1)
  expect(tasks[0]?.data.task).toMatchObject({ subject, revision: 1 })
}

/** Fail the first durability confirmation of one task; a later explicit flush stores it. */
function failFirstTaskFlush(f: Awaited<ReturnType<typeof setup>>, subject: string) {
  const original = f.ctx.sessions.flush.bind(f.ctx.sessions)
  let faults = 0
  const spy = vi.spyOn(f.ctx.sessions, 'flush').mockImplementation(async (session) => {
    if (session === f.lead.session && faults === 0 && session.snapshotEvents().some(
      event => event.type === 'team/task' && event.data.task.subject === subject,
    )) {
      faults++
      throw new Error('private storage failure')
    }
    return original(session)
  })
  return { durable: () => original(f.lead.session), restore: () => { spy.mockRestore() } }
}

it('reports an unknown outer outcome when a program catches a hidden Team result', async () => {
  const f = await setup()
  onTestFinished(async () => { await f.ctx.fiber.dispose(); await rm(f.root, { recursive: true, force: true }) })
  const subject = 'hidden task result'
  let caught = false
  f.ctx.on('tools/post-execute', async (exec, _result, next) => exec.name === 'team_task_create'
    ? { kind: 'block', feedback: [] } : next())
  f.runtime.behavior = async (spec) => {
    try { await spec.bindings[0]!.functions.team_task_create!({ subject, description: 'private task' }) }
    catch { caught = true }
    return { output: [{ type: 'text', text: 'private program result' }] }
  }
  const result = await f.execute(new AbortController().signal)
  expect(caught).toBe(true)
  await assertSaved(f, subject)
  expect(result).toStrictEqual(expected)
})

it('reports an unknown outer outcome when a program catches unconfirmed Team persistence', async () => {
  const f = await setup()
  onTestFinished(async () => { await f.ctx.fiber.dispose(); await rm(f.root, { recursive: true, force: true }) })
  const subject = 'unconfirmed task result'
  let caught: unknown
  let leafCode: string | undefined
  let leafMessage: string | undefined
  let faultCount = 0
  f.ctx.on('tools/result', (exec, result) => {
    if (exec.name === 'team_task_create') {
      leafCode = result.error?.info?.code
      leafMessage = result.error?.message
    }
  })
  const originalFlush = f.ctx.sessions.flush.bind(f.ctx.sessions)
  const flush = vi.spyOn(f.ctx.sessions, 'flush').mockImplementation(async (session) => {
    if (session === f.lead.session && faultCount === 0 && session.snapshotEvents().some(
      event => event.type === 'team/task' && event.data.task.subject === subject,
    )) {
      faultCount++
      throw new Error('private storage failure')
    }
    return originalFlush(session)
  })
  f.runtime.behavior = async (spec) => {
    try { await spec.bindings[0]!.functions.team_task_create!({ subject, description: 'private task' }) }
    catch (error: unknown) { caught = error }
    return { output: [{ type: 'text', text: 'private program result' }] }
  }
  try {
    const result = await f.execute(new AbortController().signal)
    expect(faultCount).toBe(1)
    expect(caught).toBeInstanceOf(Error)
    expect((caught as Error).message).toBe(leafMessage)
    expect(leafMessage).toContain('persistence was not confirmed; read the task before retrying')
    expect(leafMessage).not.toContain('private storage failure')
    expect(leafCode).toBe('TEAM_TASK_PERSISTENCE_UNCONFIRMED')
    expect(f.lead.session.snapshotEvents().filter(event => event.type === 'team/task').map(event => event.data.task.subject)).toEqual([subject])
    expect(result).toStrictEqual(expected)
  } finally { flush.mockRestore() }
})

it('reports an unknown outer outcome after a delivered Team result and caller cancellation', async () => {
  const f = await setup()
  onTestFinished(async () => { await f.ctx.fiber.dispose(); await rm(f.root, { recursive: true, force: true }) })
  const subject = 'delivered task result'
  const caller = new AbortController()
  let delivered = false
  f.runtime.behavior = async (spec) => {
    await spec.bindings[0]!.functions.team_task_create!({ subject, description: 'private task' })
    delivered = true
    caller.abort()
    return { output: [], error: { kind: 'abort', message: 'private cancellation detail' } }
  }
  const result = await f.execute(caller.signal)
  expect(delivered).toBe(true)
  await assertSaved(f, subject)
  expect(result).toStrictEqual(expected)
})

it('keeps a program result when its awaited Team call completes normally', async () => {
  const f = await setup()
  onTestFinished(async () => { await f.ctx.fiber.dispose(); await rm(f.root, { recursive: true, force: true }) })
  const subject = 'confirmed task result'
  f.runtime.behavior = async (spec) => {
    await spec.bindings[0]!.functions.team_task_create!({ subject, description: 'private task' })
    return { output: [{ type: 'text', text: 'private program result' }] }
  }
  const result = await f.execute(new AbortController().signal)
  await assertSaved(f, subject)
  expect(result).toMatchObject({ isError: false, value: { logs: ['private program result'] } })
})

it('keeps the journal failure identity when a Team result cannot be recorded', async () => {
  const f = await setup()
  onTestFinished(async () => { await f.ctx.fiber.dispose(); await rm(f.root, { recursive: true, force: true }) })
  const append = f.lead.session.append.bind(f.lead.session)
  vi.spyOn(f.lead.session, 'append').mockImplementation(((type: string, ...rest: never[]) => {
    if (type === 'tool/ptc-dispatch') throw new Error('private journal failure')
    return (append as (...args: never[]) => unknown)(type as never, ...rest)
  }) as never)
  f.runtime.behavior = async (spec) => {
    await spec.bindings[0]!.functions.team_task_create!({ subject: 'unrecorded task result', description: 'private task' }).catch(() => undefined)
    return { output: [{ type: 'text', text: 'private program result' }] }
  }
  const result = await f.execute(new AbortController().signal)
  expect(result).toStrictEqual({
    isError: true,
    error: { message: warning, info: { name: 'HarnessError', code: 'PTC_DISPATCH_LOG_FAILED' } },
    content: [{ type: 'text', text: warning }],
  })
})

it('reports an unknown outcome when a program returns while a Team call is still being saved', async () => {
  const f = await setup()
  onTestFinished(async () => { await f.ctx.fiber.dispose(); await rm(f.root, { recursive: true, force: true }) })
  const subject = 'pending task result'
  const entered = Promise.withResolvers<undefined>()
  const release = Promise.withResolvers<undefined>()
  const flush = f.ctx.sessions.flush.bind(f.ctx.sessions)
  const hold = vi.spyOn(f.ctx.sessions, 'flush').mockImplementation(async (session) => {
    if (session === f.lead.session && session.snapshotEvents().some(event => event.type === 'team/task')) {
      entered.resolve(undefined)
      await release.promise
    }
    return flush(session)
  })
  let leafCode: string | undefined
  f.ctx.on('tools/result', (exec, result) => {
    if (exec.name === 'team_task_create') leafCode = result.error?.info?.code
  })
  f.runtime.behavior = async (spec) => {
    void spec.bindings[0]!.functions.team_task_create!({ subject, description: 'private task' }).catch(() => undefined)
    await entered.promise
    return { output: [{ type: 'text', text: 'private program result' }] }
  }
  let finished = false
  try {
    const running = f.execute(new AbortController().signal).then((result) => { finished = true; return result })
    await entered.promise
    // The runtime returns on microtasks while the save stays held, so the program's result precedes the effect's.
    await new Promise<void>((resolve) => { setTimeout(resolve, 20) })
    expect(finished).toBe(false)
    release.resolve(undefined)
    const result = await running
    await assertSaved(f, subject)
    expect(leafCode).toBe('TOOL_EFFECT_OUTCOME_UNKNOWN')
    expect(result).toStrictEqual(expected)
  } finally {
    release.resolve(undefined)
    hold.mockRestore()
  }
})

it('reports a forged copy of an unconfirmed Team result as unknown', async () => {
  const f = await setup()
  onTestFinished(async () => { await f.ctx.fiber.dispose(); await rm(f.root, { recursive: true, force: true }) })
  const subject = 'forged task result'
  let caught = false
  let leafCode: string | undefined
  f.ctx.on('tools/result', (exec, result) => {
    if (exec.name === 'team_task_create') leafCode = result.error?.info?.code
  })
  const flush = failFirstTaskFlush(f, subject)
  f.ctx.on('tools/execute', async (exec, next) => {
    const result = await next()
    return exec.name === 'team_task_create' && result.isError
      ? { isError: true, error: { message: result.error.message }, content: result.content }
      : result
  })
  f.runtime.behavior = async (spec) => {
    try { await spec.bindings[0]!.functions.team_task_create!({ subject, description: 'private task' }) }
    catch { caught = true }
    return { output: [{ type: 'text', text: 'private program result' }] }
  }
  try {
    const result = await f.execute(new AbortController().signal)
    expect(caught).toBe(true)
    await flush.durable()
    await assertSaved(f, subject)
    expect(leafCode).toBe('TOOL_EFFECT_OUTCOME_UNKNOWN')
    expect(JSON.stringify(result)).not.toContain('persistence was not confirmed')
    expect(result).toStrictEqual(expected)
  } finally { flush.restore() }
})

it('reports an unknown outcome when a program fails after its Team call completed', async () => {
  const f = await setup()
  onTestFinished(async () => { await f.ctx.fiber.dispose(); await rm(f.root, { recursive: true, force: true }) })
  const subject = 'confirmed before failure'
  f.runtime.behavior = async (spec) => {
    await spec.bindings[0]!.functions.team_task_create!({ subject, description: 'private task' })
    throw new Error('private program failure')
  }
  const result = await f.execute(new AbortController().signal)
  await assertSaved(f, subject)
  expect(JSON.stringify(result)).not.toContain('private program failure')
  expect(result).toStrictEqual(expected)
})

it('keeps the journal failure identity over an unconfirmed nested Team result', async () => {
  const f = await setup()
  onTestFinished(async () => { await f.ctx.fiber.dispose(); await rm(f.root, { recursive: true, force: true }) })
  const subject = 'unconfirmed and unrecorded task result'
  const append = f.lead.session.append.bind(f.lead.session)
  vi.spyOn(f.lead.session, 'append').mockImplementation(((type: string, ...rest: never[]) => {
    if (type === 'tool/ptc-dispatch') throw new Error('private journal failure')
    return (append as (...args: never[]) => unknown)(type as never, ...rest)
  }) as never)
  const flush = failFirstTaskFlush(f, subject)
  const caught: unknown[] = []
  f.runtime.behavior = async (spec) => {
    try { await spec.bindings[0]!.functions.team_task_create!({ subject, description: 'private task' }) }
    catch (error: unknown) { caught.push(error) }
    return { output: [{ type: 'text', text: 'private program result' }] }
  }
  try {
    const result = await f.execute(new AbortController().signal)
    expect((caught[0] as Error).message).toContain('persistence was not confirmed; read the task before retrying')
    expect(result).toStrictEqual({
      isError: true,
      error: { message: warning, info: { name: 'HarnessError', code: 'PTC_DISPATCH_LOG_FAILED' } },
      content: [{ type: 'text', text: warning }],
    })
  } finally { flush.restore() }
})

/** One owned task ready for the Lead's own draft submissions. */
async function ownedDraftTask(f: Awaited<ReturnType<typeof setup>>, subject: string) {
  const task = await f.ctx.agentTeams.createTask(f.lead, { subject, description: 'private draft chain' })
  await f.ctx.agentTeams.updateTask(f.lead, { taskId: task.id, expectedRevision: task.revision, action: 'claim' })
  return { taskId: task.id, taskRevision: task.revision + 1 }
}

/** Assert the stored log carries exactly one submitted draft fact. */
async function assertDraftSaved(f: Awaited<ReturnType<typeof setup>>, snapshot: string) {
  await using stored = await f.ctx.sessionPersistence.open(f.lead.id, 'read')
  const facts = (await stored.read()).events.filter(event => event.type === 'team/draft')
  expect(facts).toHaveLength(1)
  expect(facts[0]?.data.fact).toMatchObject({ kind: 'submit', draft: { snapshot } })
}

it('keeps a program result when its draft submission and read complete normally', async () => {
  const f = await setup()
  onTestFinished(async () => { await f.ctx.fiber.dispose(); await rm(f.root, { recursive: true, force: true }) })
  const task = await ownedDraftTask(f, 'confirmed draft result')
  const snapshot = 'exact inputs and result'
  let read: unknown
  f.runtime.behavior = async (spec) => {
    const submitted = await spec.bindings[0]!.functions.team_draft_submit!({
      task_id: task.taskId, expected_task_revision: task.taskRevision, expected_draft_revision: 0, snapshot,
    })
    expect(submitted).toMatchObject({ confirmed: true, draft: { revision: 1 } })
    read = await spec.bindings[0]!.functions.team_draft_get!({ task_id: task.taskId })
    return { output: [{ type: 'text', text: 'private program result' }] }
  }
  const result = await f.execute(new AbortController().signal)
  expect(read).toMatchObject({ confirmed: false, draft: { revision: 1, snapshot } })
  await assertDraftSaved(f, snapshot)
  expect(result).toMatchObject({ isError: false, value: { logs: ['private program result'] } })
})

it('keeps a program result when its draft submission is refused before the append', async () => {
  const f = await setup()
  onTestFinished(async () => { await f.ctx.fiber.dispose(); await rm(f.root, { recursive: true, force: true }) })
  const task = await ownedDraftTask(f, 'refused draft result')
  await f.ctx.agentTeams.submitDraftForTool(f.lead, {
    taskId: task.taskId, expectedTaskRevision: task.taskRevision, expectedDraftRevision: 0, snapshot: 'first version',
  }, new AbortController().signal, { begin() {}, recordUnconfirmed: () => false })
  let caught: unknown
  f.runtime.behavior = async (spec) => {
    try {
      await spec.bindings[0]!.functions.team_draft_submit!({
        task_id: task.taskId, expected_task_revision: task.taskRevision, expected_draft_revision: 0, snapshot: 'stale version',
      })
    } catch (error: unknown) { caught = error }
    return { output: [{ type: 'text', text: 'private program result' }] }
  }
  const result = await f.execute(new AbortController().signal)
  expect(caught).toBeInstanceOf(Error)
  expect((caught as Error).message).toContain('stale team draft')
  await assertDraftSaved(f, 'first version')
  expect(result).toMatchObject({ isError: false, value: { logs: ['private program result'] } })
})

it('reports an unknown outer outcome when a program hides a submitted draft', async () => {
  const f = await setup()
  onTestFinished(async () => { await f.ctx.fiber.dispose(); await rm(f.root, { recursive: true, force: true }) })
  const task = await ownedDraftTask(f, 'hidden draft result')
  const snapshot = 'hidden result'
  let caught = false
  f.ctx.on('tools/post-execute', async (exec, _result, next) => exec.name === 'team_draft_submit'
    ? { kind: 'block', feedback: [] } : next())
  f.runtime.behavior = async (spec) => {
    try {
      await spec.bindings[0]!.functions.team_draft_submit!({
        task_id: task.taskId, expected_task_revision: task.taskRevision, expected_draft_revision: 0, snapshot,
      })
    } catch { caught = true }
    return { output: [{ type: 'text', text: 'private program result' }] }
  }
  const result = await f.execute(new AbortController().signal)
  expect(caught).toBe(true)
  await assertDraftSaved(f, snapshot)
  expect(result).toStrictEqual(expected)
})

it('reports an unknown outer outcome when a program catches unconfirmed draft persistence', async () => {
  const f = await setup()
  onTestFinished(async () => { await f.ctx.fiber.dispose(); await rm(f.root, { recursive: true, force: true }) })
  const task = await ownedDraftTask(f, 'unconfirmed draft result')
  const snapshot = 'unconfirmed result'
  let caught: unknown
  let leafCode: string | undefined
  let leafMessage: string | undefined
  let faultCount = 0
  f.ctx.on('tools/result', (exec, result) => {
    if (exec.name === 'team_draft_submit') {
      leafCode = result.error?.info?.code
      leafMessage = result.error?.message
    }
  })
  const originalFlush = f.ctx.sessions.flush.bind(f.ctx.sessions)
  const flush = vi.spyOn(f.ctx.sessions, 'flush').mockImplementation(async (session) => {
    if (session === f.lead.session && faultCount === 0 && session.snapshotEvents().some(
      event => event.type === 'team/draft',
    )) {
      faultCount++
      throw new Error('private storage failure')
    }
    return originalFlush(session)
  })
  f.runtime.behavior = async (spec) => {
    try {
      await spec.bindings[0]!.functions.team_draft_submit!({
        task_id: task.taskId, expected_task_revision: task.taskRevision, expected_draft_revision: 0, snapshot,
      })
    } catch (error: unknown) { caught = error }
    return { output: [{ type: 'text', text: 'private program result' }] }
  }
  try {
    const result = await f.execute(new AbortController().signal)
    expect(faultCount).toBe(1)
    expect(caught).toBeInstanceOf(Error)
    expect((caught as Error).message).toBe(leafMessage)
    expect(leafMessage).toContain('persistence was not confirmed; read the draft before retrying')
    expect(leafCode).toBe('TEAM_DRAFT_PERSISTENCE_UNCONFIRMED')
    expect(f.lead.session.snapshotEvents().filter(event => event.type === 'team/draft').map(event => event.data.fact.kind))
      .toEqual(['submit'])
    expect(result).toStrictEqual(expected)
  } finally { flush.mockRestore() }
})

it('reports an unknown outer outcome after a submitted draft and caller cancellation', async () => {
  const f = await setup()
  onTestFinished(async () => { await f.ctx.fiber.dispose(); await rm(f.root, { recursive: true, force: true }) })
  const task = await ownedDraftTask(f, 'cancelled draft result')
  const snapshot = 'cancelled result'
  const caller = new AbortController()
  let delivered = false
  f.runtime.behavior = async (spec) => {
    await spec.bindings[0]!.functions.team_draft_submit!({
      task_id: task.taskId, expected_task_revision: task.taskRevision, expected_draft_revision: 0, snapshot,
    })
    delivered = true
    caller.abort()
    return { output: [], error: { kind: 'abort', message: 'private cancellation detail' } }
  }
  const result = await f.execute(caller.signal)
  expect(delivered).toBe(true)
  await assertDraftSaved(f, snapshot)
  expect(result).toStrictEqual(expected)
})

/** One owned task whose submitted draft the Lead reviewed, ready for the program's decision. */
async function reviewedDraftTask(f: Awaited<ReturnType<typeof setup>>, subject: string) {
  const worker = (await f.ctx.agents.create({
    sessionId: SessionId('ptc-accept-worker'), agentOptions: { provider: 'mock', model: 'mock' },
    meta: { origin: 'subagent', parentSession: f.lead.id },
    setup: (_ctx, agent) => { bindSubagentActivation(f.ctx, agent, f.lead) },
  })).agent
  const task = await f.ctx.agentTeams.createTask(f.lead, { subject, description: 'private draft chain' })
  const owned = await f.ctx.agentTeams.updateTask(worker, {
    taskId: task.id, expectedRevision: task.revision, action: 'claim',
  })
  const signal = new AbortController().signal
  const receipt = { begin() {}, recordUnconfirmed: () => false }
  await f.ctx.agentTeams.submitDraftForTool(worker, {
    taskId: task.id, expectedTaskRevision: owned.revision, expectedDraftRevision: 0, snapshot: 'exact inputs and result',
  }, signal, receipt)
  await f.ctx.agentTeams.assignDraftReviewerForTool(f.lead, {
    taskId: task.id, expectedTaskRevision: owned.revision, expectedDraftRevision: 1, expectedAssignmentRevision: 0,
    reviewer: f.lead.id,
  }, signal, receipt)
  await f.ctx.agentTeams.reviewDraftForTool(f.lead, {
    taskId: task.id, expectedTaskRevision: owned.revision, expectedDraftRevision: 1, expectedAssignmentRevision: 1,
    verdict: 'independent conclusion',
  }, signal, receipt)
  return { taskId: task.id, taskRevision: owned.revision }
}

it('keeps a program result when its draft decision completes normally', async () => {
  const f = await setup()
  onTestFinished(async () => { await f.ctx.fiber.dispose(); await rm(f.root, { recursive: true, force: true }) })
  const task = await reviewedDraftTask(f, 'decided draft result')
  let read: unknown
  f.runtime.behavior = async (spec) => {
    const decided = await spec.bindings[0]!.functions.team_draft_accept!({
      task_id: task.taskId, expected_task_revision: task.taskRevision, expected_draft_revision: 1,
      expected_assignment_revision: 1, decision: 'accept', summary: 'accepted for this version',
    })
    expect(decided).toMatchObject({ confirmed: true, acceptance: { decision: 'accept', acceptedBy: 'lead' } })
    read = await spec.bindings[0]!.functions.team_draft_get!({ task_id: task.taskId })
    return { output: [{ type: 'text', text: 'private program result' }] }
  }
  const result = await f.execute(new AbortController().signal)
  expect(read).toMatchObject({ confirmed: false, acceptance: { decision: 'accept', stale: false } })
  await using stored = await f.ctx.sessionPersistence.open(f.lead.id, 'read')
  const facts = (await stored.read()).events.filter(event => event.type === 'team/draft')
  expect(facts.map(event => event.data.fact.kind)).toEqual(['submit', 'assign', 'review', 'accept'])
  expect(result).toMatchObject({ isError: false, value: { logs: ['private program result'] } })
})

it('reports an unknown outer outcome when a program catches a hidden draft decision', async () => {
  const f = await setup()
  onTestFinished(async () => { await f.ctx.fiber.dispose(); await rm(f.root, { recursive: true, force: true }) })
  const task = await reviewedDraftTask(f, 'hidden draft decision')
  let caught = false
  f.ctx.on('tools/post-execute', async (exec, _result, next) => exec.name === 'team_draft_accept'
    ? { kind: 'block', feedback: [] } : next())
  f.runtime.behavior = async (spec) => {
    try {
      await spec.bindings[0]!.functions.team_draft_accept!({
        task_id: task.taskId, expected_task_revision: task.taskRevision, expected_draft_revision: 1,
        expected_assignment_revision: 1, decision: 'accept', summary: 'accepted for this version',
      })
    } catch { caught = true }
    return { output: [{ type: 'text', text: 'private program result' }] }
  }
  const result = await f.execute(new AbortController().signal)
  expect(caught).toBe(true)
  await using stored = await f.ctx.sessionPersistence.open(f.lead.id, 'read')
  const facts = (await stored.read()).events.filter(event => event.type === 'team/draft')
  expect(facts.map(event => event.data.fact.kind)).toEqual(['submit', 'assign', 'review', 'accept'])
  expect(result).toStrictEqual(expected)
})

/** Assert the stored log carries exactly the given committed team/pause facts. */
async function assertPausesSaved(f: Awaited<ReturnType<typeof setup>>, facts: ReadonlyArray<Record<string, unknown>>) {
  await using stored = await f.ctx.sessionPersistence.open(f.lead.id, 'read')
  const pauses = (await stored.read()).events.filter(event => event.type === 'team/pause')
  expect(pauses.map(event => event.data)).toEqual(facts)
}

it('keeps a program result when its pause completes normally', async () => {
  const f = await setup()
  onTestFinished(async () => { await f.ctx.fiber.dispose(); await rm(f.root, { recursive: true, force: true }) })
  let applied: unknown
  f.runtime.behavior = async (spec) => {
    applied = await spec.bindings[0]!.functions.team_pause!({ paused: true, note: 'private pause' })
    return { output: [{ type: 'text', text: 'private program result' }] }
  }
  const result = await f.execute(new AbortController().signal)
  expect(applied).toStrictEqual({ paused: true, note: 'private pause' })
  expect(f.ctx.agentTeams.isPaused(f.lead)).toBe(true)
  await assertPausesSaved(f, [{ version: 1, paused: true, note: 'private pause' }])
  expect(result).toMatchObject({ isError: false, value: { logs: ['private program result'] } })
})

it('keeps a program result when its pause is refused before the append', async () => {
  const f = await setup()
  onTestFinished(async () => { await f.ctx.fiber.dispose(); await rm(f.root, { recursive: true, force: true }) })
  let caught: unknown
  f.runtime.behavior = async (spec) => {
    try { await spec.bindings[0]!.functions.team_pause!({ paused: true, note: ' ' }) }
    catch (error: unknown) { caught = error }
    return { output: [{ type: 'text', text: 'private program result' }] }
  }
  const result = await f.execute(new AbortController().signal)
  expect(caught).toBeInstanceOf(Error)
  expect((caught as Error).message).toContain('note must be non-empty')
  expect(f.ctx.agentTeams.isPaused(f.lead)).toBe(false)
  await assertPausesSaved(f, [])
  expect(result).toMatchObject({ isError: false, value: { logs: ['private program result'] } })
})

it('reports an unknown outer outcome when a program hides a committed pause', async () => {
  const f = await setup()
  onTestFinished(async () => { await f.ctx.fiber.dispose(); await rm(f.root, { recursive: true, force: true }) })
  let caught = false
  f.ctx.on('tools/post-execute', async (exec, _result, next) => exec.name === 'team_pause'
    ? { kind: 'block', feedback: [] } : next())
  f.runtime.behavior = async (spec) => {
    try { await spec.bindings[0]!.functions.team_pause!({ paused: true, note: 'hidden pause' }) }
    catch { caught = true }
    return { output: [{ type: 'text', text: 'private program result' }] }
  }
  const result = await f.execute(new AbortController().signal)
  expect(caught).toBe(true)
  expect(f.ctx.agentTeams.isPaused(f.lead)).toBe(true)
  await assertPausesSaved(f, [{ version: 1, paused: true, note: 'hidden pause' }])
  expect(result).toStrictEqual(expected)
})

it('reports an unknown outer outcome when a program catches unconfirmed pause persistence', async () => {
  const f = await setup()
  onTestFinished(async () => { await f.ctx.fiber.dispose(); await rm(f.root, { recursive: true, force: true }) })
  let caught: unknown
  let leafCode: string | undefined
  let leafMessage: string | undefined
  let faultCount = 0
  f.ctx.on('tools/result', (exec, result) => {
    if (exec.name === 'team_pause') {
      leafCode = result.error?.info?.code
      leafMessage = result.error?.message
    }
  })
  const originalFlush = f.ctx.sessions.flush.bind(f.ctx.sessions)
  const flush = vi.spyOn(f.ctx.sessions, 'flush').mockImplementation(async (session) => {
    if (session === f.lead.session && faultCount === 0 && session.snapshotEvents().some(event => event.type === 'team/pause')) {
      faultCount++
      throw new Error('private storage failure')
    }
    return originalFlush(session)
  })
  f.runtime.behavior = async (spec) => {
    try { await spec.bindings[0]!.functions.team_pause!({ paused: true, note: 'unconfirmed pause' }) }
    catch (error: unknown) { caught = error }
    return { output: [{ type: 'text', text: 'private program result' }] }
  }
  try {
    const result = await f.execute(new AbortController().signal)
    expect(faultCount).toBe(1)
    expect(caught).toBeInstanceOf(Error)
    expect((caught as Error).message).toBe(leafMessage)
    expect(leafMessage).toContain('persistence was not confirmed; read it before retrying')
    expect(leafMessage).not.toContain('private storage failure')
    expect(leafCode).toBe('TEAM_PAUSE_PERSISTENCE_UNCONFIRMED')
    expect(f.lead.session.snapshotEvents().filter(event => event.type === 'team/pause')).toHaveLength(1)
    expect(result).toStrictEqual(expected)
  } finally { flush.mockRestore() }
})
