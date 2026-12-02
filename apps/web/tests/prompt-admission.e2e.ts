// Keyless browser coverage for Host acceptance through the shipped Web
// composition and the real wire: while the prompt request of a sent message is
// held, the composer stays read-only behind the sending control and Chat shows
// no echo; once the Host accepts the prompt the composer clears and takes the
// keyboard back. queue-actions covers a refused prompt keeping its draft.
import { fileURLToPath } from 'node:url'
import type { Browser, Route } from 'playwright'
import { chromium } from 'playwright'
import { afterEach, describe, expect, it, onTestFailed } from 'vitest'
import type { SessionEvent } from '@ocean/ocean-session'
import { compareOrRefreshGolden, launchWebScaffold, watchConsole, webSnapshotMode, type WebScaffold } from './scaffold.ts'
import { connectFreshWorkspace, newEnglishPage, saveFailureShot } from './support.ts'

const FIXTURE = fileURLToPath(new URL('../../../snapshots/web/live-interactions/session.v3.jsonl', import.meta.url))
const MODE = webSnapshotMode()
const FAILED_CLAIM_EXPECTED = fileURLToPath(new URL('./expected/prompt-admission/failed-claim.expected.md', import.meta.url))

const UNCONFIRMED_PROMPT_EXPECTED = fileURLToPath(new URL('./expected/prompt-admission/saved-prompt.expected.md', import.meta.url))
const UNKNOWN_OUTCOME_EXPECTED = fileURLToPath(new URL('./expected/prompt-admission/unknown-outcome.expected.md', import.meta.url))

const HELD = 'Message held until the Host accepts it'
const FOLLOW_UP = 'Typed once the message was accepted'

