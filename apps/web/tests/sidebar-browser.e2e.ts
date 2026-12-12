/** Keyless Browser-tab coverage through the shipped Web composition. */
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Browser, Page } from 'playwright'
import { chromium } from 'playwright'
import { afterAll, beforeAll, describe, expect, it, onTestFailed } from 'vitest'
import type {} from '@ocean/ocean-agent'
import {
  assertFixtureInventory,
  compareOrRefreshGolden,
  launchWebScaffold,
  watchConsole,
  webSnapshotMode,
  type WebScaffold,
} from './scaffold.ts'
import { connectFreshWorkspace, saveFailureShot } from './support.ts'

const FIXTURE = fileURLToPath(new URL('../../../snapshots/web/lifecycle-chrome/session.v3.jsonl', import.meta.url))
const SNAPSHOT_DIR = fileURLToPath(new URL('../../../snapshots/web/sidebar-browser', import.meta.url))
const EXPECTED = join(SNAPSHOT_DIR, 'browser.expected.md')
const MODE = webSnapshotMode()
const PROMPT = 'Reply with the single word LIGHTHOUSE and stop.'

describe.skipIf(MODE === 'record')('web e2e: Sidebar Browser', () => {
  let scaffold: WebScaffold
  let browser: Browser
  let page: Page
  let tripwire: ReturnType<typeof watchConsole>

  beforeAll(async () => {
    scaffold = await launchWebScaffold({
      replayFixture: FIXTURE,
      compareReplaySession: false,
      extraOverlayPath: fileURLToPath(new URL('./sidebar-browser.overlay.yml', import.meta.url)),
    })
    browser = await chromium.launch()
    const context = await browser.newContext({ viewport: { width: 1680, height: 1000 }, locale: 'en-US', timezoneId: 'Asia/Shanghai' })
    page = await context.newPage()
    await context.route('https://browser.test/**', async (route) => {
      const name = new URL(route.request().url()).pathname.slice(1) || 'one'
      await route.fulfill({
        contentType: 'text/html',
        body: `<h1>${name}</h1><a href="/inside">Inside navigation</a><p>isolated HTTPS fixture</p>`,
      })
    })
    await page.route('http://127.0.0.1:3080/**', async route => route.fulfill({
      contentType: 'text/html',
      body: '<h1>loopback</h1>',
    }))
    tripwire = watchConsole(page)
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    await connectFreshWorkspace(page, scaffold.workspaceCwd)
  })

  afterAll(async () => {
    await browser?.close()
    await scaffold?.close()
  })

  it('navigates sandboxed HTTP(S) with application-known history', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-sidebar-browser'))
    const settled = scaffold.whenTurnSettled()
    const composer = page.locator('[data-composer-input]').first()
    await composer.fill(PROMPT)
    await composer.press('Enter')
    await settled
    await page.getByText('LIGHTHOUSE', { exact: true }).waitFor({ timeout: 15_000 })
    const column = page.locator('[data-rightbar-col]')
    await page.locator('[data-sidebar-right-expand]').click()
    await page.emulateMedia({ colorScheme: 'dark' })
    const address = column.getByRole('searchbox', { name: 'Search files or enter URL' })
    await address.waitFor()
    await page.screenshot({ path: fileURLToPath(new URL('../../../.artifacts/guide-dark.png', import.meta.url)), animations: 'disabled' })
    await address.fill('https://browser.test/one')
    await address.press('Enter')
    const input = column.getByRole('textbox', { name: 'Enter an HTTP(S) address' })
    const frame = column.locator('[data-sidebar-browser-frame]')
    await frame.waitFor({ state: 'visible' })
    await page.frameLocator('[data-sidebar-browser-frame]').getByRole('heading', { name: 'one' }).waitFor()
    const width = () => frame.evaluate(node => node.clientWidth)
    const fullWidth = await width()
    expect(fullWidth).toBeGreaterThan(390)
    await column.getByRole('button', { name: 'Browser menu' }).click()
    await page.getByRole('menuitem', { name: 'Phone preview' }).click()
    await expect.poll(width).toBe(390)
    await page.screenshot({ path: fileURLToPath(new URL('../../../.artifacts/ocean-browser-phone.png', import.meta.url)), animations: 'disabled' })
    await column.getByRole('button', { name: 'Browser menu' }).click()
    await page.getByRole('menuitem', { name: 'Restore full width' }).click()
    await expect.poll(width).toBe(fullWidth)
    await page.screenshot({ path: fileURLToPath(new URL('../../../.artifacts/ocean-browser-panel.png', import.meta.url)), animations: 'disabled' })
    expect(await frame.getAttribute('allow')).toBeNull()
    await column.getByRole('button', { name: 'Disable sandbox restrictions' }).click()
    await expect.poll(() => frame.getAttribute('sandbox')).toBeNull()
    await column.getByText('Sandbox restrictions are disabled; the page can navigate the top-level app and use downloads, modal dialogs, and input locks.', { exact: true }).waitFor()
    await column.getByRole('button', { name: 'Restore sandbox restrictions' }).click()
    await expect.poll(() => frame.getAttribute('sandbox')).toBe('allow-scripts allow-forms allow-same-origin allow-popups allow-popups-to-escape-sandbox')
    await page.frameLocator('[data-sidebar-browser-frame]').getByRole('link', { name: 'Inside navigation' }).click()
    await page.frameLocator('[data-sidebar-browser-frame]').getByRole('heading', { name: 'inside' }).waitFor()
    await column.getByText('URL changed', { exact: true }).waitFor()
    expect(await column.getByRole('button', { name: 'Back', exact: true }).isDisabled()).toBe(true)
    expect(await column.getByRole('button', { name: 'Forward', exact: true }).isDisabled()).toBe(true)
    expect(await column.getByRole('button', { name: 'Open in system browser', exact: true }).isDisabled()).toBe(true)
    await column.getByRole('button', { name: 'Reload' }).click()
    await page.frameLocator('[data-sidebar-browser-frame]').getByRole('heading', { name: 'one' }).waitFor()
    await input.fill('https://browser.test/two')
    await input.press('Enter')
    await page.frameLocator('[data-sidebar-browser-frame]').getByRole('heading', { name: 'two' }).waitFor()
    await column.getByRole('button', { name: 'Back', exact: true }).click()
    await page.frameLocator('[data-sidebar-browser-frame]').getByRole('heading', { name: 'one' }).waitFor()
    await column.getByRole('button', { name: 'Forward', exact: true }).click()
    await page.frameLocator('[data-sidebar-browser-frame]').getByRole('heading', { name: 'two' }).waitFor()

    const openHistory = async (owner: Page) => {
      await owner.getByRole('button', { name: 'Browser menu' }).click()
      await owner.getByRole('menuitem', { name: 'History', exact: true }).click()
      return owner.getByRole('region', { name: 'History', exact: true })
    }
    const history = await openHistory(page)
    const search = history.getByRole('searchbox', { name: 'Search history' })
    await search.fill('/one')
    const match = history.getByRole('button', { name: /https:\/\/browser\.test\/one/ })
    await match.click()
    await page.frameLocator('[data-sidebar-browser-frame]').getByRole('heading', { name: 'one' }).waitFor()
    await openHistory(page)
    expect(await history.getByRole('listitem').count()).toBe(2)
    const second = await page.context().newPage()
    const secondErrors = watchConsole(second)
    await second.goto(page.url(), { waitUntil: 'load' })
    await second.getByText('LIGHTHOUSE', { exact: true }).waitFor()
    const secondHistory = await openHistory(second)
    await secondHistory.getByText('https://browser.test/two', { exact: true }).waitFor()
    await history.getByRole('button', { name: 'Clear history' }).click()
    await history.getByRole('button', { name: 'Delete', exact: true }).click()
    await history.getByText('No browsing history yet', { exact: true }).waitFor()
    await secondHistory.getByText('No browsing history yet', { exact: true }).waitFor()
    await secondHistory.getByRole('button', { name: 'Close', exact: true }).click()
    const secondAddress = second.getByRole('textbox', { name: 'Enter an HTTP(S) address' })
    await secondAddress.fill('https://browser.test/three')
    await secondAddress.press('Enter')
    await second.frameLocator('[data-sidebar-browser-frame]').getByRole('heading', { name: 'three' }).waitFor()
    await history.getByText('https://browser.test/three', { exact: true }).waitFor()
    expect(await history.getByRole('listitem').count()).toBe(1)
    await page.reload({ waitUntil: 'load' })
    await page.getByText('LIGHTHOUSE', { exact: true }).waitFor()
    await openHistory(page)
    await history.getByText('https://browser.test/three', { exact: true }).waitFor()
    const restoredVisits = await history.getByRole('listitem').locator('button > span').allTextContents()
    expect(restoredVisits).toEqual(['https://browser.test/three'])
    expect(secondErrors.pageErrors).toEqual([])
    expect(secondErrors.warnings).toEqual([])
    await second.close()
    await history.getByRole('button', { name: 'Close', exact: true }).click()

    await input.fill('http://127.0.0.1:3080/preview')
    await input.press('Enter')
    await page.frameLocator('[data-sidebar-browser-frame]').getByRole('heading', { name: 'loopback' }).waitFor()
    expect(await frame.getAttribute('sandbox')).toBe('allow-scripts allow-forms allow-same-origin allow-popups allow-popups-to-escape-sandbox')

    await input.fill('file:///work/index.html')
    await input.press('Enter')
    const blocked = await column.getByRole('alert').innerText()
    expect(blocked).toBe('Only HTTP and HTTPS addresses are supported; use Document Preview for local files.')
    expect(tripwire.pageErrors).toEqual([])
    expect(tripwire.warnings).toEqual([])
    await mkdir(SNAPSHOT_DIR, { recursive: true })
    await compareOrRefreshGolden(EXPECTED, [
      '# Sidebar Browser', '',
      '- HTTPS sandbox: allow-scripts allow-forms allow-same-origin allow-popups allow-popups-to-escape-sandbox',
      '- Permissions Policy: browser defaults',
      '- Sandbox toggle: per-tab and temporary',
      '- Unknown navigation: marker shown; Back, Forward, and external-open disabled',
      '- HTTPS history: one -> two -> one -> two',
      '- Phone preview: 390 CSS pixels, then restore the original width',
      '- Browser menu: search History, reopen a page, confirm deletion and see the empty history',
      `- Shared history after clearing in one window, visiting in the other, and reloading: ${restoredVisits.join(', ')}`,
      '- Loopback HTTP: loaded under the default sandbox',
      `- Invalid protocol: ${blocked}`,
    ].join('\n'), MODE)
    await assertFixtureInventory(SNAPSHOT_DIR, ['browser.expected.md'])
  })
})
