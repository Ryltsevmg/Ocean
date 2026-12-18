/** First-use notice gating, dedicated profile persistence, skipping, expiry, and cross-session dismissal. */
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { PassThrough } from 'node:stream'
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@ocean/ocean-agent-loop-testkit'
import ComputerUseRegistry from '@ocean/ocean-computer-use'
import { SessionId } from '@ocean/ocean-session'
import Storage from '@ocean/ocean-storage'
import * as Domains from '@ocean/ocean-storage-domain'
import * as JsonStorage from '@ocean/ocean-storage-json'
import Subprocess from '@ocean/ocean-subprocess'
import UserQuestions, { UserQuestionError, type AskUserQuestionAnswer } from '@ocean/ocean-user-questions'
import type { AskUserQuestionRequestEvent } from '@ocean/ocean-user-questions/types'
import { ToolCallId } from '@ocean/ocean-llm'
import { expect, it, onTestFinished, vi } from 'vitest'
import { ApplicationAccess, ApplicationAuthorizationResult } from '../src/application-access.ts'
import type { CuaApplicationGrant } from '../src/application-types.ts'
import { CUA_FIRST_USE_MACOS_DETAIL, CUA_FIRST_USE_QUESTION, CUA_FIRST_USE_QUESTION_ID } from '../src/first-use.ts'
import { CuaConfig } from '../src/config.ts'
import { installCua } from '../src/provider.ts'
import type { NativeChannel } from '../src/native-client.ts'
import { permissionFixture } from './permission-fixture.ts'

const existingGrant: CuaApplicationGrant = {
  id: ApplicationAuthorizationResult.shape.id.parse('a'.repeat(64)),
  name: 'Calculator',
  executablePath: '/Applications/Calculator.app/Contents/MacOS/Calculator',
}

async function setup(options: {
  questions?: boolean
  initial?: readonly CuaApplicationGrant[]
  profileDir?: string
  storageRoot?: string
  approvalTimeoutMs?: number
  macos?: boolean
} = {}) {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await mountAgentLoopTestDependencies(ctx, { workingDirectory: true })
  await mountAgentLoopTestHarness(ctx)
  if (options.questions !== false) await ctx.plugin(UserQuestions)
  if (options.profileDir !== undefined && options.storageRoot !== undefined) {
    ctx.provide('profileContext', { dir: options.profileDir })
    await ctx.plugin(Storage)
    await ctx.plugin(JsonStorage, { root: options.storageRoot })
    await ctx.plugin(Domains, { backend: 'json' })
  }
  const owner = await ctx.agents.create({ sessionId: SessionId('cua-first-use-root') })
  const permissions = permissionFixture(ctx, options.initial)
  const access = new ApplicationAccess(ctx, { store: permissions.store,
    approvalTimeoutMs: options.approvalTimeoutMs, macos: options.macos })
  const confirmFirstUse = (agent: typeof owner.agent, signal: AbortSignal) => access.confirmFirstUse(agent, signal)
  return { ctx, agent: owner.agent, access, confirmFirstUse, ...permissions }
}

function createFakeChannel(onRequest: (method: string) => unknown): NativeChannel {
  const stdin = new PassThrough()
  const stdout = new PassThrough()
  const closed = Promise.withResolvers<undefined>()
  let buffer = ''
  stdin.setEncoding('utf8')
  stdin.on('data', (chunk: string) => {
    buffer += chunk
    let newline = buffer.indexOf('\n')
    while (newline >= 0) {
      const line = buffer.slice(0, newline).trim()
      buffer = buffer.slice(newline + 1)
      if (line.length > 0) {
        const message = JSON.parse(line) as { id: string; method: string }
        const result = onRequest(message.method)
        stdout.write(`${JSON.stringify({ id: message.id, result })}\n`)
      }
      newline = buffer.indexOf('\n')
    }
  })
  const close = () => {
    stdin.end()
    stdout.end()
    closed.resolve(undefined)
  }
  return {
    stdin,
    stdout,
    done: closed.promise.then(() => undefined),
    close,
    waitForClose: () => closed.promise.then(() => undefined),
  }
}

