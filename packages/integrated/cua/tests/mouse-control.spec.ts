/** Physical pointer moves are session-scoped and require explicit human approval when configured. */
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@ocean/ocean-agent-loop-testkit'
import { SessionId } from '@ocean/ocean-session'
import UserQuestions, { UserQuestionError, type AskUserQuestionAnswer } from '@ocean/ocean-user-questions'
import { expect, it, onTestFinished, vi } from 'vitest'
import { applicationAccessDisplay } from '../src/locales.ts'
import { mouseControlPrompt } from '../src/mouse-control-locales.ts'
import { MouseControl } from '../src/mouse-control.ts'

const id = 'cua-mouse-control'
const approve = applicationAccessDisplay.approve.en
const approved: AskUserQuestionAnswer = { answers: [{ id, selected: [approve] }] }

async function setup(requireApproval = true, mountQuestions = true, approvalTimeoutMs?: number) {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await mountAgentLoopTestDependencies(ctx)
  await mountAgentLoopTestHarness(ctx)
  const questions = mountQuestions ? await ctx.plugin(UserQuestions) : undefined
  const handle = await ctx.agents.create({ sessionId: SessionId('mouse-control') })
  const ask = questions ? vi.spyOn(ctx.userQuestions, 'ask') : undefined
  return { ctx, questions, handle, agent: handle.agent, ask, control: new MouseControl(ctx, requireApproval, approvalTimeoutMs) }
}

function prepare(f: Awaited<ReturnType<typeof setup>>, signal = new AbortController().signal) {
  const route = f.control.resolve(f.agent, true)
  expect(route.useSystemPointer).toBe(true)
  if (route.prepare === undefined) throw new Error('Expected an approval preparation')
  return route.prepare(signal)
}

it('honors hover calls, configured approval, subagent refusal, and cached decisions', async () => {
  const f = await setup()
  expect(f.control.resolve(f.agent, false)).toEqual({ useSystemPointer: false })
  const delegated = await f.ctx.agents.create({ sessionId: SessionId('mouse-subagent'),
    meta: { origin: 'subagent', parentSession: f.agent.id } })
  expect(() => f.control.resolve(delegated.agent, true)).toThrow('MOUSE_CONTROL_UNAVAILABLE')
  expect(() => f.control.resolve(delegated.agent, false)).not.toThrow()
  f.ask!.mockResolvedValueOnce(approved)
  await prepare(f)
  expect(f.control.resolve(f.agent, true)).toEqual({ useSystemPointer: true })
  expect(f.ask).toHaveBeenCalledOnce()
  const request = f.ask!.mock.calls[0]![0]
  expect(request.agent).toBe(f.agent)
  expect(request.questions).toEqual([{
    id, question: mouseControlPrompt.question.en, detail: mouseControlPrompt.detail.en,
    options: [{ label: approve }, { label: 'Deny' }],
    intent: { kind: 'approval', approve, reject: 'Deny',
      display: { ...mouseControlPrompt, approve: applicationAccessDisplay.approve } },
  }])
})

it('dispatches explicit physical moves without prompting when approval is disabled', async () => {
  const f = await setup(false)
  expect(f.control.resolve(f.agent, true)).toEqual({ useSystemPointer: true })
})

it('rejects a second request while the first question is pending', async () => {
  const f = await setup()
  const entered = Promise.withResolvers<undefined>()
  const answer = Promise.withResolvers<AskUserQuestionAnswer>()
  onTestFinished(() => { answer.resolve(approved) })
  f.ask!.mockImplementationOnce(() => { entered.resolve(undefined); return answer.promise })
  const first = prepare(f)
  await entered.promise
  const second = f.control.resolve(f.agent, true)
  expect(second.prepare).toBeTypeOf('function')
  await expect(second.prepare!(new AbortController().signal)).rejects.toThrow('MOUSE_CONTROL_PENDING')
  expect(f.ask).toHaveBeenCalledOnce()
  answer.resolve(approved)
  await expect(first).resolves.toBeUndefined()
})

