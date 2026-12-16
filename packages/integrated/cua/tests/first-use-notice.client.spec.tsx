// @vitest-environment jsdom
/** In-composer first-use notice selects only the host-emitted notice and settles via the pending question channel. */
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { makeTranslate } from '@ocean/ocean-client-test-runtime'
import { ToolCallId } from '@ocean/ocean-llm'
import { afterEach, expect, it, vi } from 'vitest'
import { PendingQuestion, createWaterfallRequest } from '@ocean/ocean-client-ui-user-questions/src/client/contract/slots.ts'
import { CUA_FIRST_USE_ACK, CUA_FIRST_USE_MACOS_DETAIL, CUA_FIRST_USE_QUESTION, CUA_FIRST_USE_QUESTION_ID } from '../src/first-use.ts'
import { FirstUseNotice, selectFirstUseNotice, type FirstUseNoticeProps } from '../src/client/FirstUseNotice.tsx'
import { en, zh } from '../src/client/locales.ts'

type AskUserQuestionItem = PendingQuestion['questions'][number]
type SessionId = ConstructorParameters<typeof PendingQuestion>[0]

const hostNotice: AskUserQuestionItem = {
  id: CUA_FIRST_USE_QUESTION.id,
  question: CUA_FIRST_USE_QUESTION.question,
  detail: CUA_FIRST_USE_QUESTION.detail,
  options: CUA_FIRST_USE_QUESTION.options.map(option => ({ ...option })),
}

afterEach(cleanup)

function renderNotice(pending: PendingQuestion, dictionary: Record<string, string> = en) {
  return render(<FirstUseNotice {...({
    matched: selectFirstUseNotice(pending)!,
    t: makeTranslate(dictionary),
  } as FirstUseNoticeProps)} />)
}

it('matches only the host-emitted first-use notice and leaves colliding model questions alone', () => {
  expect(selectFirstUseNotice(undefined)).toBeNull()
  const planReview = new PendingQuestion('s1' as SessionId, [{
    id: 'plan', question: 'Review', detail: '# Plan', intent: { kind: 'plan-review', approve: 'Approve' },
    options: [{ label: 'Approve' }],
  }])
  expect(planReview.kind).toBe('plan-review')
  expect(selectFirstUseNotice(planReview)).toBeNull()
  const collisions: AskUserQuestionItem[][] = [
    [],
    [hostNotice, hostNotice],
    [{ id: 'cua-app-access', question: 'Allow?' }],
    [{ id: 'cua-system-input', question: 'Allow?' }],
    // Model-supplied ask_user_question colliding on id cannot supply the host-only detail or hijack choices.
    [{ id: CUA_FIRST_USE_QUESTION_ID, question: 'Which color?', options: [{ label: 'Blue' }, { label: 'Red' }] }],
    [{ id: CUA_FIRST_USE_QUESTION_ID, question: hostNotice.question, options: [{ label: CUA_FIRST_USE_ACK }] }],
    [{ ...hostNotice, detail: 'Other detail' }],
    [{ ...hostNotice, options: [{ label: 'Blue' }] }],
    [{ id: CUA_FIRST_USE_QUESTION_ID, question: CUA_FIRST_USE_QUESTION.question, detail: CUA_FIRST_USE_QUESTION.detail }],
    [{ ...hostNotice, options: [{ label: CUA_FIRST_USE_ACK }, { label: 'Other' }] }],
    [{ ...hostNotice, multiSelect: true }],
    [{ ...hostNotice, intent: { kind: 'approval', approve: CUA_FIRST_USE_ACK, reject: 'Deny' } }],
  ]
  for (const questions of collisions) {
    expect(selectFirstUseNotice(new PendingQuestion('s1' as SessionId, questions))).toBeNull()
  }
  expect(selectFirstUseNotice(new PendingQuestion('s1' as SessionId, [hostNotice], ToolCallId('call-1')))).toBeNull()

  const matched = selectFirstUseNotice(new PendingQuestion('s1' as SessionId, [hostNotice]))
  expect(matched?.acknowledge).toBe(CUA_FIRST_USE_ACK)
  expect(matched?.macos).toBe(false)
})