it('asks once and persists dismissal across reloads in the same profile', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ocean-cua-first-use-'))
  const storageRoot = join(root, 'storages')
  const profileDir = join(root, 'profile')
  await mkdir(profileDir)
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const first = await setup({ profileDir, storageRoot })
  const ask = vi.fn(async ({ questions }: AskUserQuestionRequestEvent): Promise<AskUserQuestionAnswer> => ({
    answers: [{ id: questions[0]!.id, selected: [questions[0]!.options?.[0]?.label ?? 'Got it'] }],
  }))
  first.ctx.on('user-questions/request', ask)
  expect(await first.confirmFirstUse(first.agent, new AbortController().signal)).toBe(true)
  expect(await first.confirmFirstUse(first.agent, new AbortController().signal)).toBe(false)
  expect(ask).toHaveBeenCalledOnce()
  expect(ask.mock.calls[0]?.[0].questions[0]?.id).toBe(CUA_FIRST_USE_QUESTION_ID)
  // The dismissal is saved without blocking the call.
  await vi.waitFor(async () => {
    expect(await first.store.withState(new AbortController().signal, ({ state }) => state.firstUseDismissed)).toBe(true)
  })

  // A fresh provider instance on the same profile remembers the dismissal.
  const second = await setup({ profileDir, storageRoot })
  const secondAsk = vi.fn(async () => ({ answers: [{ id: CUA_FIRST_USE_QUESTION_ID, selected: ['Got it'] }] }))
  second.ctx.on('user-questions/request', secondAsk)
  await second.confirmFirstUse(second.agent, new AbortController().signal)
  expect(secondAsk).not.toHaveBeenCalled()
})

it.each([
  [false, CUA_FIRST_USE_QUESTION.detail],
  [true, CUA_FIRST_USE_MACOS_DETAIL],
])('sends the system permission hint only from a macOS Host (macos=%s)', async (macos, detail) => {
  const f = await setup({ macos })
  const ask = vi.fn(async ({ questions }: AskUserQuestionRequestEvent): Promise<AskUserQuestionAnswer> => ({
    answers: [{ id: questions[0]!.id, selected: ['Got it'] }],
  }))
  f.ctx.on('user-questions/request', ask)
  await f.confirmFirstUse(f.agent, new AbortController().signal)
  expect(ask.mock.calls[0]?.[0].questions[0]?.detail).toBe(detail)
  expect(ask.mock.calls[0]?.[0].questions[0]).toMatchObject({
    id: CUA_FIRST_USE_QUESTION_ID,
    question: CUA_FIRST_USE_QUESTION.question,
    options: [{ label: 'Got it' }],
  })
})

it('treats profiles with stored applications as past first use', async () => {
  const f = await setup({ initial: [existingGrant] })
  const ask = vi.fn(async () => ({ answers: [{ id: CUA_FIRST_USE_QUESTION_ID, selected: ['Got it'] }] }))
  f.ctx.on('user-questions/request', ask)
  await f.confirmFirstUse(f.agent, new AbortController().signal)
  expect(ask).not.toHaveBeenCalled()
})

it('treats a saved first-use dismissal from another provider instance as completed without saving', async () => {
  const f = await setup()
  await f.store.withState(new AbortController().signal, transaction =>
    transaction.save({ ...transaction.state, firstUseDismissed: true }))
  const ask = vi.fn(async () => ({ answers: [{ id: CUA_FIRST_USE_QUESTION_ID, selected: ['Got it'] }] }))
  f.ctx.on('user-questions/request', ask)
  f.withState.mockClear()
  const access = new ApplicationAccess(f.ctx, { store: f.store })
  expect(await access.confirmFirstUse(f.agent, new AbortController().signal)).toBe(false)
  expect(ask).not.toHaveBeenCalled()
  // Only the stored-state read ran; the completed notice was not saved again.
  expect(f.withState).toHaveBeenCalledOnce()
})