it('remembers a refusal without asking again and resets after a failed answer', async () => {
  const f = await setup()
  f.ask!.mockResolvedValueOnce({ answers: [{ id, selected: ['Deny'] }] })
  await expect(prepare(f)).rejects.toMatchObject({ code: 'MOUSE_CONTROL_DENIED' })
  await expect(prepare(f)).rejects.toMatchObject({ code: 'MOUSE_CONTROL_DENIED' })
  expect(f.ask).toHaveBeenCalledOnce()
})

it.each([
  { answers: [] },
  { answers: [{ id: 'another-question', selected: [approve] }] },
  { answers: [{ id, selected: [], custom: 'Always allow' }] },
  { answers: [{ id, selected: [] }] },
  { answers: [{ id, selected: ['Deny'] }] },
])('treats an incomplete answer as a refusal: %j', async (answer) => {
  const f = await setup()
  f.ask!.mockResolvedValueOnce(answer)
  await expect(prepare(f)).rejects.toThrow('MOUSE_CONTROL_DENIED')
})

it('accepts an empty custom answer field only with the explicit approval option', async () => {
  const f = await setup()
  f.ask!.mockResolvedValueOnce({ answers: [{ id, selected: [approve], custom: '   ' }] })
  await expect(prepare(f)).resolves.toBeUndefined()
})

it.each([
  { error: new UserQuestionError('dismissed', 'ASK_CANCELLED'), expected: { code: 'MOUSE_APPROVAL_CANCELLED' } },
  { error: new UserQuestionError('aborted', 'ASK_ABORTED'), expected: { message: 'aborted', code: 'ASK_ABORTED' } },
  { error: new Error('connection lost'), expected: { message: 'connection lost' } },
])('surfaces an answer failure without caching consent: $expected', async ({ error, expected }) => {
  const f = await setup()
  f.ask!.mockRejectedValueOnce(error)
  await expect(prepare(f)).rejects.toMatchObject(expected)
  f.ask!.mockResolvedValueOnce(approved)
  await prepare(f)
  expect(f.ask).toHaveBeenCalledTimes(2)
})

it('refuses an explicit physical move without an available answerer', async () => {
  const f = await setup(true, false)
  await expect(prepare(f)).rejects.toThrow('MOUSE_APPROVAL_UNAVAILABLE')
})

it('rejects an already aborted preparation and clears a decision aborted while answering', async () => {
  const f = await setup()
  const controller = new AbortController()
  const stopped = new Error('cancelled before asking')
  controller.abort(stopped)
  await expect(prepare(f, controller.signal)).rejects.toBe(stopped)
  expect(f.ask).not.toHaveBeenCalled()
  const during = new AbortController()
  const interrupted = new Error('cancelled while answering')
  f.ask!.mockImplementationOnce(async () => { during.abort(interrupted); return approved })
  await expect(prepare(f, during.signal)).rejects.toBe(interrupted)
  f.ask!.mockResolvedValueOnce(approved)
  await prepare(f)
  expect(f.ask).toHaveBeenCalledTimes(2)
})

it('passes approvalTimeoutMs and maps ASK_TIMED_OUT without caching a refusal', async () => {
  const f = await setup(true, true, 20)
  f.ask!.mockRejectedValueOnce(new UserQuestionError('timed out', 'ASK_TIMED_OUT'))
  await expect(prepare(f)).rejects.toMatchObject({ code: 'MOUSE_APPROVAL_TIMED_OUT' })
  expect(f.ask!.mock.calls[0]![0]).toMatchObject({ timeoutMs: 20 })
  f.ask!.mockResolvedValueOnce(approved)
  await prepare(f)
  expect(f.ask).toHaveBeenCalledTimes(2)
})

it('omits timeoutMs when no approval timeout is configured', async () => {
  const f = await setup()
  f.ask!.mockResolvedValueOnce(approved)
  await prepare(f)
  expect(f.ask!.mock.calls[0]![0]).not.toHaveProperty('timeoutMs')
})