describe('web e2e: prompt admission', () => {
  let scaffold: WebScaffold | undefined
  let browser: Browser | undefined

  afterEach(async () => {
    const failures: unknown[] = []
    await browser?.close().catch((error: unknown) => failures.push(error))
    browser = undefined
    const closing = scaffold
    scaffold = undefined
    await closing?.close().catch((error: unknown) => failures.push(error))
    if (failures.length === 1) throw failures[0]
    if (failures.length > 1) throw new AggregateError(failures, 'prompt-admission teardown failed')
  })

  it.skipIf(MODE === 'record')('holds a message in the read-only composer until the Host accepts it', async () => {
    const sessionEvents: SessionEvent[] = []
    scaffold = await launchWebScaffold({ replayFixture: FIXTURE, compareReplaySession: false })
    const host = scaffold
    host.ctx.on('session/event', (_session, event: SessionEvent) => { sessionEvents.push(event) })
    const userMessages = (): number => sessionEvents
      .filter(event => event.type === 'user/message' && event.data.source.kind === 'user').length
    browser = await chromium.launch()
    const page = await newEnglishPage(browser)
    const tripwire = watchConsole(page)
    await page.goto(host.authenticatedUrl, { waitUntil: 'load' })
    await page.waitForSelector('[class*="frame"]', { timeout: 30_000 })
    await connectFreshWorkspace(page, host.workspaceCwd)
    onTestFailed(() => saveFailureShot(page, 'web-e2e-prompt-admission'))
    const input = page.locator('[data-composer-input]').first()

    const held = Promise.withResolvers<Route>()
    await page.route('**/api/session/prompt', (route) => { held.resolve(route) }, { times: 1 })
    await input.fill(HELD)
    await input.press('Enter')
    const prompt = await held.promise
    const sending = page.getByRole('button', { name: 'Sending message', exact: true })
    await expect.poll(() => sending.getAttribute('aria-busy')).toBe('true')
    expect(await input.getAttribute('contenteditable')).toBe('false')
    expect(await input.textContent()).toBe(HELD)
    expect(await page.locator('[data-submission-echo]').count()).toBe(0)
    expect(userMessages()).toBe(0)

    const settled = host.whenTurnSettled()
    await prompt.continue()
    await settled
    await expect.poll(() => input.textContent()).toBe('')
    expect(await input.getAttribute('contenteditable')).toBe('true')
    // The keyboard returns to the composer, so the next message can be typed at once.
    await page.keyboard.type(FOLLOW_UP)
    await expect.poll(() => input.textContent()).toBe(FOLLOW_UP)
    await page.locator('[data-chat-flow-kind="user"]', { hasText: HELD }).waitFor()
    expect(userMessages()).toBe(1)
    expect(tripwire.pageErrors).toEqual([])
  })

  it.skipIf(MODE === 'record').each([
    { delivered: true, restart: false, edited: false },
    { delivered: true, restart: true, edited: false },
    { delivered: false, restart: true, edited: false },
    { delivered: true, restart: true, edited: true },
  ])('retries one prompt when confirmation is lost (delivered=$delivered, restart=$restart, edited=$edited)', async ({ delivered, restart, edited }) => {
    const sessionEvents: SessionEvent[] = []
    scaffold = await launchWebScaffold({ replayFixture: FIXTURE, compareReplaySession: false })
    const host = scaffold
    host.ctx.on('session/event', (_session, event: SessionEvent) => { sessionEvents.push(event) })
    let modelCalls = 0
    host.ctx.on('llm/stream', (options, next) => {
      if (options.purpose === undefined) modelCalls++
      return next()
    })
    browser = await chromium.launch()
    const page = await newEnglishPage(browser)
    await page.goto(host.authenticatedUrl, { waitUntil: 'load' })
    await page.waitForSelector('[class*="frame"]', { timeout: 30_000 })
    await connectFreshWorkspace(page, host.workspaceCwd)
    onTestFailed(() => saveFailureShot(page, 'web-e2e-prompt-lost-receipt'))

    const confirmation = Promise.withResolvers<Route>()
    await page.route('**/api/session/prompt', async (route) => {
      if (delivered) await route.fetch()
      confirmation.resolve(route)
    }, { times: 1 })
    const input = page.locator('[data-composer-input]').first()
    await input.fill(HELD)
    const settled = host.whenTurnSettled()
    await input.press('Enter')
    const original = await confirmation.promise
    if (delivered) {
      await settled
      await page.locator('[data-chat-flow-kind="user"]', { hasText: HELD }).waitFor()
    } else {
      expect(sessionEvents.some(event => event.type === 'user/message')).toBe(false)
    }
    expect(await input.getAttribute('contenteditable')).toBe('false')
    expect(await input.textContent()).toBe(HELD)

    await original.abort()
    await page.getByText('Sending was not confirmed. Your draft is still here.', { exact: true }).waitFor()
    if (edited) await input.fill(FOLLOW_UP)
    if (restart) {
      await page.reload({ waitUntil: 'load' })
      await page.getByText(edited ? `Unconfirmed message ${HELD}` : 'Sending was not confirmed. Your draft is still here.', { exact: true }).waitFor()
    }
    const retry = page.getByRole('button', { name: 'Retry sending', exact: true })
    if (edited) await compareOrRefreshGolden(UNCONFIRMED_PROMPT_EXPECTED, await retry.locator('..').ariaSnapshot(), MODE)
    expect(await retry.isEnabled()).toBe(true)
    const replay = page.waitForResponse('**/api/session/prompt')
    await retry.click()
    const response = await replay
    expect(response.ok()).toBe(true)
    await settled
    const originalBody = original.request().postDataJSON() as { payload: { args: { request: unknown } } }
    expect(originalBody).toHaveProperty('payload.args.request.requestId', expect.any(String))
    expect(response.request().postDataJSON()).toHaveProperty('payload.args.request', originalBody.payload.args.request)
    await expect.poll(() => input.textContent()).toBe(edited ? FOLLOW_UP : '')
    expect(modelCalls).toBe(1)
    expect(sessionEvents.filter(event => event.type === 'user/message' && event.data.source.kind === 'user')).toHaveLength(1)
  })

  it.skipIf(MODE === 'record').each(['accepted', 'unknown'] as const)('retries an accepted message after a pre-step failure and reload (%s)', async (outcome) => {
    const sessionEvents: SessionEvent[] = []
    scaffold = await launchWebScaffold({ replayFixture: FIXTURE, compareReplaySession: false })
    const host = scaffold
    host.ctx.on('session/event', (_session, event: SessionEvent) => { sessionEvents.push(event) })
    let failNextStep = true
    host.ctx.on('agent/pre-step', (_payload, next) => {
      if (failNextStep) {
        failNextStep = false
        throw new Error('Temporary request preparation failure')
      }
      return next()
    })

    browser = await chromium.launch()
    const page = await newEnglishPage(browser)
    const tripwire = watchConsole(page)
    await page.goto(host.authenticatedUrl, { waitUntil: 'load' })
    await page.waitForSelector('[class*="frame"]', { timeout: 30_000 })
    await connectFreshWorkspace(page, host.workspaceCwd)
    onTestFailed(() => saveFailureShot(page, 'web-e2e-prompt-pre-step-retry'))
    const input = page.locator('[data-composer-input]').first()

    const admitted = page.waitForResponse('**/api/session/prompt')
    const failed = host.whenTurnSettled()
    await input.fill(HELD)
    await input.press('Enter')
    const original = await admitted
    expect(await original.json()).toHaveProperty('result.ok', true)
    const originalBody = original.request().postDataJSON() as { payload: { args: { request: { requestId: string } } } }
    const requestId = originalBody.payload.args.request.requestId
    expect(requestId).toEqual(expect.any(String))
    await failed
    expect(sessionEvents.some(event => event.type === 'step/start')).toBe(false)
    const retry = page.getByRole('button', { name: 'Retry message', exact: true })
    await retry.waitFor()
    await expect.poll(() => retry.isEnabled()).toBe(true)
    expect(await page.getByRole('button', { name: 'Continue generating', exact: true }).count()).toBe(0)
    await expect.poll(() => input.textContent()).toBe('')

    await page.reload({ waitUntil: 'load' })
    await retry.waitFor()
    await expect.poll(() => retry.isEnabled()).toBe(true)
    await input.fill(FOLLOW_UP)
    await compareOrRefreshGolden(FAILED_CLAIM_EXPECTED, await retry.locator('..').ariaSnapshot(), MODE)

    const held = Promise.withResolvers<Route>()
    await page.route('**/api/session/prompt', (route) => { held.resolve(route) }, { times: 1 })
    await retry.focus()
    await retry.press('Enter')
    const request = await held.promise
    expect(request.request().postDataJSON()).toHaveProperty('payload.args.request.requestId', requestId)
    await expect.poll(() => retry.getAttribute('aria-busy')).toBe('true')
    expect(await retry.isEnabled()).toBe(false)
    expect(await input.getAttribute('contenteditable')).toBe('true')
    expect(await input.textContent()).toBe(FOLLOW_UP)

    if (outcome === 'unknown') {
      const settled = host.whenTurnSettled()
      await request.fetch()
      await settled
      const envelope = request.request().postDataJSON() as { rpcId: string }
      await request.fulfill({
        json: {
          type: 'server-response', rpcId: envelope.rpcId,
          result: { ok: false, error: { code: 'session/prompt-outcome-unknown', message: 'Interrupted request', details: { requestId } } },
        },
      })
      const warning = page.getByRole('status').filter({ hasText: 'The model may have received this message.' })
      await warning.waitFor()
      await compareOrRefreshGolden(UNKNOWN_OUTCOME_EXPECTED, await warning.ariaSnapshot(), MODE)
      expect(await retry.count()).toBe(0)
      expect(await input.getAttribute('contenteditable')).toBe('true')
      expect(await input.textContent()).toBe(FOLLOW_UP)
      expect(tripwire.pageErrors).toEqual([])
      return
    }

    const settled = host.whenTurnSettled()
    await request.continue()
    await settled
    await retry.waitFor({ state: 'detached' })
    const userMessage = page.locator('[data-chat-flow-kind="user"]', { hasText: HELD })
    await userMessage.waitFor()
    expect(await userMessage.count()).toBe(1)
    expect(await input.textContent()).toBe(FOLLOW_UP)
    expect(sessionEvents.filter(event => event.type === 'step/start')).not.toHaveLength(0)
    expect(tripwire.pageErrors).toEqual([])
  })
})