it('skips without persisting for subagents and headless hosts without an answerer', async () => {
  const headless = await setup({ questions: false })
  await headless.confirmFirstUse(headless.agent, new AbortController().signal)
  expect(await headless.store.withState(new AbortController().signal, ({ state }) => state.firstUseDismissed)).toBeUndefined()

  const f = await setup()
  const child = await f.ctx.agents.create({
    sessionId: SessionId('cua-first-use-child'),
    meta: { origin: 'subagent', parentSession: f.agent.id },
  })

  // No answerer registered yet: both subagent and root skip without persisting.
  await f.confirmFirstUse(child.agent, new AbortController().signal)
  expect(await f.confirmFirstUse(f.agent, new AbortController().signal)).toBe(false)
  expect(await f.store.withState(new AbortController().signal, ({ state }) => state.firstUseDismissed)).toBeUndefined()

  // Once an interactive answerer attaches, the subagent still skips, while the root Session prompts.
  const ask = vi.fn(async ({ questions }: AskUserQuestionRequestEvent): Promise<AskUserQuestionAnswer> => ({
    answers: [{ id: questions[0]!.id, selected: [questions[0]!.options?.[0]?.label ?? 'Got it'] }],
  }))
  f.ctx.on('user-questions/request', ask)
  expect(await f.confirmFirstUse(child.agent, new AbortController().signal)).toBe(false)
  expect(ask).not.toHaveBeenCalled()
  expect(await f.confirmFirstUse(f.agent, new AbortController().signal)).toBe(true)
  expect(ask).toHaveBeenCalledOnce()
})

it('dismisses concurrent prompts in other Sessions together once any Session dismisses', async () => {
  const f = await setup()
  const other = await f.ctx.agents.create({ sessionId: SessionId('cua-first-use-second') })
  const waiters = new Map<SessionId, {
    answer: PromiseWithResolvers<AskUserQuestionAnswer>
    aborted: PromiseWithResolvers<undefined>
  }>()
  const bothAsked = Promise.withResolvers<undefined>()
  f.ctx.on('user-questions/request', async (request) => {
    const id = request.agent!.id
    const answer = Promise.withResolvers<AskUserQuestionAnswer>()
    const aborted = Promise.withResolvers<undefined>()
    waiters.set(id, { answer, aborted })
    request.signal?.addEventListener('abort', () => {
      aborted.resolve(undefined)
      answer.reject(new UserQuestionError('aborted', 'ASK_ABORTED'))
    }, { once: true })
    if (waiters.size === 2) bothAsked.resolve(undefined)
    return answer.promise
  })

  const firstRun = f.confirmFirstUse(f.agent, new AbortController().signal)
  const secondRun = f.confirmFirstUse(other.agent, new AbortController().signal)
  await bothAsked.promise

  waiters.get(f.agent.id)!.answer.resolve({
    answers: [{ id: CUA_FIRST_USE_QUESTION_ID, selected: ['Got it'] }],
  })
  expect(await firstRun).toBe(true)
  expect(await secondRun).toBe(false)
  await waiters.get(other.agent.id)!.aborted.promise
})

it('does not persist or dismiss other Sessions when one Session aborts its own wait', async () => {
  const f = await setup()
  const other = await f.ctx.agents.create({ sessionId: SessionId('cua-first-use-other') })
  const waiters = new Map<SessionId, PromiseWithResolvers<AskUserQuestionAnswer>>()
  const bothAsked = Promise.withResolvers<undefined>()
  f.ctx.on('user-questions/request', async (request) => {
    const answer = Promise.withResolvers<AskUserQuestionAnswer>()
    waiters.set(request.agent!.id, answer)
    request.signal?.addEventListener('abort', () => {
      answer.reject(new UserQuestionError('aborted', 'ASK_ABORTED'))
    }, { once: true })
    if (waiters.size === 2) bothAsked.resolve(undefined)
    return answer.promise
  })

  const controller = new AbortController()
  const firstRun = f.confirmFirstUse(f.agent, controller.signal)
  const secondRun = f.confirmFirstUse(other.agent, new AbortController().signal)
  await bothAsked.promise

  controller.abort()
  await expect(firstRun).rejects.toMatchObject({ code: 'ASK_ABORTED' })
  expect(await f.store.withState(new AbortController().signal, ({ state }) => state.firstUseDismissed)).toBeUndefined()

  // The other Session remains pending until it is dismissed itself.
  let secondSettled = false
  void secondRun.then(() => { secondSettled = true })
  await Promise.resolve()
  expect(secondSettled).toBe(false)

  waiters.get(other.agent.id)!.resolve({
    answers: [{ id: CUA_FIRST_USE_QUESTION_ID, selected: ['Got it'] }],
  })
  expect(await secondRun).toBe(true)
})