it('renders localized copy and acknowledges once', async () => {
  const pending = new PendingQuestion('s1' as SessionId, [hostNotice])
  const request = createWaterfallRequest(undefined, undefined, () => {})
  pending.attachWaterfall(request.channel)
  const view = renderNotice(pending, zh)
  expect(view.getByRole('heading', { name: zh['firstUse.title'] })).toBeTruthy()
  expect(view.getByText(zh['firstUse.lead'])).toBeTruthy()
  expect(view.getByText(zh['firstUse.approvalLabel'])).toBeTruthy()
  expect(view.getByText(zh['firstUse.approvalBody'])).toBeTruthy()
  expect(view.getByText(zh['firstUse.backgroundBody'])).toBeTruthy()
  expect(view.getByText(zh['firstUse.stopBody'])).toBeTruthy()
  expect(view.getByText(zh['firstUse.settingsHint'])).toBeTruthy()
  const button = view.getByRole('button', { name: zh['firstUse.acknowledge'] }) as HTMLButtonElement
  fireEvent.click(button)
  expect(button.disabled).toBe(true)
  expect(await request.result).toEqual({
    answers: [{ id: CUA_FIRST_USE_QUESTION_ID, selected: [CUA_FIRST_USE_ACK] }],
  })
})

it.each(['open', 'closed'])('allows a retry after a failed acknowledgment only while the request is open (%s)', async (state) => {
  const pending = new PendingQuestion('s1' as SessionId, [hostNotice])
  const request = createWaterfallRequest(undefined, undefined, () => {})
  pending.attachWaterfall(request.channel)
  const failure = Promise.withResolvers<never>()
  vi.spyOn(pending, 'answer').mockReturnValueOnce(failure.promise)
  const view = renderNotice(pending)
  const button = view.getByRole('button', { name: en['firstUse.acknowledge'] }) as HTMLButtonElement
  fireEvent.click(button)
  expect(button.disabled).toBe(true)
  await act(async () => {
    if (state === 'closed') pending.close()
    failure.reject(new Error('Answer delivery failed'))
    await expect(failure.promise).rejects.toThrow('Answer delivery failed')
  })
  expect(button.disabled).toBe(state === 'closed')
  if (state === 'open') {
    fireEvent.click(button)
    expect(await request.result).toEqual({
      answers: [{ id: CUA_FIRST_USE_QUESTION_ID, selected: [CUA_FIRST_USE_ACK] }],
    })
  }
})

it('leaves button activation, editable fields and non-submit keystrokes to their targets', () => {
  const pending = new PendingQuestion('s1' as SessionId, [hostNotice])
  const request = createWaterfallRequest(undefined, undefined, () => {})
  pending.attachWaterfall(request.channel)
  const answer = vi.spyOn(pending, 'answer')
  const view = renderNotice(pending)
  const body = view.getByText(en['firstUse.lead']).parentElement!
  const acknowledge = view.getByRole('button', { name: en['firstUse.acknowledge'] })
  // Without focus inside the card, the key event belongs to its actual target.
  expect(fireEvent.keyDown(body, { key: 'Enter' })).toBe(true)
  acknowledge.focus()
  expect(fireEvent.keyDown(acknowledge, { key: 'Enter' })).toBe(true)
  body.focus()
  expect(fireEvent.keyDown(body, { key: 'Escape' })).toBe(true)
  expect(fireEvent.keyDown(body, { key: 'Enter', shiftKey: true })).toBe(true)
  expect(fireEvent.keyDown(body, { key: 'Enter', ctrlKey: true })).toBe(true)
  expect(fireEvent.keyDown(body, { key: 'Enter', metaKey: true })).toBe(true)
  expect(fireEvent.keyDown(body, { key: 'Enter', altKey: true })).toBe(true)
  expect(fireEvent.keyDown(body, { key: 'Enter', repeat: true })).toBe(false)
  expect(fireEvent.keyDown(body, { key: 'Enter', isComposing: true })).toBe(false)
  const input = document.createElement('input')
  body.appendChild(input)
  input.focus()
  expect(fireEvent.keyDown(input, { key: 'Enter' })).toBe(true)
  input.remove()
  expect(answer).not.toHaveBeenCalled()
})

