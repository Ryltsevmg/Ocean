/** Official install route for the Ocean browser extension. @module
 * The extension is published by Ocean in the Chrome Web Store. This module never
 * downloads, builds or installs anything: it opens that listing with the platform
 * opener and reports an opener failure as a typed code. */
import { BrowseError } from './errors.js'

/** Chrome Web Store listing of the Ocean browser extension. */
export const CHROME_WEB_STORE_URL = 'https://chromewebstore.google.com/detail/ocean-browser-control/eonbfcgnhilkjkmjnccdpcfaompmclkl'
/** Published Ocean browser extension identity. */
export const EXTENSION_ID = 'eonbfcgnhilkjkmjnccdpcfaompmclkl'
/** One-shot onboarding page that wakes the extension's worker; 0.1.2 closes it when connected. */
export const EXTENSION_WAKE_URL = `chrome-extension://${EXTENSION_ID}/onboarding.html?wake=1`

const OPEN_TIMEOUT_MS = 30000

/**
 * @typedef {(command: string, args: string[], options: { timeout: number, killSignal: NodeJS.Signals, signal?: AbortSignal }) => Promise<void>} OpenerExec
 */

/** Resolve the store listing the install action may open.
 * @param {string} [candidate] - listing candidate; defaults to the Ocean extension listing.
 * @returns {string|undefined} the exact https URL without credentials, or undefined when unusable.
 */
export function storeListingUrl(candidate = CHROME_WEB_STORE_URL) {
  if (typeof candidate !== 'string' || candidate === '') return undefined
  let parsed
  try { parsed = new URL(candidate) } catch (error) {
    // A malformed listing is not a listing; the caller reports a typed failure instead.
    void error
    return undefined
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return undefined
  return candidate
}

/** Open the store listing with the platform opener; injectable for tests.
 * @param {unknown} url - expected absolute https URL. @param {AbortSignal} signal - caller cancellation.
 * @param {OpenerExec} [exec] - opener executor.
 */
export async function openRoute(url, signal, exec = defaultExec) {
  if (typeof url !== 'string') throw new BrowseError('BROWSE_INSTALL_URL_INVALID', 'Install route URL is not a string')
  let parsed
  try { parsed = new URL(url) } catch (error) {
    throw new BrowseError('BROWSE_INSTALL_URL_INVALID', 'Install route must be an exact public https URL', { cause: error })
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
    throw new BrowseError('BROWSE_INSTALL_URL_INVALID', 'Install route must be an exact public https URL')
  }
  const command = process.platform === 'darwin' ? 'open' : 'xdg-open'
  try {
    signal.throwIfAborted()
    await exec(command, [url], { timeout: OPEN_TIMEOUT_MS, killSignal: 'SIGKILL', signal })
  } catch (error) {
    // Caller cancellation is the person's decision, never an opener failure; the exact reason
    // object propagates. Only real opener faults become BROWSE_INSTALL_OPEN_FAILED.
    if (error instanceof BrowseError) throw error
    if (signal.aborted) throw signal.reason
    throw new BrowseError('BROWSE_INSTALL_OPEN_FAILED', 'The install route could not be opened; no browser state was changed', { cause: error })
  }
}

/**
 * @param {string} command @param {string[]} args
 * @param {{ timeout: number, killSignal: NodeJS.Signals, signal?: AbortSignal }} options
 * @returns {Promise<void>}
 */
async function defaultExec(command, args, options) {
  const { execFile } = await import('node:child_process')
  return new Promise((resolve, reject) => {
    execFile(command, args, options, (/** @type {Error|null|undefined} */ error) => error ? reject(error) : resolve(undefined))
  })
}

/** Open the extension wake page in Chrome. The page only wakes the extension's service worker;
 * it never installs, pairs or changes anything. Injected executor for tests.
 * @param {AbortSignal} signal - caller cancellation.
 * @param {OpenerExec} [exec] - opener executor.
 * @param {string} [url] - wake URL; defaults to the published extension's page.
 */
export async function openExtensionWake(signal, exec = defaultExec, url = EXTENSION_WAKE_URL) {
  let parsed
  try { parsed = new URL(url) } catch (error) {
    throw new BrowseError('BROWSE_INSTALL_URL_INVALID', 'Browser wake route is not an extension URL', { cause: error })
  }
  if (parsed.protocol !== 'chrome-extension:' || parsed.hostname !== EXTENSION_ID || parsed.pathname !== '/onboarding.html'
    || parsed.search !== '?wake=1' || parsed.hash || parsed.username || parsed.password) {
    throw new BrowseError('BROWSE_INSTALL_URL_INVALID', 'Browser wake route is not the published extension page')
  }
  const command = process.platform === 'darwin' ? 'open' : 'xdg-open'
  const args = process.platform === 'darwin' ? ['-g', '-a', 'Google Chrome', url] : [url]
  try {
    signal.throwIfAborted()
    await exec(command, args, { timeout: OPEN_TIMEOUT_MS, killSignal: 'SIGKILL', signal })
  } catch (error) {
    // Caller cancellation is the person's decision; only real opener faults become the wake code.
    if (error instanceof BrowseError) throw error
    if (signal.aborted) throw signal.reason
    throw new BrowseError('BROWSE_BROWSER_WAKE_FAILED', 'The browser wake page could not be opened; open Chrome and try again', { cause: error })
  }
}