it('treats cancel as dismissal and closes a parallel notice in the same Session', async () => {
  const f = await setup()
  const answers: PromiseWithResolvers<AskUserQuestionAnswer>[] = []
  const bothAsked = Promise.withResolvers<undefined>()
  const listener = vi.fn(async (request: AskUserQuestionRequestEvent) => {
    const answer = Promise.withResolvers<AskUserQuestionAnswer>()
    answers.push(answer)
    request.signal?.addEventListener('abort', () => {
      answer.reject(new UserQuestionError('aborted', 'ASK_ABORTED'))
    }, { once: true })
    if (answers.length === 2) bothAsked.resolve(undefined)
    return answer.promise
  })
  f.ctx.on('user-questions/request', listener)

  const first = f.confirmFirstUse(f.agent, new AbortController().signal)
  const second = f.confirmFirstUse(f.agent, new AbortController().signal)
  await bothAsked.promise

  answers[0]!.reject(new UserQuestionError('cancelled', 'ASK_CANCELLED'))
  expect(await Promise.all([first, second])).toEqual([true, false])
  expect(await f.confirmFirstUse(f.agent, new AbortController().signal)).toBe(false)
  expect(listener).toHaveBeenCalledTimes(2)
  await vi.waitFor(async () => {
    expect(await f.store.withState(new AbortController().signal, ({ state }) => state.firstUseDismissed)).toBe(true)
  })
})

it('closes an unanswered notice at the approval timeout without saving, then shows it again', async () => {
  const f = await setup({ approvalTimeoutMs: 20 })
  const listener = vi.fn(async (request: AskUserQuestionRequestEvent) => {
    const answer = Promise.withResolvers<AskUserQuestionAnswer>()
    request.signal?.addEventListener('abort', () => {
      answer.reject(new UserQuestionError('aborted', 'ASK_ABORTED'))
    }, { once: true })
    return answer.promise
  })
  f.ctx.on('user-questions/request', listener)

  expect(await f.confirmFirstUse(f.agent, new AbortController().signal)).toBe(false)
  expect(listener.mock.calls[0]?.[0].timeout).toBeDefined()
  expect(await f.store.withState(new AbortController().signal, ({ state }) => state.firstUseDismissed)).toBeUndefined()

  expect(await f.confirmFirstUse(f.agent, new AbortController().signal)).toBe(false)
  expect(listener).toHaveBeenCalledTimes(2)
})

it('rethrows a failure of the question service unchanged', async () => {
  const f = await setup()
  const ask = vi.spyOn(f.ctx.get('userQuestions')!, 'ask')
  ask.mockRejectedValueOnce(new Error('question service failed'))
  await expect(f.confirmFirstUse(f.agent, new AbortController().signal)).rejects.toThrow('question service failed')
  ask.mockRejectedValueOnce(new UserQuestionError('unexpected', 'BAD_INTENT'))
  await expect(f.confirmFirstUse(f.agent, new AbortController().signal)).rejects.toMatchObject({ code: 'BAD_INTENT' })
})

