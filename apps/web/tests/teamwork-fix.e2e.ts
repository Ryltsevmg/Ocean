/** Exercise isolated writer and reader Sessions against a disposable repository using shipped tools. */
import { execFileSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { LlmAdapter, ToolCallId, type GenerateOptions, type StreamChunk } from '@ocean/ocean-llm'
import { SessionId } from '@ocean/ocean-session'
import { outsideTempWorkspaceParent } from '../../../scripts/snapshot-workspace-parent.ts'
import { launchWebScaffold } from './scaffold.ts'

const model = { provider: 'teamwork-fixture', model: 'fix' }

class Ready extends LlmAdapter {
  override async listModels(provider: string) { return [{ provider, id: model.model, name: 'Fix' }] }
  readonly turns = new Map<SessionId, (action: { name: string; args: string }) => void>()
  readonly outputs = new Map<SessionId, { error: boolean; text: string }>()
  private seq = 0

  override async *stream({ sessionId, signal, messages }: GenerateOptions): AsyncIterable<StreamChunk> {
    if (!sessionId || !signal) throw new Error('missing session or cancellation')
    const last = messages.at(-1)
    if (last?.role === 'tool') this.outputs.set(sessionId, { error: last.isError === true, text: JSON.stringify(last.content) })
    const next = Promise.withResolvers<{ name: string; args: string }>()
    this.turns.set(sessionId, next.resolve)
    const cancel = () => { next.reject(signal.reason) }
    signal.addEventListener('abort', cancel, { once: true })
    try {
      signal.throwIfAborted()
      const { name, args } = await next.promise
      const id = ToolCallId(String(++this.seq))
      yield { type: 'block-start', index: 0, blockType: 'tool-call' }
      yield { type: 'tool-call-delta', index: 0, id, name, argumentsDelta: args }
      yield { type: 'block-end', index: 0, block: { type: 'tool-call', id, name, arguments: args } }
      yield { type: 'finish', reason: { kind: 'tool-calls' } }
    } finally {
      signal.removeEventListener('abort', cancel)
    }
  }
}

it.skipIf(process.platform !== 'darwin').each(['tool', 'card'] as const)('checks both defect cases on the base and revised commits with isolated readers via %s', async (source) => {
  const root = realpathSync(mkdtempSync(join(outsideTempWorkspaceParent(), 'team-fix-')))
  const stateRoot = join(root, 'live')
  const cwd = join(root, 'repository')
  let open: Awaited<ReturnType<typeof launchWebScaffold>> | undefined
  const git = (...args: string[]) => execFileSync('git', [
    '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'core.hooksPath=/dev/null', ...args,
  ], { cwd, encoding: 'utf8', env: { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } }).trim()
  try {
    mkdirSync(cwd)
    open = await launchWebScaffold({ stateRoot })
    const { ctx } = open
    git('init', '--quiet')
    writeFileSync(join(cwd, 'clamp.sh'), 'echo "$1"\n')
    git('add', 'clamp.sh')
    git('commit', '-qm', 'base')
    const base = git('rev-parse', 'HEAD')
    const adapter = new Ready()
    ctx.effect(() => ctx.llm.registerAdapter([model.provider], adapter))
    const preset = 'teamwork-coordinator'
    const handle = await ctx.agents.create({
      sessionId: SessionId('fix-clamp'), meta: { cwd, agentPreset: preset }, agentOptions: model,
      setup: agentCtx => ctx.agentPresets.mount(agentCtx, preset).then(() => undefined),
    })
    const lead = handle.agent
    const signal = AbortSignal.timeout(45000)
    let seq = 0
    const call = async (agent: typeof lead, name: string, input: object) => {
      if (agent !== lead) {
        adapter.outputs.delete(agent.id)
        const send = adapter.turns.get(agent.id)!
        adapter.turns.delete(agent.id)
        send({ name, args: JSON.stringify(input) })
        await expect.poll(() => adapter.turns.has(agent.id), { timeout: 6000, message: name }).toBe(true)
        const result = adapter.outputs.get(agent.id)!
        expect(result.error, name + ' ' + result.text).toBe(false)
        return result.text
      }
      const toolSet = await ctx.tools.resolve({ agent, modelSelection: model, signal })
      try {
        const batch = await ctx.tools.execute({
          agent, toolSet, signal, calls: [{ type: 'tool-call', id: ToolCallId(String(++seq)), name, arguments: JSON.stringify(input) }],
        })
        const result = batch.results[0]!.result
        const text = JSON.stringify(result.content)
        expect(result.isError, name + ' ' + text).toBe(false)
        return text
      } finally {
        toolSet.dispose()
      }
    }
    const task = await ctx.agentTeams.createTask(lead, {
      subject: 'Clamp', description: 'Clamp to [0,10]. Check -1 and 11.', writeScopes: ['clamp.sh'],
    })
    const current = () => ctx.agentTeams.getTask(lead, task.id)
    const spawn = async (name: string, role: string, replace = false) => {
      const prior = new Set(ctx.agents.list())
      await call(lead, 'teamwork_spawn', {
        name, agent_preset: 'teamwork-' + role, description: 'Check bounds', prompt: 'Check both limits.',
        ...role === 'engineer' ? { task_id: task.id, expected_revision: current().revision, replace_writer: replace } : { review_task_id: task.id, review_sha: current().worktree!.headSha },
      })
      const child = ctx.agents.list().find(agent => !prior.has(agent))!
      await expect.poll(() => adapter.turns.has(child.id), { timeout: 6000, message: name }).toBe(true)
      return child
    }
    const fromCard = async (action: 'handoff' | 'review', draftRevision: number, assignmentRevision: number) => {
      const request = { taskId: task.id, action, expectedRevision: current().revision, expectedSha: current().worktree!.headSha,
        draftRevision, assignmentRevision }
      const launch = () => ctx.agentTeams.launchSpecialist(lead, request, signal)
      const pending = launch()
      await expect(launch()).rejects.toMatchObject({ code: 'TEAM_TASK_START_PENDING' })
      const id = await pending
      await expect(launch()).rejects.toMatchObject({ code: 'TEAM_TASK_STALE_REVISION' })
      await expect.poll(() => adapter.turns.has(id), { timeout: 6000 }).toBe(true)
      return ctx.agents.get(id)!
    }
    let writer = await spawn('writer', 'engineer')
    const check = async (reader: typeof lead, expected: string) => {
      const sha = current().worktree!.headSha
      const output = await call(reader, 'bash', {
        command: 'git rev-parse HEAD && echo "bounds=$(bash clamp.sh -1),$(bash clamp.sh 11)"', description: 'Check both bounds',
      })
      expect(output).toContain(sha)
      expect(output).toContain('bounds=' + expected)
    }
    await check(await spawn('before', 'qa'), '-1,11')
    for (const revision of [1, 2]) {
      const fixed = revision === 2
      const code = fixed ? 'echo "$(( $1 < 0 ? 0 : $1 > 10 ? 10 : $1 ))"' : 'echo "$(( $1 < 0 ? 0 : $1 ))"'
      await call(writer, 'bash', { command: `echo '${code}' > clamp.sh`, description: 'Fix bounds' })
      if (!fixed) {
        const original = current()
        writer = source === 'card' ? await fromCard('handoff', 0, 0) : await spawn('replacement', 'engineer', true)
        expect(current().worktree).toEqual({ ...original.worktree, ownerId: writer.id, taskRevision: original.revision + 1 })
        expect(ctx.agents.get(original.ownerId!)).toBeUndefined()
        await check(writer, '0,11')
      }
      const prior = current().worktree!.headSha
      if (!fixed) {
        const launch = ctx.subprocess.spawn.bind(ctx.subprocess)
        let synchronized = false
        const fault = vi.spyOn(ctx.subprocess, 'spawn').mockImplementation((request) => {
          if (synchronized && request.argv.includes('rev-parse')) throw new Error('interrupted after index update')
          if (request.argv.includes('read-tree') && request.argv.includes('-m')) synchronized = true
          return launch(request)
        })
        try {
          await expect(ctx.agentTeams.commitTask(writer, {
            taskId: task.id, expectedRevision: current().revision, expectedSha: prior, files: ['clamp.sh'], message: 'fix: clamp bounds',
          }, signal)).rejects.toMatchObject({ code: 'TEAM_COMMIT_UNCONFIRMED' })
        } finally { fault.mockRestore() }
        const pending = current().worktree!
        expect((await ctx.agentTeams.getRecovery(lead)).tasks).toMatchObject([{ phase: 'attention', reason: 'commit' }])
        expect(pending.commitPendingSha).toBe(git('rev-parse', pending.branch))
        const before = await ctx.agentTeams.getTaskHistory(lead, task.id)
        expect(before.rows[0]).toMatchObject({ kind: 'pendingCommit', detail: pending.commitPendingSha })
        const refs = git('reflog', 'show', '--format=%H', pending.branch)
        await ctx.agentTeams.reconcileCommit(lead, task.id, current().revision)
        expect(current().worktree!.headSha).toBe(pending.commitPendingSha)
        expect(current().worktree!.commitPendingSha).toBeUndefined()
        expect(git('reflog', 'show', '--format=%H', pending.branch)).toBe(refs)
      } else {
        await call(writer, 'team_task_commit', {
          task_id: task.id, expected_revision: current().revision, expected_sha: prior, files: ['clamp.sh'], message: 'fix: clamp bounds',
        })
      }
      const sha = current().worktree!.headSha
      expect(sha).not.toBe(prior)
      expect(git('rev-parse', sha + '^')).toBe(prior)
      expect((await ctx.agentTeams.getRecovery(lead)).tasks).toMatchObject([{ phase: 'running', checkout: 'clean' }])
      if (fixed) expect(ctx.agentTeams.getDraft(lead, task.id).acceptance?.stale).toBe(true)
      const target = { task_id: task.id, expected_task_revision: current().revision }
      await call(writer, 'team_draft_submit', { ...target, expected_draft_revision: revision - 1, snapshot: sha })
      const reviewer = 'review-' + String(revision)
      const cardReview = fixed && source === 'card'
      const reader = cardReview ? await fromCard('review', revision, revision - 1) : await spawn(reviewer, 'code-reviewer')
      const draft = { ...target, expected_draft_revision: revision }
      if (!cardReview) await call(lead, 'team_draft_assign_reviewer', { ...draft, expected_assignment_revision: revision - 1, reviewer })
      await check(reader, fixed ? '0,10' : '0,11')
      if (fixed) await check(await spawn('after', 'qa'), '0,10')
      const review = { ...draft, expected_assignment_revision: revision }
      await call(reader, 'team_draft_review', { ...review, verdict: sha, ...fixed ? {} : { blocking: ['11 exceeds 10'] } })
      await call(lead, 'team_draft_accept', { ...review, decision: fixed ? 'accept' : 'rework', summary: sha })
    }
    await call(lead, 'team_task_update', { action: 'complete', task_id: task.id, expected_revision: current().revision })
    expect(current().status).toBe('completed')
    expect(ctx.agentTeams.getDraft(lead, task.id).acceptance).toMatchObject({ summary: current().worktree!.headSha, stale: false })
    expect(git('rev-parse', 'HEAD')).toBe(base)
    expect(git('status', '--porcelain')).toBe('')
    const { branch, headSha } = current().worktree!
    const repository = 'example/ocean-fixture'
    const repo = { full_name: repository }
    const pr = {
      number: 7, state: 'open', merged_at: null as string | null, draft: false,
      head: { ref: branch, sha: headSha, repo }, base: { ref: 'main', repo },
    }
    const request = { taskId: task.id, expectedRevision: current().revision, expectedSha: headSha, repository, base: 'main' }
    const followUp = await ctx.agentTeams.createTask(lead, { subject: 'Verification notes', description: 'Explain bounds' })
    await call(lead, 'teamwork_spawn', {
      name: 'notes', agent_preset: 'teamwork-scout', description: 'Explain bounds', prompt: 'Describe the cases.',
      task_id: followUp.id, expected_revision: followUp.revision,
    })
    const assignment = ctx.agentTeams.getTask(lead, followUp.id)
    const worker = ctx.agents.get(assignment.ownerId!)!
    await expect.poll(() => adapter.turns.has(worker.id)).toBe(true)
    expect(worker.status).toBe('running')
    await ctx.sessions.flush(worker.session)
    const mutations: string[] = []
    const resolve = vi.spyOn(ctx.subprocess, 'resolveExecutable').mockResolvedValue('/usr/bin/false')
    const transport = vi.spyOn(ctx.subprocess, 'spawn').mockImplementation(({ argv, stdio }) => {
      const endpoint = argv[6] ?? ''
      let text = ''
      let exitCode = 0
      if (argv.includes('config')) text = 'remote.origin.url\nhttps://github.com/' + repository + '.git\0'
      else if (argv.includes('rev-parse')) text = headSha
      else if (argv.includes('ls-remote')) text = mutations.includes('push') ? headSha + '\trefs/heads/' + branch : ''
      else if (argv.includes('push')) mutations.push('push')
      else if (argv[5] === 'POST') {
        mutations.push('create')
        cpSync(stateRoot, join(root, 'creating'), { recursive: true, errorOnExist: true, force: false })
        exitCode = 1
      } else if (argv[5] === 'PUT') {
        mutations.push(JSON.stringify(stdio.stdin))
        cpSync(stateRoot, join(root, 'merging'), { recursive: true, errorOnExist: true, force: false })
        pr.state = 'closed'
        pr.merged_at = '2026-12-12T12:00:00Z'
        exitCode = 1
      } else if (endpoint.includes('/pulls?')) text = JSON.stringify(mutations.includes('create') ? [pr] : [])
      else if (endpoint.endsWith('/pulls/7')) text = JSON.stringify(pr)
      else if (endpoint.includes('/check-runs')) text = JSON.stringify({
        total_count: 1, check_runs: [{ name: 'bounds', head_sha: headSha, status: 'completed', conclusion: 'success' }],
      })
      else if (endpoint.includes('/status')) text = JSON.stringify({ sha: headSha, total_count: 0, state: 'pending', statuses: [] })
      else throw new Error('unexpected fixture command')
      return {
        done: Promise.resolve({ exitCode, signal: null }), terminate: vi.fn(), waitForExit: async () => true,
        stdin: undefined, stdout: undefined, stderr: undefined, control: undefined,
        collected: { stdout: { readFrom: () => ({ text, nextOffset: text.length, lossy: false }) } },
      }
    })
    const remote = transport.getMockImplementation()!
    try {
      const command = (action: 'publish' | 'refresh' | 'merge') => ctx.agentTeams.pullRequest(lead, {
        ...request, action, ...action === 'merge' ? { expectedNumber: 7 } : {},
      }, signal)
      await expect(command('publish')).resolves.toMatchObject({ phase: 'tracking', status: { ci: 'passed', number: 7 } })
      await command('publish')
      expect(mutations).toEqual(['push', 'create'])
      pr.head.sha = base
      await expect(command('merge')).resolves.toMatchObject({ phase: 'changed' })
      expect(mutations).toEqual(['push', 'create'])
      pr.head.sha = headSha
      await command('refresh')
      await expect(command('merge')).resolves.toMatchObject({ phase: 'merged' })
      await command('refresh')
      expect(mutations).toEqual(['push', 'create', JSON.stringify({ data: JSON.stringify({ sha: headSha }) })])
    } finally {
      transport.mockRestore()
      resolve.mockRestore()
    }
    expect(worker.status).toBe('running')
    const original = [...mutations]
    await handle.dispose()
    await open.close()
    open = undefined

    // Boot from the bytes durable at each request, excluding subsequent replies and orderly teardown.
    for (const phase of ['creating', 'merging'] as const) {
      open = await launchWebScaffold({ stateRoot: join(root, phase) })
      const restored = open.ctx
      const replay = new Ready()
      restored.effect(() => restored.llm.registerAdapter([model.provider], replay))
      const result = await restored.sessionController.resolveAgent(lead.id)
      if ('error' in result) throw result.error
      const coordinator = result.agent
      const team = restored.agentTeams
      expect(team.getTask(coordinator, task.id).pull?.phase).toBe(phase)
      expect(team.getTask(coordinator, followUp.id)).toEqual(assignment)
      expect(restored.agents.get(worker.id)).toBeUndefined()
      const history = await team.getTaskHistory(coordinator, task.id)
      expect(history.confirmed).toBe(true)
      expect(history.rows[0]).toMatchObject({ kind: phase, detail: headSha })
      expect(history.rows.some(row => row.kind === 'merged')).toBe(false)
      expect(history.rows.find(row => row.kind === 'accept')?.detail).toBe(headSha)
      expect(history.rows.find(row => row.kind === 'checkout')?.detail).toBe(headSha)
      expect(history.rows.find(row => row.kind === 'head')?.detail).toBe(headSha)
      const lifecycle = history.rows.map(row => row.kind).filter(kind => ['stopping', 'stopped', 'accept', 'rework'].includes(kind))
      expect(lifecycle).toEqual(['accept', 'rework', 'stopped', 'stopping'])
      const report = await team.getRecovery(coordinator)
      expect(report.tasks).toMatchObject([
        { id: task.id, phase: 'attention', reason: 'pull', checkout: 'clean' },
        { id: followUp.id, phase: 'attention', reason: 'inactive' },
      ])
      expect(report.members.filter(member => member.id === worker.id)).toMatchObject([{ phase: 'offline' }])
      expect(team.getDraft(coordinator, task.id).acceptance).toMatchObject({ summary: headSha, stale: false })
      const binary = vi.spyOn(restored.subprocess, 'resolveExecutable').mockResolvedValue('/usr/bin/false')
      const api = vi.spyOn(restored.subprocess, 'spawn').mockImplementation(remote)
      try {
        pr.state = phase === 'creating' ? 'open' : 'closed'
        pr.merged_at = phase === 'creating' ? null : '2026-12-12T12:00:00Z'
        const refresh = () => team.pullRequest(coordinator, { ...request, action: 'refresh' })
        const expected = phase === 'creating' ? 'tracking' : 'merged'
        await expect(refresh()).resolves.toMatchObject({ phase: expected })
        await expect(refresh()).resolves.toMatchObject({ phase: expected })
        expect((await team.getTaskHistory(coordinator, task.id)).rows[0]?.kind).toBe(expected)
        expect(api.mock.calls.every(([command]) => command.argv[5] === 'GET')).toBe(true)
        expect(mutations).toEqual(original)
      } finally {
        api.mockRestore()
        binary.mockRestore()
      }
      expect((await team.getRecovery(coordinator)).tasks[0]?.phase).toBe('completed')
      expect(restored.agents.get(worker.id)).toBeUndefined()
      expect(replay.turns.size).toBe(0)
      await open.close()
      open = undefined
    }
  } finally {
    try { await open?.close() } finally { rmSync(root, { recursive: true, force: true }) }
  }
}, 60000)
