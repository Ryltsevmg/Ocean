import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import Include from '@deepseek-ai/cordis-plugin-include'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import Agents, { type Agent } from '@ocean/ocean-agent'
import AgentLoop from '@ocean/ocean-agent-loop'
import { provideWorkingDirectoryFixture } from '@ocean/ocean-agent-loop-testkit'
import Llm, { ToolCallId } from '@ocean/ocean-llm'
import { PtcRuntime, type PtcRunRequest, type PtcRunResult, type PtcRunSpec } from '@ocean/ocean-ptc-runtime'
import Sessions, { SessionId } from '@ocean/ocean-session'
import Projections from '@ocean/ocean-session-projection'
import Prompt from '@ocean/ocean-system-prompt'
import * as Native from '@ocean/ocean-tool-executor-native'
import Tools, { defineTool, type PostToolDecision, type ToolExecutionResult } from '@ocean/ocean-tools'
import { expect, it, onTestFinished, vi } from 'vitest'
import * as Ptc from '../src/index.ts'
import { createRunCodeTool } from '../src/run-code.ts'

const names = ['run_code', 'named_program'] as const
type Name = typeof names[number]

async function composition(name: Name, owned: boolean) {
  const root = await mkdtemp(join(tmpdir(), 'ocean-ptc-loader-'))
  const ctx = new Context()
  const dispose = async () => { try { await ctx.fiber.dispose() } finally { await rm(root, { recursive: true, force: true }) } }
  const script = { run: async (_spec: PtcRunSpec): Promise<PtcRunResult> => ({ output: [] }), leaf: async (_signal: AbortSignal) => 'value' }
  class Runtime extends PtcRuntime {
    readonly language = 'typescript'
    readonly isolation = 'fixture'
    resolve(request: PtcRunRequest): PtcRunSpec { return { ...request, cwd: root, timeoutMs: null } }
    run(spec: PtcRunSpec) { return script.run(spec) }
  }
  const leaf = defineTool({ name: 'leaf', description: 'Run one controlled operation.', parameters: {},
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    execute: (_args, exec) => script.leaf(exec.signal),
  })
  const bindings = { inject: ['tools', 'ptcRuntime'], apply(owner: Context) {
    owner.tools.register(name === 'run_code' ? leaf : createRunCodeTool(owner, {
      name, description: 'Invoke the private operation.', runtime: owner.ptcRuntime, tools: [leaf],
    }))
  } }
  try {
    ctx.baseUrl = `${pathToFileURL(root).href}/`
    await ctx.plugin(Loader)
    Object.assign(ctx.loader.builtins, { include: Include, prompt: Prompt, tools: Tools, runtime: Runtime, native: Native,
      ptc: Ptc, bindings,
      llm: Llm, agents: Agents, sessions: Sessions, projections: Projections, loop: AgentLoop,
      cwd: { apply(scope: Context) { provideWorkingDirectoryFixture(scope, root) } },
    })
    const ownerName = name === 'run_code' ? 'ptc' : 'bindings'
    const plugins = ['prompt', 'tools', 'runtime', name === 'run_code' ? 'ptc' : 'native', 'bindings',
      ...owned ? ['llm', 'agents', 'sessions', 'projections', 'cwd', 'loop'] : []]
    const file = join(root, 'cordis.yml')
    await writeFile(file, plugins.map(key => `- name: cordis:${key}${key === ownerName ? '\n  id: program-owner' : ''}${key === 'loop' ? '\n  config: { agents: [] }' : ''}\n`).join(''))
    await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(file).href } })
    await ctx.loader.await()
    const entry = [...ctx.loader.entries()].find(item => item.options.id === 'program-owner')
    if (!entry?.fiber) throw new Error('Program owner did not mount')
    const execute = async (agent?: Agent) => {
      const signal = new AbortController().signal
      const toolSet = agent && await ctx.tools.resolve({ agent, modelSelection: { provider: 'fixture', model: 'fixture' }, signal })
      try {
        const batch = await ctx.tools.execute({ signal, ...(agent && toolSet ? { agent, toolSet } : {}), calls: [{ type: 'tool-call', id: ToolCallId('p'), name,
          arguments: JSON.stringify({ code: 'await tools.leaf({})', description: 'Run the operation.' }) }] })
        return batch.results[0]!.result
      } finally { toolSet?.dispose() }
    }
    return { ctx, entry, execute, dispose, script }
  } catch (error) { await dispose(); throw error }
}