it.each(['NO_PROVIDER', 'DELEGATED_CALLER'] as const)('skips without saving when the question service reports %s', async (code) => {
  const f = await setup()
  vi.spyOn(f.ctx.get('userQuestions')!, 'ask').mockRejectedValueOnce(new UserQuestionError(code.toLowerCase(), code))
  expect(await f.confirmFirstUse(f.agent, new AbortController().signal)).toBe(false)
  expect(await f.store.withState(new AbortController().signal, ({ state }) => state.firstUseDismissed)).toBeUndefined()
})

it('continues when the dismissal cannot be saved', async () => {
  const f = await setup()
  const ask = vi.fn(async (): Promise<AskUserQuestionAnswer> => ({
    answers: [{ id: CUA_FIRST_USE_QUESTION_ID, selected: ['Got it'] }],
  }))
  f.ctx.on('user-questions/request', ask)
  const warn = vi.spyOn(f.ctx.logger, 'warn').mockImplementation(() => {})
  const original = f.withState.getMockImplementation()!
  f.withState.mockImplementation((signal, operation) => original(signal, transaction =>
    operation({ ...transaction, save: () => Promise.reject(new Error('disk full')) })))

  expect(await f.confirmFirstUse(f.agent, new AbortController().signal)).toBe(true)
  await vi.waitFor(() => { expect(warn).toHaveBeenCalledWith('cua first-use dismissal was not saved: %s', expect.any(Error)) })
  // The notice stays dismissed for this provider instance.
  expect(await f.confirmFirstUse(f.agent, new AbortController().signal)).toBe(false)
  expect(ask).toHaveBeenCalledOnce()
})

it('emits first-use notice on getApp before the native request and disables the app approval timeout', async () => {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await mountAgentLoopTestDependencies(ctx, { workingDirectory: true })
  await ctx.plugin(ComputerUseRegistry)
  await ctx.plugin(Subprocess, [])
  await ctx.plugin(UserQuestions)
  await mountAgentLoopTestHarness(ctx)

  const events: string[] = []
  await ctx.plugin({
    name: 'test-cua-first-use-provider',
    inject: ['computerUse', 'subprocess', 'tools', 'systemPrompt', 'agents'],
    Config: CuaConfig,
    apply(owner: Context, config: CuaConfig) {
      installCua(owner, config, {
        helperPath: resolve('unused-cua-helper'),
        createChannel: () => createFakeChannel((method) => {
          events.push(`native:${method}`)
          return {
            appHandle: 'app-1',
            name: 'Calculator',
            running: true,
            authorization: {
              id: 'a'.repeat(64),
              name: 'Calculator',
              executablePath: '/Applications/Calculator.app/Contents/MacOS/Calculator',
              persistable: true,
            },
          }
        }),
        permissionParameters: (_method, permission, locale) => ({ permission, locale }),
        getGuidance: () => 'Fixture CUA guidance',
        capabilities: {
          platform: 'macos',
          methods: ['getCapabilities', 'getApp'],
          systemPointer: false,
          appLevelAccessibility: true,
          keyboard: ['app'],
          browser: false,
          coordinateSpace: 'screenshot-pixels',
        },
      })
    },
  }, { agentPreset: false })

  ctx.on('user-questions/request', async ({ questions, timeout }) => {
    const id = questions[0]!.id
    events.push(`question:${id}${timeout === undefined ? '' : ':timed'}`)
    return { answers: [{ id, selected: [questions[0]!.options?.[0]?.label ?? 'Got it'] }] }
  })

  const owner = await ctx.agents.create({ sessionId: SessionId('cua-first-use-e2e') })
  const execution = await ctx.agents.withInitiator(owner.agent, () => ctx.tools.execute({
    agent: owner.agent,
    calls: [{
      type: 'tool-call',
      name: 'cua',
      id: ToolCallId('cua-first-use-call'),
      arguments: JSON.stringify({ method: 'getApp', params: { selector: 'Calculator' } }),
    }],
    signal: new AbortController().signal,
  }))
  expect(execution.results[0]?.result.isError).toBe(false)

  expect(events).toEqual(['question:cua-first-use:timed', 'native:getApp', 'question:cua-app-access'])
})