it('submits on Enter from inside the card and stops answering after external abort', async () => {
  const pending = new PendingQuestion('s1' as SessionId, [hostNotice])
  const request = createWaterfallRequest(undefined, undefined, () => {})
  pending.attachWaterfall(request.channel)
  const view = renderNotice(pending)
  const body = view.getByText(en['firstUse.lead']).parentElement!
  body.focus()
  fireEvent.keyDown(body, { key: 'Enter' })
  expect(await request.result).toEqual({
    answers: [{ id: CUA_FIRST_USE_QUESTION_ID, selected: [CUA_FIRST_USE_ACK] }],
  })

  cleanup()
  const abortedPending = new PendingQuestion('s2' as SessionId, [hostNotice])
  const controller = new AbortController()
  const abortedRequest = createWaterfallRequest(undefined, controller.signal, (channel) => { abortedPending.detachWaterfall(channel) })
  abortedPending.attachWaterfall(abortedRequest.channel)
  const abortedView = renderNotice(abortedPending)
  const rejected = expect(abortedRequest.result).rejects.toMatchObject({ code: 'ASK_ABORTED' })
  controller.abort()
  await rejected
  const ackButton = abortedView.getByRole('button', { name: en['firstUse.acknowledge'] }) as HTMLButtonElement
  fireEvent.click(ackButton)
  expect(ackButton.disabled).toBe(false)
})

it('counts down on the acknowledge button and requests a hold on pointer motion, focus, and keys', () => {
  const pending = new PendingQuestion('s1' as SessionId, [hostNotice])
  const hold = vi.fn()
  const view = renderNotice(pending)
  expect(view.getByRole('button', { name: en['firstUse.acknowledge'] })).toBeTruthy()
  act(() => { pending.setAutoReject({ remainingMs: 29_400, hold }) })
  expect(view.getByRole('button', { name: 'Got it (30s)' })).toBeTruthy()
  const region = view.getByRole('region')
  fireEvent.mouseMove(region)
  expect(hold).toHaveBeenCalledOnce()
  const body = view.getByText(en['firstUse.lead']).parentElement!
  fireEvent.focus(body)
  expect(hold).toHaveBeenCalledTimes(2)
  fireEvent.keyDown(body, { key: 'x' })
  expect(hold).toHaveBeenCalledTimes(3)
  // Only the Host clears the countdown.
  expect(view.getByRole('button', { name: 'Got it (30s)' })).toBeTruthy()
  act(() => { pending.setAutoReject(undefined) })
  expect(view.getByRole('button', { name: en['firstUse.acknowledge'] })).toBeTruthy()
})

it('does not request a hold after the notice has been acknowledged', async () => {
  const pending = new PendingQuestion('s1' as SessionId, [hostNotice])
  const request = createWaterfallRequest(undefined, undefined, () => {})
  pending.attachWaterfall(request.channel)
  const hold = vi.fn()
  const view = renderNotice(pending)
  act(() => { pending.setAutoReject({ remainingMs: 5000, hold }) })
  fireEvent.click(view.getByRole('button', { name: 'Got it (5s)' }))
  expect(await request.result).toEqual({
    answers: [{ id: CUA_FIRST_USE_QUESTION_ID, selected: [CUA_FIRST_USE_ACK] }],
  })
  fireEvent.mouseMove(view.getByRole('region'))
  fireEvent.focus(view.getByText(en['firstUse.lead']).parentElement!)
  fireEvent.keyDown(view.getByText(en['firstUse.lead']).parentElement!, { key: 'x' })
  expect(hold).not.toHaveBeenCalled()
})

it('shows the system permission hint only for the notice a macOS Host sends', () => {
  const plain = new PendingQuestion('s1' as SessionId, [hostNotice])
  const view = renderNotice(plain)
  expect(view.queryByText(en['firstUse.macosPermissions'])).toBeNull()

  cleanup()
  const macos = new PendingQuestion('s2' as SessionId, [{ ...hostNotice, detail: CUA_FIRST_USE_MACOS_DETAIL }])
  expect(selectFirstUseNotice(macos)?.macos).toBe(true)
  const macosView = renderNotice(macos)
  expect(macosView.getAllByRole('button').map(button => button.textContent)).toEqual([
    en['firstUse.acknowledge'],
  ])
  expect(macosView.getByText(en['firstUse.macosPermissions'])).toBeTruthy()
})