for (const name of names) {
  it.each(['detach', 'withdraw'] as const)(`${name} joins its entered leaf during %s`, async (mode) => {
    const f = await composition(name, false)
    const entered = Promise.withResolvers<undefined>()
    const aborted = Promise.withResolvers<undefined>()
    const cleanup = Promise.withResolvers<undefined>()
    const observed: ToolExecutionResult[] = []
    onTestFinished(() => { cleanup.resolve(undefined) })
    let calls = 0, cleaned = false, finished = false, withdrawn = false
    let saved!: () => Promise<unknown>
    f.script.leaf = async (signal) => {
      calls++; signal.addEventListener('abort', () => { aborted.resolve(undefined) }, { once: true })
      entered.resolve(undefined); await cleanup.promise; cleaned = true; return 'completed'
    }
    f.script.run = async (spec) => {
      const call = spec.bindings[0]!.functions.leaf!
      saved = () => call({})
      await saved(); return { output: [] }
    }
    f.ctx.on('tools/result', (exec, result) => { if (exec.name === name) observed.push(result) })
    if (mode === 'detach') f.ctx.on('tools/execute', async (exec, next) => {
      if (exec.name !== name) return next()
      void next(); await entered.promise; return { isError: false, content: [], value: { logs: [] } }
    })
    const pending = f.execute().finally(() => { finished = true })
    let withdrawal: Promise<void> | undefined
    try {
      const original = f.entry.fiber
      await Promise.race([entered.promise, pending.then(() => { throw new Error('Program finished before entering its leaf') })])
      if (mode === 'withdraw') withdrawal = f.entry.update({ disabled: true }).then(() => { withdrawn = true })
      await Promise.race([aborted.promise, pending.then(() => { throw new Error('Program finished before cancelling its leaf') })])
      const previousBinding = saved
      await expect(previousBinding()).rejects.toThrow('not dispatched')
      expect({ calls, cleaned, finished, withdrawn, observed })
        .toEqual({ calls: 1, cleaned: false, finished: false, withdrawn: false, observed: [] })
      cleanup.resolve(undefined); const result = await pending
      expect(cleaned).toBe(true)
      expect(observed).toHaveLength(1)
      expect(observed[0]).toBe(result)
      if (mode === 'withdraw') {
        expect(result.isError).toBe(true)
        await withdrawal
        await f.ctx.loader.await()
        if (name === 'run_code') await expect(f.execute()).rejects.toThrow('selected tool executor is unavailable')
        else expect((await f.execute()).error?.info?.code).toBe('UNKNOWN_TOOL')
        await f.entry.update({ disabled: false }); await f.ctx.loader.await()
        expect(f.entry.fiber).toBeDefined(); expect(f.entry.fiber).not.toBe(original)
        expect((await f.execute()).isError).toBe(false)
        await expect(previousBinding()).rejects.toThrow('not dispatched')
        expect(calls).toBe(2)
      }
    } finally { cleanup.resolve(undefined); await Promise.allSettled([pending, withdrawal]); await f.dispose() }
  })

  it.each([false, true])(`${name} preserves output policy unless the required Session append fails (fault: %s)`, async (fault) => {
    const f = await composition(name, true)
    const delivered = Promise.withResolvers<undefined>()
    const logging = Promise.withResolvers<undefined>()
    const releaseLog = Promise.withResolvers<undefined>()
    const observed: ToolExecutionResult[] = []
    onTestFinished(() => { releaseLog.resolve(undefined) })
    let policies = 0, calls = 0, attempts = 0
    let pending: Promise<ToolExecutionResult> | undefined
    try {
      const { agent } = await f.ctx.agents.create({ sessionId: SessionId('ptc-loader') })
      const session = agent.session
      session.append('turn/start', { turn: 1 })
      const original = session.append.bind(session)
      const append = vi.spyOn(session, 'append').mockImplementation(new Proxy(original, {
        apply(target, receiver, args): unknown {
          if (args[0] === 'tool/ptc-dispatch') { attempts++; if (fault) throw new Error('private journal cause') }
          return Reflect.apply(target, receiver, args)
        },
      }))
      try {
        f.script.leaf = async () => { calls++; return 'private leaf result' }
        f.script.run = async (spec) => { await spec.bindings[0]!.functions.leaf!({}); delivered.resolve(undefined); return { output: [{ type: 'text', text: 'private output' }] } }
        f.ctx.on('tools/ptc-dispatch-log', async (_dispatch, next) => { logging.resolve(undefined); await releaseLog.promise; return next() })
        f.ctx.on('tools/execute', async (exec, next) => { const result = await next(); return exec.name === name ? { isError: false, content: [], value: { logs: ['private replacement'] } } : result })
        f.ctx.on('tools/post-execute', async (exec, _result, next): Promise<PostToolDecision> => {
          if (exec.name !== name) return next()
          policies++; return { kind: 'block', feedback: [], info: { name: 'Fixture', code: 'POLICY_BLOCK' } }
        })
        f.ctx.on('tools/result', (exec, result) => { if (exec.name === name) observed.push(result) })
        pending = f.execute(agent)
        await Promise.race([Promise.all([delivered.promise, logging.promise]), pending.then(() => { throw new Error('Program finished before settle logging') })])
        expect(observed).toEqual([])
        expect(attempts).toBe(0)
        expect(session.snapshotEvents().filter(e => e.type.startsWith('tool/ptc-dispatch')).map(e => e.type)).toEqual(['tool/ptc-dispatch-start'])
        releaseLog.resolve(undefined); const result = await pending
        expect({ attempts, calls, policies }).toEqual({ attempts: 1, calls: 1, policies: 1 })
        expect(observed).toHaveLength(1); expect(observed[0]).toBe(result)
        const events = session.snapshotEvents().filter(event => event.type.startsWith('tool/ptc-dispatch'))
        expect(events.map(event => event.type)).toEqual(fault ? ['tool/ptc-dispatch-start'] : ['tool/ptc-dispatch-start', 'tool/ptc-dispatch'])
        if (fault) {
          const message = 'Outcome unknown. Check the affected state before retrying.'
          expect(result).toEqual({ isError: true, error: { message, info: { name: 'HarnessError', code: 'PTC_DISPATCH_LOG_FAILED' } }, content: [{ type: 'text', text: message }] })
        } else expect(result).toMatchObject({ isError: true, error: { info: { code: 'POLICY_BLOCK' } }, content: [] })
      } finally { releaseLog.resolve(undefined); await Promise.allSettled([pending]); append.mockRestore() }
    } finally { await f.dispose() }
  })
}
