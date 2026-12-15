import { describe, expect, it, vi } from 'vitest'
import {
  BrowseError, CHROME_WEB_STORE_URL, EXTENSION_ID, EXTENSION_WAKE_URL, openExtensionWake, openRoute, storeListingUrl,
} from './sources.ts'

type ExecArgs = [command: string, args: string[], options: { timeout: number; killSignal: NodeJS.Signals; signal?: AbortSignal }]

async function failureOf(run: Promise<unknown>): Promise<{ code?: string; message?: string }> {
  try { await run } catch (error: unknown) { return error as { code?: string; message?: string } }
  throw new Error('expected the operation to reject')
}

describe('extension install URLs', () => {
  it('resolves only exact HTTPS listings without credentials', () => {
    expect(storeListingUrl()).toBe(CHROME_WEB_STORE_URL)
    expect(storeListingUrl('https://example.com/detail')).toBe('https://example.com/detail')
    for (const candidate of ['', 'not-a-url', 'http://example.com/detail', 'https://user:pass@example.com/detail']) {
      expect(storeListingUrl(candidate)).toBeUndefined()
    }
    expect(storeListingUrl(42)).toBeUndefined()
  })

  it('publishes the pinned extension identity and wake route', () => {
    expect(EXTENSION_ID).toHaveLength(32)
    expect(EXTENSION_WAKE_URL).toBe(`chrome-extension://${EXTENSION_ID}/onboarding.html?wake=1`)
  })
})

describe('opening the store listing', () => {
  it('opens the exact https route through the platform opener', async () => {
    const exec = vi.fn(async (..._args: ExecArgs) => {})
    const signal = new AbortController().signal
    await openRoute(CHROME_WEB_STORE_URL, signal, exec)
    expect(exec).toHaveBeenCalledTimes(1)
    const [command, args, options] = exec.mock.calls[0] ?? []
    expect(command).toBe(process.platform === 'darwin' ? 'open' : 'xdg-open')
    expect(args).toEqual([CHROME_WEB_STORE_URL])
    expect(options).toMatchObject({ timeout: 30_000, killSignal: 'SIGKILL' })
  })

  it.each([
    ['non-string', 42], ['malformed', 'http://['], ['non-https', 'http://example.com/'],
    ['credentials', 'https://user:pass@example.com/'],
  ])('rejects %s routes before opening anything', async (_label, url) => {
    const exec = vi.fn(async (..._args: ExecArgs) => {})
    expect((await failureOf(openRoute(url, new AbortController().signal, exec))).code).toBe('BROWSE_INSTALL_URL_INVALID')
    expect(exec).not.toHaveBeenCalled()
  })

  it('reports opener faults, preserves caller cancellation and already-aborted signals', async () => {
    const failure = vi.fn(async (..._args: ExecArgs) => { throw new Error('opener missing') })
    expect((await failureOf(openRoute(CHROME_WEB_STORE_URL, new AbortController().signal, failure))).code).toBe('BROWSE_INSTALL_OPEN_FAILED')

    const aborting = vi.fn(async () => { throw new Error('opener rejected') })
    const controller = new AbortController()
    const reason = new Error('person cancelled')
    controller.abort(reason)
    expect(await failureOf(openRoute(CHROME_WEB_STORE_URL, controller.signal, aborting))).toBe(reason)

    const already = new AbortController()
    already.abort(reason)
    const never = vi.fn(async (..._args: ExecArgs) => {})
    expect(await failureOf(openRoute(CHROME_WEB_STORE_URL, already.signal, never))).toBe(reason)
    expect(never).not.toHaveBeenCalled()
  })

  it('propagates a typed opener failure unchanged', async () => {
    const typed = new BrowseError('BROWSE_INSTALL_URL_INVALID', 'typed')
    const failing = vi.fn(async (..._args: ExecArgs) => { throw typed })
    expect(await failureOf(openRoute(CHROME_WEB_STORE_URL, new AbortController().signal, failing))).toBe(typed)
  })
})

describe('waking the extension worker', () => {
  it('opens the published extension page with the platform opener', async () => {
    const exec = vi.fn(async (..._args: ExecArgs) => {})
    await openExtensionWake(new AbortController().signal, exec)
    const [command, args, options] = exec.mock.calls[0] ?? []
    expect(command).toBe(process.platform === 'darwin' ? 'open' : 'xdg-open')
    expect(args).toEqual(process.platform === 'darwin'
      ? ['-g', '-a', 'Google Chrome', EXTENSION_WAKE_URL]
      : [EXTENSION_WAKE_URL])
    expect(options).toMatchObject({ timeout: 30_000, killSignal: 'SIGKILL' })
  })

  it.each([
    'not-a-url', 'https://example.com/onboarding.html?wake=1',
    `chrome-extension://${'b'.repeat(32)}/onboarding.html?wake=1`,
    `chrome-extension://${EXTENSION_ID}/other.html?wake=1`,
    `chrome-extension://${EXTENSION_ID}/onboarding.html?wake=0`,
    `chrome-extension://${EXTENSION_ID}/onboarding.html?wake=1#fragment`,
    `chrome-extension://user@${EXTENSION_ID}/onboarding.html?wake=1`,
  ])('rejects an unpinned wake URL %s', async (url) => {
    const exec = vi.fn(async (..._args: ExecArgs) => {})
    expect((await failureOf(openExtensionWake(new AbortController().signal, exec, url))).code).toBe('BROWSE_INSTALL_URL_INVALID')
    expect(exec).not.toHaveBeenCalled()
  })

  it('reports wake opener failure and preserves cancellation', async () => {
    const failing = vi.fn(async (..._args: ExecArgs) => { throw new Error('no Chrome') })
    expect((await failureOf(openExtensionWake(new AbortController().signal, failing))).code).toBe('BROWSE_BROWSER_WAKE_FAILED')
    const controller = new AbortController()
    const reason = new Error('cancelled wake')
    controller.abort(reason)
    expect(await failureOf(openExtensionWake(controller.signal, failing))).toBe(reason)
  })
})
