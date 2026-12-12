/** Authenticated, bounded communication with the separately managed browse relay. @module */
import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { z } from 'zod'
import { operation, resolveConnection } from './policy.js'
import { BrowseError, brandSessionId, brandInstanceId, brandBrowserId } from './errors.js'

const versionSchema = z.object({ version: z.literal('0.0.16'), instanceId: z.string().min(1) })
/** @param {unknown} value @returns {value is Record<string, unknown>} */
function isRecordShape(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** The exact relay protocol generation this adapter speaks; a mismatch never reaches session calls.
 * @param {unknown} value @returns {value is {version: '0.0.16', instanceId: string}}
 */
export function isRelayVersion(value) {
  if (!isRecordShape(value)) return false
  return typeof value.version === 'string' && value.version === '0.0.16'
    && typeof value.instanceId === 'string' && value.instanceId.length > 0
}

const sessionSchema = z.object({ session: z.object({ id: z.string(), browser: z.string(), allowedOrigins: z.array(z.string()) }) })
const resultSchema = z.object({ text: z.string(), isError: z.boolean(), warnings: z.array(z.string()).optional(),
  aftermath: z.record(z.string(), z.json()).optional(), session: z.object({ id: z.string() }) })
const extensionStatusSchema = z.object({
  connected: z.boolean().optional(),
  pairingState: z.string().optional(),
  browsers: z.array(z.object({ id: z.string(), connected: z.boolean(), unresponsive: z.boolean().optional() })).optional(),
})

/** Read one private browse relay token; exported for the discovery proof path.
 * @param {string} file - absolute token path. @returns {Promise<string>} the 43-character base64url secret.
 */
export async function token(file) {
  let handle
  try {
    handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  } catch (error) {
    // Symlinks (ELOOP), missing files (ENOENT), and permission errors are all token-invalid:
    // the file cannot be read securely. The original error is chained but never reaches the model.
    throw new BrowseError('BROWSE_TOKEN_INVALID', 'Browser control token file cannot be opened securely', { cause: error })
  }
  try {
    const stat = await handle.stat()
    if (!stat.isFile() || stat.size > 64 || (stat.mode & 0o077) !== 0
      || (process.getuid !== undefined && stat.uid !== process.getuid())) throw new BrowseError('BROWSE_TOKEN_INVALID', 'Browser control token file must be private and owned by this user')
    const buffer = Buffer.alloc(65)
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
    if (bytesRead > 64) throw new BrowseError('BROWSE_TOKEN_INVALID', 'Browser control token file is too large')
    const value = buffer.subarray(0, bytesRead).toString('utf8').trim()
    if (!/^[A-Za-z0-9_-]{43}$/u.test(value)) throw new BrowseError('BROWSE_TOKEN_INVALID', 'Browser control token file is invalid')
    return value
  } finally { await handle.close() }
}

/** One bounded authenticated relay request; only the timeout reason survives the catch.
 * @param {import('./policy.js').ConnectionInput} config
 * @param {string} path
 * @param {Record<string, unknown>|undefined} body
 * @param {AbortSignal} signal
 * @param {number} [timeoutMs]
 * @returns {Promise<unknown>}
 */
async function request(config, path, body, signal, timeoutMs = config.timeoutMs) {
  signal.throwIfAborted()
  const controller = new AbortController()
  const timer = setTimeout(() => { controller.abort(new BrowseError('BROWSE_REQUEST_TIMEOUT', 'Browser control request timed out')) }, timeoutMs)
  const combined = AbortSignal.any([signal, controller.signal])
  let response
  try {
    const secret = await token(config.tokenFile)
    combined.throwIfAborted()
    response = await fetch(config.endpoint + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: combined, redirect: 'error',
    })
    if (!response.ok || !response.body) throw new BrowseError('BROWSE_RELAY_REJECTED', 'Browser control relay rejected the request')
    const reader = response.body.getReader()
    const chunks = []
    let bytes = 0
    try {
      while (true) {
        const chunk = await reader.read()
        if (chunk.done) break
        bytes += chunk.value.byteLength
        if (bytes > config.maxResponseBytes) throw new BrowseError('BROWSE_RESPONSE_TOO_LARGE', 'Browser control response exceeds the configured byte limit')
        chunks.push(chunk.value)
      }
    } finally { await reader.cancel(); reader.releaseLock() }
    combined.throwIfAborted()
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch (error) {
    // Neither local credential paths nor upstream exceptions/bodies reach the model. The original
    // error is intentionally swallowed: it may contain token file paths or relay response detail.
    if (error instanceof BrowseError && error.code === 'BROWSE_REQUEST_TIMEOUT') throw error
    throw new BrowseError('BROWSE_RELAY_UNREACHABLE', 'Browser control request failed or timed out; do not retry an action whose result is unknown', { cause: error })
  } finally {
    clearTimeout(timer)
    if (response?.body && !response.body.locked) await response.body.cancel().catch(() => undefined) // discarding a settled body has nothing to report
  }
}

/** Read a bounded JSON body from a local answer: one byte over the limit or broken JSON
 * yields `undefined`, never a partially trusted object. Shared with the discovery probes.
 * @param {Response} response @param {number} maxBytes @returns {Promise<unknown>}
 */
export async function boundedJson(response, maxBytes) {
  const reader = response.body?.getReader()
  if (reader === undefined) return undefined
  const chunks = []
  let bytes = 0
  try {
    while (true) {
      const chunk = await reader.read()
      if (chunk.done) break
      bytes += chunk.value.byteLength
      if (bytes > maxBytes) return undefined
      chunks.push(chunk.value)
    }
  } finally {
    await reader.cancel().catch(() => undefined) // abandoning the rest of the body is the point; nothing to report
    reader.releaseLock()
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch (parseError) {
    void parseError // malformed JSON from a foreign answer is `undefined`: observation never guesses
  }
}

/** Read the relay's version and connected-extension state without creating a session.
 * Every failure leaves as a stable code: transport faults are `BROWSE_RELAY_UNREACHABLE`,
 * a non-answer `BROWSE_RELAY_REJECTED`, a foreign generation or malformed protocol document
 * `BROWSE_RELAY_VERSION_MISMATCH`; the probe has its own bounded timeout and byte limit.
 * @param {import('./policy.js').ConnectionInput} input - explicit user-approved connection configuration.
 * @param {AbortSignal} signal - caller cancellation.
 * @returns {Promise<{ instanceId: import('./errors.js').BrowseInstanceId, pairingState: string|undefined, browsers: { id: import('./errors.js').BrowseBrowserId, connected: boolean }[] }>} observed relay identity, pairing state and per-browser connection state.
 */
export async function probeBrowse(input, signal) {
  const config = resolveConnection(input)
  const controller = new AbortController()
  const timer = setTimeout(() => { controller.abort(new BrowseError('BROWSE_REQUEST_TIMEOUT', 'Browser control request timed out')) }, config.timeoutMs)
  const combined = AbortSignal.any([signal, controller.signal])
  try {
    // Read the version document outside the request wrapper's message-swallowing catch, so a
    // protocol-generation mismatch stays distinguishable from an unreachable relay. The value is
    // public version metadata; no credential or upstream body detail leaves this function.
    const secret = await token(config.tokenFile)
    combined.throwIfAborted()
    const response = await fetch(`${config.endpoint}/version`, { headers: { authorization: `Bearer ${secret}` }, signal: combined, redirect: 'error' })
    if (!response.ok) { await response.body?.cancel().catch(() => undefined); throw new BrowseError('BROWSE_RELAY_REJECTED', 'Browser control relay rejected the version request') } // discarding an error body has nothing to report
    const raw = await boundedJson(response, config.maxResponseBytes)
    if (!isRelayVersion(raw)) throw new BrowseError('BROWSE_RELAY_VERSION_MISMATCH', 'Browser control relay does not speak the pinned protocol generation')
    const parsedStatus = extensionStatusSchema.safeParse(await request(config, '/extension/status', undefined, signal))
    if (!parsedStatus.success) throw new BrowseError('BROWSE_RELAY_VERSION_MISMATCH', 'Browser control relay status did not match the pinned protocol')
    const browsers = (parsedStatus.data.browsers ?? []).map(browser => ({ id: brandBrowserId(browser.id), connected: browser.connected }))
    return { instanceId: brandInstanceId(raw.instanceId), pairingState: parsedStatus.data.pairingState, browsers }
  } catch (error) {
    if (error instanceof BrowseError) throw error
    if (combined.aborted) throw signal.aborted ? signal.reason : new BrowseError('BROWSE_REQUEST_TIMEOUT', 'Browser control request timed out')
    throw new BrowseError('BROWSE_RELAY_UNREACHABLE', 'Browser control version probe failed or timed out; do not assume a relay answered', { cause: error })
  } finally { clearTimeout(timer) }
}

/** Open a unique browser session on the configured local relay; never install or pair it.
 * @param {import('./policy.js').ConnectionInput} input - explicit user-approved connection configuration.
 * @param {AbortSignal} signal - resource-owner cancellation.
 * @returns {Promise<{ execute: (method: string, args: unknown, currentSignal: AbortSignal) => Promise<string>, close: () => Promise<void> }>} connection whose cleanup affects only the newly allocated session.
 */
export async function openBrowse(input, signal) {
  const config = resolveConnection(input)
  const version = versionSchema.safeParse(await request(config, '/version', undefined, signal))
  if (!version.success) throw new BrowseError('BROWSE_RELAY_VERSION_MISMATCH', 'Browser control relay does not speak the pinned protocol generation')
  const instanceId = brandInstanceId(version.data.instanceId)
  const id = brandSessionId(`ocean-${randomUUID()}`)
  let poisoned = false
  /** @type {Promise<void>|undefined} */
  let closing
  const checkInstance = async (/** @type {AbortSignal} */ currentSignal) => {
    const current = versionSchema.safeParse(await request(config, '/version', undefined, currentSignal))
    if (!current.success || current.data.instanceId !== instanceId) throw new BrowseError('BROWSE_SESSION_CHANGED', 'Browser control relay changed; start a new Ocean session')
  }
  const close = () => closing ??= (async () => {
    poisoned = true
    const cleanupSignal = new AbortController().signal
    await checkInstance(cleanupSignal)
    z.object({ id: z.literal(id), deleted: z.boolean() }).parse(await request(config, '/cli/session/delete', { id }, cleanupSignal))
    // A matching id with deleted:false confirms the session was already absent.
  })()
  try {
    const created = sessionSchema.parse(await request(config, '/cli/session/new', {
      id, browser: config.browser, allowedOrigins: config.allowedOrigins,
    }, signal))
    if (created.session.id !== id || created.session.browser !== config.browser
      || JSON.stringify(created.session.allowedOrigins) !== JSON.stringify(config.allowedOrigins)) {
      throw new BrowseError('BROWSE_SESSION_CONFIRMATION_FAILED', 'Browser control session configuration was not confirmed')
    }
    signal.throwIfAborted()
  } catch (error) {
    try { await close() } catch (cleanupError) {
      // Cleanup failure after a create failure means the session state is unknown. The original
      // create error is more informative; the cleanup cause is chained for diagnostics.
      throw new BrowseError('BROWSE_CLEANUP_FAILED', 'Browser control session startup and cleanup were not confirmed; inspect the relay before reconnecting', { cause: cleanupError })
    }
    throw error
  }
  return {
    /**
     * @param {string} method @param {unknown} args @param {AbortSignal} currentSignal
     * @returns {Promise<string>}
     */
    async execute(method, args, currentSignal) {
      if (poisoned || closing) throw new BrowseError('BROWSE_SESSION_POISONED', 'Browser control session has an uncertain result or is closed; start a new Ocean session')
      const code = operation(method, args, config.allowedOrigins)
      currentSignal.throwIfAborted()
      try {
        await checkInstance(currentSignal)
        const result = resultSchema.parse(await request(config, '/cli/execute', {
          sessionId: id, createIfMissing: false, code, timeoutMs: config.timeoutMs,
        }, currentSignal, method === 'handoff' ? config.handoffTimeoutMs : config.timeoutMs))
        if (result.session.id !== id) throw new BrowseError('BROWSE_SESSION_CHANGED', 'Browser control returned a different session')
        if (result.isError) {
          const diagnostics = JSON.stringify({ warnings: result.warnings, aftermath: result.aftermath })
            .slice(0, Math.floor((config.maxResponseBytes - 128) / 4))
          throw new BrowseError('BROWSE_ACTION_FAILED', `Browse action failed; inspect the page before continuing. ${diagnostics}`)
        }
        return result.warnings || result.aftermath
          ? JSON.stringify({ text: result.text, warnings: result.warnings, aftermath: result.aftermath })
          : result.text
      } catch (error) {
        poisoned = true
        throw error
      }
    },
    close,
  }
}
