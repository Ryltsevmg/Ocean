/** A local scripted model drives the shipped coordinator and two independent specialist sessions. */
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import { LlmAdapter, ToolCallId, createUserMessage, type GenerateOptions, type StreamChunk } from '@ocean/ocean-llm'
import { SessionId } from '@ocean/ocean-session'
import { TeamTaskId } from '@ocean/ocean-agent-team'
import { launchWebScaffold } from './scaffold.ts'

const leadId = SessionId('quote-comparison')
const taskId = TeamTaskId('task-1')
const model = { provider: 'teamwork-fixture', model: 'quotes' }
const NO_CUA = fileURLToPath(new URL('./teamwork-quotes.overlay.yml', import.meta.url))

function* invoke(name: string, input: object, index: number): Generator<StreamChunk, void> {
  const id = ToolCallId('call-' + String(index))
  const args = JSON.stringify(input)
  yield { type: 'block-start', index: 0, blockType: 'tool-call' }
  yield { type: 'tool-call-delta', index: 0, id, name, argumentsDelta: args }
  yield { type: 'block-end', index: 0, block: { type: 'tool-call', id, name, arguments: args } }
  yield { type: 'finish', reason: { kind: 'tool-calls' } }
}

function* answer(text: string): Generator<StreamChunk, void> {
  yield { type: 'block-start', index: 0, blockType: 'text' }
  yield { type: 'text-delta', index: 0, text }
  yield { type: 'block-end', index: 0, block: { type: 'text', text } }
  yield { type: 'finish', reason: { kind: 'stop' } }
}

class Quotes extends LlmAdapter {
  override async listModels(provider: string) { return [{ provider, id: model.model, name: 'Quotes' }] }
  readonly errors: string[] = []
  readonly roles = new Map<string, string>()
  afterEdit?: () => void
  private step = 0
  private readonly reads = new Map<string, number>()

  override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    const { messages, sessionId } = options
    const last = messages.at(-1)
    if (last?.role === 'tool' && last.isError) {
      this.errors.push(JSON.stringify(last.content))
      yield* answer('Tool failed')
      return
    }
    const updated = JSON.stringify(messages).includes('B=115')
    const unit = updated ? 115 : 110
    const version = updated ? 2 : 1
    const draft = { task_id: taskId, expected_task_revision: version + 1, expected_draft_revision: version }
    const review = { ...draft, expected_assignment_revision: version }
    if (!sessionId) throw new Error('Missing fixture session')
    if (sessionId === leadId) {
      const n = ++this.step
      switch (n) {
        case 1: return yield* invoke('team_task_create', { subject: 'Compare quotes', description: '40 units, A=100+500 delivery, B=110' }, n)
        case 2: return yield* invoke('teamwork_spawn', {
          name: 'finance', agent_preset: 'teamwork-financier', task_id: taskId, expected_revision: 1,
          description: 'Calculate both totals', prompt: 'Calculate A=100 plus delivery 500 and B=110 for 40 units.',
        }, n)
        case 3: return yield* answer('Awaiting finance')
        case 4: return yield* invoke('teamwork_spawn', {
          name: 'audit', agent_preset: 'teamwork-reviewer', description: 'Check the totals', prompt: 'Wait for a review assignment.',
        }, n)
        case 5: return yield* answer('Awaiting reviewer')
        case 6: case 14: return yield* invoke('team_draft_assign_reviewer', {
          ...review, expected_assignment_revision: version - 1, reviewer: 'audit',
        }, n)
        case 7: case 15: return yield* invoke('send_message', { agent: 'audit', message: 'Check task-1 with B=' + String(unit) }, n)
        case 8: case 16: return yield* answer('Awaiting review')
        case 9: case 17: return yield* invoke('team_draft_accept', {
          ...review, decision: 'accept', summary: updated ? 'A costs less' : 'B costs less',
        }, n)
        case 10: return yield* answer('B costs less')
        case 11: return yield* invoke('team_task_update', {
          task_id: taskId, expected_revision: 2, action: 'edit', description: '40 units, A=100+500 delivery, B=115',
        }, n)
        case 12:
          this.afterEdit?.()
          return yield* invoke('send_message', { agent: 'finance', message: 'Recalculate with B=115' }, n)
        case 13: return yield* answer('Awaiting revision')
        case 18: return yield* invoke('team_task_update', { task_id: taskId, expected_revision: 3, action: 'complete' }, n)
        default: return yield* answer('A costs less')
      }
    }
    const history = JSON.stringify(messages)
    const reviewer = history.includes('Wait for a review assignment')
    this.roles.set(sessionId, reviewer ? 'audit' : 'finance')
    const step = (this.reads.get(sessionId) ?? 0) + 1
    this.reads.set(sessionId, step)
    if (reviewer && step === 1) return yield* answer('Ready to review')
    if (step === (reviewer ? 2 : 1) || step === (reviewer ? 5 : 4)) {
      return yield* invoke(reviewer ? 'team_draft_get' : 'team_task_get', { task_id: taskId }, step)
    }
    if (last?.role === 'tool' && last.toolCallId === 'call-' + String((step - 1)) && step === (reviewer ? (updated ? 6 : 3) : (updated ? 5 : 2))) {
      const a = 40 * 100 + 500
      const b = 40 * unit
      if (reviewer) {
        const observed = JSON.stringify(last.content)
        const valid = observed.includes('A=' + String(a)) && observed.includes('B=' + String(b))
        return yield* invoke('team_draft_review', {
          ...review, verdict: 'Equal at ' + String(500 / (unit - 100)), ...valid ? {} : { blocking: ['Incorrect totals'] },
        }, step)
      }
      return yield* invoke('team_draft_submit', {
        ...draft, expected_draft_revision: version - 1, snapshot: 'A=' + String(a) + ', B=' + String(b) + ', choose ' + (a < b ? 'A' : 'B'),
      }, step)
    }
    yield* answer(reviewer ? 'Review submitted' : 'Totals submitted')
  }
}

