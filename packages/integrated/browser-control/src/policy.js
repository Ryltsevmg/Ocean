/** Fixed browser operations and profile-owned connection validation. @module */
import { isAbsolute } from 'node:path'
import { isIP } from 'node:net'
import { z } from 'zod'
import { BrowseError } from './errors.js'

/**
 * @typedef {object} ConnectionInput
 * @property {string} endpoint
 * @property {string} tokenFile
 * @property {string} browser
 * @property {string[]} allowedOrigins
 * @property {number} timeoutMs
 * @property {number} handoffTimeoutMs
 * @property {number} maxResponseBytes
 */

/** Validate configuration without contacting a browser or reading credentials.
 * @param {ConnectionInput} config - profile-owned connection and operation limits.
 * @returns {ConnectionInput} normalized validated settings.
 */
export function resolveConnection(config) {
  const endpoint = new URL(config.endpoint)
  if (endpoint.protocol !== 'http:' || endpoint.hostname !== '127.0.0.1' || endpoint.username || endpoint.password
    || endpoint.pathname !== '/' || endpoint.search || endpoint.hash || !endpoint.port) {
    throw new BrowseError('BROWSE_CONFIG_INVALID', 'Browser control requires an explicit http://127.0.0.1:port relay')
  }
  if (!isAbsolute(config.tokenFile) || !config.browser.trim()) throw new BrowseError('BROWSE_CONFIG_INVALID', 'Browser control requires an absolute tokenFile and browser id')
  if (!Number.isInteger(config.handoffTimeoutMs) || config.handoffTimeoutMs < 1000 || config.handoffTimeoutMs > 600000
    || !Number.isInteger(config.timeoutMs) || config.timeoutMs < 100 || config.timeoutMs > 120000
    || !Number.isInteger(config.maxResponseBytes) || config.maxResponseBytes < 1024 || config.maxResponseBytes > 1000000) {
    throw new BrowseError('BROWSE_CONFIG_INVALID', 'Browser control operation limits are invalid')
  }
  if (!config.allowedOrigins.length || config.allowedOrigins.length > 100) throw new BrowseError('BROWSE_CONFIG_INVALID', 'Browser control requires a non-empty origin allowlist')
  for (const origin of config.allowedOrigins) {
    const url = new URL(origin)
    if (url.origin !== origin || url.protocol !== 'https:' || url.username || url.password
      || isIP(url.hostname) || !url.hostname.includes('.') || url.hostname.endsWith('.local') || url.hostname.includes('*')) {
      throw new BrowseError('BROWSE_ORIGIN_REJECTED', 'Browser control allows exact public HTTPS origins only')
    }
  }
  return { ...config, endpoint: endpoint.origin, allowedOrigins: [...new Set(config.allowedOrigins)] }
}

const reference = z.string().regex(/^e[0-9]+$/u).max(32)
/** Model argument schemas; no upstream session selector or arbitrary JavaScript is exposed. */
export const inputs = {
  navigate: z.strictObject({ url: z.url().max(8192) }),
  snapshot: z.strictObject({}),
  click: z.strictObject({ ref: reference }),
  fill: z.strictObject({ ref: reference, text: z.string().max(4096) }),
  handoff: z.strictObject({ message: z.string().min(1).max(1000) }),
}

/** Compile one validated narrow operation into fixed upstream source.
 * @param {string} method - operation selected by the provider, not by a page.
 * @param {unknown} input - untrusted tool JSON.
 * @param {readonly string[]} origins - immutable user-owned navigation allowlist.
 * @returns {string} fixed code with values encoded only as JSON string literals.
 */
export function operation(method, input, origins) {
  const guard = `if (!${JSON.stringify(origins)}.includes(new URL(page.url()).origin)) throw new Error("Page is outside the approved origins");\n`
  switch (method) {
    case 'navigate': {
      const { url } = inputs.navigate.parse(input)
      const parsed = new URL(url)
      if (parsed.username || parsed.password || !origins.includes(parsed.origin)) throw new BrowseError('BROWSE_ORIGIN_REJECTED', 'URL is outside the approved origins')
      // The destination origin is checked before goto; the guard re-checks the landed page so a redirect cannot hand the model a foreign snapshot.
      return `await page.goto(${JSON.stringify(url)});\n` + guard + 'return await snapshot();'
    }
    case 'snapshot':
      inputs.snapshot.parse(input)
      return guard + 'return await snapshot();'
    case 'click': {
      const { ref } = inputs.click.parse(input)
      return guard + `await ref(${JSON.stringify(ref)}).click(); return await snapshot();`
    }
    case 'fill': {
      const { ref, text } = inputs.fill.parse(input)
      return guard + `const locator = ref(${JSON.stringify(ref)}); const sensitive = await locator.evaluate(el => el.type === "password" || /password|one-time-code|cc-/i.test(el.autocomplete || "")); if (sensitive) throw new Error("Use human handoff for sensitive input"); await locator.fill(${JSON.stringify(text)}); return await snapshot();`
    }
    case 'handoff': {
      const { message } = inputs.handoff.parse(input)
      return guard + `await handoff(${JSON.stringify(message)}); return await snapshot();`
    }
    default: throw new BrowseError('BROWSE_OPERATION_UNKNOWN', 'Unknown browser operation')
  }
}