it('rechecks the revised price in the existing team before closing the comparison', async () => {
  const scaffold = await launchWebScaffold({ extraOverlayPath: NO_CUA })
  const { ctx } = scaffold
  const fixture = new Quotes()
  try {
    ctx.effect(() => ctx.llm.registerAdapter([model.provider], fixture))
    const preset = 'teamwork-coordinator'
    const handle = await ctx.agents.create({
      sessionId: leadId, meta: { cwd: scaffold.workspaceCwd, agentPreset: preset }, agentOptions: model,
      setup: agentCtx => ctx.agentPresets.mount(agentCtx, preset).then(() => undefined),
    })
    const lead = handle.agent
    const ask = (text: string) => { lead.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] })) }
    ask('Compare 40 units. A=100 plus 500 delivery. B=110 delivered. No purchases.')
    const result = () => ctx.agentTeams.getDraft(lead, taskId)
    await expect.poll(() => fixture.errors[0] ?? ctx.agentTeams.listTasks(lead).length, { timeout: 5000 }).toBe(1)
    await expect.poll(() => fixture.errors[0] ?? result().acceptance?.summary, { timeout: 8000 }).toBe('B costs less')
    await lead.whenIdle()
    expect(result().draft?.snapshot).toBe('A=4500, B=4400, choose B')
    expect(result().review?.verdict).toBe('Equal at 50')
    let edited: ReturnType<typeof result> | undefined
    fixture.afterEdit = () => { edited = result() }
    ask('Correction: B=115 delivered. Check again.')
    await expect.poll(() => fixture.errors[0] ?? ctx.agentTeams.getTask(lead, taskId).status, { timeout: 8000 }).toBe('completed')
    expect(edited).toMatchObject({
      taskRevision: 3, review: { stale: true }, acceptance: { stale: true, draftRevision: 1 },
    })
    expect(result().draft?.snapshot).toBe('A=4500, B=4600, choose A')
    expect(result().acceptance).toMatchObject({ stale: false, draftRevision: 2, summary: 'A costs less' })
    expect([...fixture.roles.values()].sort()).toEqual(['audit', 'finance'])
    await handle.dispose()
  } finally {
    await scaffold.close()
  }
})

it.each([1, 2])('isolates two assessments with project parallelism %i', async (maxParallel) => {
  const scaffold = await launchWebScaffold({ extraOverlayPath: NO_CUA })
  const { ctx } = scaffold
  const requests: GenerateOptions[] = []
  const release = Promise.withResolvers<boolean>()
  class Assessments extends LlmAdapter {
    override async listModels(provider: string) { return [{ provider, id: model.model, name: 'Quotes' }] }
    override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
      requests.push(options)
      const index = requests.length
      await release.promise
      yield* answer('private-estimate-' + String(index))
    }
  }
  try {
    ctx.effect(() => ctx.llm.registerAdapter([model.provider], new Assessments()))
    const workspace = await ctx.workspaceRegistry.create(scaffold.workspaceCwd)
    const sessionId = await ctx.workspaceRegistry.reserveTeamChat(workspace.id)
    const roles = ['teamwork-financier', 'teamwork-reviewer']
    await ctx.workspaceRegistry.setTeamSettings(workspace.id, null, { maxParallel, roles: roles.map(preset => ({ preset })) })
    const preset = 'teamwork-coordinator'
    const handle = await ctx.agents.create({
      sessionId, meta: { cwd: scaffold.workspaceCwd, agentPreset: preset }, agentOptions: model,
      setup: agentCtx => ctx.agentPresets.mount(agentCtx, preset).then(() => undefined),
    })
    const agent = handle.agent
    await workspace.attachSession(sessionId)
    await ctx.agentTeams.createTask(agent, { subject: 'private-board', description: 'prior calculation' })
    const prompt = 'Compare A and B at 40 units with delivery.'
    const run = (second: string) => ctx.tools.execute({
      agent, signal: new AbortController().signal, calls: [{
        type: 'tool-call', id: ToolCallId(second), name: 'teamwork_assess',
        arguments: JSON.stringify({ first: roles[0], second, prompt }),
      }],
    }).then(batch => batch.results[0]!.result)
    expect(ctx.tools.schemas(agent).map(tool => tool.name)).toContain('teamwork_assess')
    expect((await run('teamwork-analyst')).isError).toBe(true)
    expect(requests).toHaveLength(0)
    const pending = run(roles[1]!)
    await expect.poll(() => requests.length).toBe(maxParallel)
    const first = requests[0]!.sessionId!
    await expect(ctx.subagents.sendMessage(agent, first, [{ type: 'text', text: 'private-estimate-injected' }], {
      signal: new AbortController().signal,
    })).rejects.toMatchObject({ code: 'INPUT_CLOSED' })
    release.resolve(true)
    const result = await pending
    expect(result.isError, JSON.stringify(result.content)).toBe(false)
    expect(requests).toHaveLength(2)
    expect(new Set(requests.map(request => request.sessionId)).size).toBe(2)
    for (const request of requests) {
      expect(request.tools ?? []).toEqual([])
      const messages = JSON.stringify(request.messages)
      expect(messages).toContain(prompt)
      expect(messages).not.toMatch(/private-board|private-estimate|Read the assigned task/)
    }
    expect(JSON.stringify(result.content)).toContain('private-estimate-1')
    expect(JSON.stringify(result.content)).toContain('private-estimate-2')
    expect(ctx.agents.list()).toEqual([agent])
    await handle.dispose()
  } finally {
    release.resolve(true)
    await scaffold.close()
  }
})
