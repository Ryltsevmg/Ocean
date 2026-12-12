/** Stable human-facing setup owner; never grants authority through model tools. @module */
import { createHash } from 'node:crypto'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { Service } from '@deepseek-ai/cordis'
import { z } from 'zod'
import { Config } from './config.js'
import { resolveConnection } from './policy.js'
import { probeBrowse } from './relay.js'
import { discoverRelays } from './discovery.js'
import { openExtensionWake, openRoute, storeListingUrl } from './install.js'
import { BrowserLifecycle } from './lifecycle.js'
import { ENDPOINTS } from './rpc-contract.js'
import { BrowseError } from './errors.js'
import { awaitOperation } from './session-resources.js'

const blockedRoots = new WeakSet()

/** @param {Record<string, string|undefined>} env @param {string} home @returns {{ dataRoot: string, stateRoot: string }} */
export function defaultRoots(env, home) {
  // Upstream gives OPENCODE_BROWSER_HOME precedence over both XDG roots, but only for the real
  // home directory (cli/src/paths.ts:13-16); isolated test relays keep everything under it directly.
  const isolated = env.OPENCODE_BROWSER_HOME
  if (typeof isolated === 'string' && isolated.length > 0 && home === homedir()) return { dataRoot: isolated, stateRoot: isolated }
  /** @param {string|undefined} value @param {string} fallback @returns {string} */
  const xdg = (value, fallback) => join(value && isAbsolute(value) ? value : join(home, fallback), 'browse')
  return { dataRoot: xdg(env.XDG_DATA_HOME, '.local/share'), stateRoot: xdg(env.XDG_STATE_HOME, '.local/state') }
}

/** Background observation cadence for the configured relay. */
export const RELAY_POLL_MS = 5000
/** How long a tool call waits for the paired browser to wake and connect. */
export const WAKE_TIMEOUT_MS = 20000
const WAKE_POLL_MS = 500

const requestSchema = z.strictObject({
  revision: z.string().min(1), enabled: z.boolean(), endpoint: z.string().max(1024),
  tokenFile: z.string().max(4096), browser: z.string().max(256),
  allowedOrigins: z.array(z.string().max(2048)).max(100),
})

/**
 * @typedef {object} RelayObservation
 * @property {string} state
 * @property {boolean} paired
 * @property {boolean} pairedOffline
 * @property {number} observedAt
 * @property {import('./errors.js').BrowseInstanceId} [instanceId]
 * @property {{ id: string, connected: boolean }[]} [browsers]
 */
/**
 * @typedef {object} SetupOptions
 * @property {import('./install.js').OpenerExec} [execOpener]
 * @property {number} [wakeTimeoutMs] - wake deadline override; defaults to WAKE_TIMEOUT_MS.
 */

/** One setup service per Host root; failed cleanup blocks replacement authority. */
export class BrowserSetup extends Service {
  /**
   * @param {any} ctx - Cordis context; service augmentations are ambient declaration merging
   *   on the Host and cannot be narrowed from JS.
   * @param {SetupOptions} [options]
   */
  constructor(ctx, options = {}) {
    super(ctx, 'browserSetup')
    this.lifecycle = new BrowserLifecycle(blockedRoots.has(ctx.root))
    /** @type {RelayObservation} */
    this.relayState = { state: 'unconfigured', paired: false, pairedOffline: false, observedAt: Date.now() }
    /** @type {Promise<void>} */
    this.pollQueue = Promise.resolve()
    /** @type {AbortController|undefined} */
    this.observing = undefined
    /** @type {import('./install.js').OpenerExec|undefined} */
    this.execOpener = options.execOpener
    /** @type {Promise<void>|undefined} */
    this.waking = undefined
    /** Setup-owned wake lifetime; a caller teardown must not abort the shared wake. */
    this.wakeLifetime = new AbortController()
    this.wakeTimeoutMs = options.wakeTimeoutMs ?? WAKE_TIMEOUT_MS
    ctx.effect(() => async () => {
      this.wakeLifetime.abort(new Error('Browser setup disposed'))
      try { await this.lifecycle.dispose() } catch (error) {
        // A failed dispose means the next root reuse must start blocked; re-throw preserves the
        // original BrowseError code for upstream diagnostics.
        blockedRoots.add(ctx.root)
        throw error
      }
    }, 'browser-control.setup.dispose')
    ctx.effect(() => {
      const controller = new AbortController()
      this.observing = controller
      const timer = setInterval(() => { void this.poll(controller.signal) }, RELAY_POLL_MS)
      void this.poll(controller.signal)
      return () => { clearInterval(timer); controller.abort(new Error('Browser setup relay polling disposed')) }
    }, 'browser-control.setup.relay-poll')
  }

  /** Latest relay observation without contacting the relay. */
  get relayStatus() { return this.relayState }

  /** Locate this bundle's editable profile entry.
   * @returns {{ options: { id: string, name: string, config?: Record<string, unknown> } }|undefined}
   */
  entry() {
    return this.ctx.get('configEditor')?.entries().find((/** @type {{ options: { id: string, name: string } }} */ entry) => entry.options.id === 'browser-use-browse'
      && entry.options.name === '@ocean/ocean-browser-control')
  }

  /** @param {AbortSignal} signal @returns {Promise<unknown>} */
  poll(signal) {
    const run = this.pollQueue.then(() => this.observe(signal))
    this.pollQueue = run.catch(() => undefined) // the queue tail must not reject; the caller receives the error from run
    return run
  }

  /** @param {AbortSignal} signal @returns {Promise<void>} */
  async observe(signal) {
    if (signal.aborted) return
    const raw = this.entry()?.options.config ?? {}
    const config = Config(raw)
    /** @type {RelayObservation} */
    let next
    if (!config.enabled) next = { state: 'disabled', paired: false, pairedOffline: false, observedAt: Date.now() }
    else {
      try {
        const probed = await probeBrowse(resolveConnection(config), signal)
        const paired = probed.browsers.some(browser => browser.id === config.browser && browser.connected)
        const pairedOffline = !paired && probed.pairingState === 'paired-offline'
        next = { state: 'connected', paired, pairedOffline, observedAt: Date.now(), instanceId: probed.instanceId, browsers: probed.browsers }
      } catch (error) {
        if (signal.aborted) return
        // Classification reads stable machine-routable codes, never message text (phase-0 A2):
        // a wrong generation, an unusable private token and locally rejected fields are three
        // different truths; everything else an observation cannot distinguish is offline.
        const code = error instanceof BrowseError ? error.code : undefined
        const state = code === 'BROWSE_RELAY_VERSION_MISMATCH' ? 'version-mismatch'
          : code === 'BROWSE_TOKEN_INVALID' ? 'token-invalid'
            : code === 'BROWSE_CONFIG_INVALID' || code === 'BROWSE_ORIGIN_REJECTED' ? 'config-invalid'
              : 'offline'
        next = { state, paired: false, pairedOffline: false, observedAt: Date.now() }
      }
    }
    this.relayState = next
  }

  /** Read configuration and the last relay observation. Does not read the token file or contact the relay. */
  status() {
    const entry = this.entry()
    const raw = entry?.options.config ?? {}
    const config = Config(raw)
    const { dataRoot } = defaultRoots(process.env, homedir())
    return {
      revision: revisionOf(raw), enabled: config.enabled, writable: entry !== undefined,
      blocked: this.lifecycle.blocked,
      // The relay's own state directory already holds the private token: the panel shows the
      // connection, never the path, so an unset profile value resolves to that standard file.
      configuration: {
        endpoint: config.endpoint, tokenFile: config.tokenFile || join(dataRoot, 'relay-token'),
        browser: config.browser, allowedOrigins: [...config.allowedOrigins],
      },
      connection: 'not-tested',
      relay: this.relayState,
    }
  }

  /** Force one relay observation now and return it. Creates no session, pairs nothing. */
  async testConnection() {
    await this.poll(this.observing?.signal ?? new AbortController().signal)
    return this.relayState
  }

  /** Validate, stop old sessions, and persist through the profile editor. Never pairs or connects.
   * Cleanup/write failure requires a restart, not an automatic authority retry.
   * @param input - complete visible form plus revision read by the user.
   * @returns saved configuration, not a connectivity test.
   */
  /** @param {unknown} input @returns {Promise<unknown>} */
  async save(input) {
    const parsed = requestSchema.parse(input)
    const editor = this.ctx.get('configEditor')
    const entry = this.entry()
    if (editor === undefined || entry === undefined) throw new BrowseError('BROWSE_SETUP_NO_ENTRY', 'Browser setup has no editable profile entry')
    await this.lifecycle.reconfigure(() => {
      const raw = entry.options.config ?? {}
      if (parsed.revision !== revisionOf(raw)) throw new BrowseError('BROWSE_SETUP_REVISION_STALE', 'Browser configuration changed; refresh before saving')
      const { revision: _revision, ...fields } = parsed
      const next = { ...raw, ...fields }
      const config = Config(next)
      // Configuration validation is local only; token contents and relay are never read here.
      if (config.enabled) resolveConnection(config)
      return next
    }, async (/** @type {unknown} */ next) => {
      await editor.edit(entry, (/** @type {Record<string, unknown>} */ current) => {
        if (parsed.revision !== revisionOf(current)) throw new BrowseError('BROWSE_SETUP_REVISION_STALE', 'Browser configuration changed; refresh before saving')
        return next
      })
    })
    return this.status()
  }

  /** Observe locally published relays and prove token ownership of the single or selected one.
   * Creates no session, writes nothing and grants no authority; selection is accepted only among
   * the candidates this same attempt discovered.
   * @param payload - optional `{ port }` human selection.
   * @param signal - caller cancellation.
   * @returns tagged observation: `not-found`, `ambiguous`, `selection-unknown` or `single`
   *   with a `proof` outcome (`proven`, `token-invalid`, `unreachable`, `token-file-unset`).
   */
  /** @param {unknown} payload @param {AbortSignal} signal @returns {Promise<import('./discovery.js').DiscoveryOutcome>} */
  async discover(payload, signal) {
    const parsed = z.strictObject({ port: z.number().int().min(1).max(65535).optional() }).safeParse(payload ?? {})
    if (!parsed.success) throw new BrowseError('BROWSE_DISCOVERY_PAYLOAD_INVALID', 'Browser discovery request payload was rejected')
    const raw = this.entry()?.options.config ?? {}
    const config = Config(raw)
    const { dataRoot, stateRoot } = defaultRoots(process.env, homedir())
    return discoverRelays({
      dataRoot, stateRoot, tokenFile: config.tokenFile || join(dataRoot, 'relay-token'), timeoutMs: config.timeoutMs,
      maxBytes: config.maxResponseBytes, port: parsed.data.port, signal,
    })
  }

  /** Wake a paired-but-asleep browser before a session is opened. The shared attempt runs on the
   * setup lifetime, not on a caller signal: one session's teardown must not poison another's open.
   * Caller cancellation detaches only that caller's wait. Never installs or pairs anything.
   * @param {AbortSignal} signal - caller cancellation.
   * @returns {Promise<void>} resolves when the browser is connected or no wake is needed.
   */
  ensureAwake(signal) {
    signal.throwIfAborted()
    const shared = this.waking ??= this.wake(this.wakeLifetime.signal).finally(() => { this.waking = undefined })
    return awaitOperation(shared, signal)
  }

  /** @param {AbortSignal} signal @returns {Promise<void>} */
  async wake(signal) {
    const raw = this.entry()?.options.config ?? {}
    const config = Config(raw)
    if (!config.enabled) return
    const input = resolveConnection(config)
    const first = await probeBrowse(input, signal)
    if (first.browsers.some(browser => browser.id === config.browser && browser.connected)) return
    if (first.pairingState === 'unpaired') throw new BrowseError('BROWSE_BROWSER_UNPAIRED', 'The browser is not paired; press Connect in the browser setup panel')
    // Only a paired-but-offline relay can be woken; any other state is reported by the session call.
    if (first.pairingState !== 'paired-offline') return
    await openExtensionWake(signal, this.execOpener)
    const deadline = Date.now() + this.wakeTimeoutMs
    while (Date.now() < deadline) {
      signal.throwIfAborted()
      await /** @type {Promise<void>} */ (new Promise(resolve => { const timer = setTimeout(resolve, WAKE_POLL_MS); signal.addEventListener('abort', () => { clearTimeout(timer); resolve() }, { once: true }) }))
      const next = await probeBrowse(input, signal)
      if (next.browsers.some(browser => browser.id === config.browser && browser.connected)) return
    }
    throw new BrowseError('BROWSE_BROWSER_ASLEEP', 'The paired browser did not wake; open Chrome and try again')
  }

  /** The extension button: opens the published Ocean listing in the system browser.
   * Nothing is downloaded, written or installed by Ocean; the Add click inside Chrome
   * belongs to the person. An opener failure is a visible typed state, and caller
   * cancellation is rethrown.
   * @param signal - caller cancellation.
   * @returns `{ open: 'opened', url }` or `{ open: 'failed', code }`.
   */
  /** @param {AbortSignal} signal @returns {Promise<unknown>} */
  async install(signal) {
    signal.throwIfAborted()
    const url = storeListingUrl()
    if (url === undefined) throw new BrowseError('BROWSE_INSTALL_URL_INVALID', 'Browser extension listing is not configured')
    try {
      await openRoute(url, signal, this.execOpener)
      return { open: 'opened', url }
    } catch (error) {
      if (error instanceof BrowseError && (error.code === 'BROWSE_INSTALL_OPEN_FAILED' || error.code === 'BROWSE_INSTALL_URL_INVALID')) {
        return { open: 'failed', code: error.code }
      }
      throw error
    }
  }

  /** Dispatch one validated RPC endpoint; every other method name fails closed. */
  /** @param {string} endpoint @param {unknown} payload @param {AbortSignal} signal @returns {Promise<unknown>} */
  async dispatch(endpoint, payload, signal) {
    if (!ENDPOINTS.includes(endpoint)) throw new BrowseError('BROWSE_SETUP_ENDPOINT_UNKNOWN', 'Unknown browser setup endpoint')
    signal?.throwIfAborted()
    if (endpoint === 'status') return this.status()
    if (endpoint === 'testConnection') return this.testConnection()
    if (endpoint === 'discover') return this.discover(payload, signal)
    if (endpoint === 'install') return this.install(signal)
    if (endpoint === 'save') return this.save(payload)
    throw new BrowseError('BROWSE_SETUP_ENDPOINT_UNKNOWN', 'Unknown browser setup endpoint')
  }
}

/** @param {Parameters<typeof Config>[0]} raw @returns {string} */
function revisionOf(raw) {
  const config = Config(raw)
  return createHash('sha256').update(JSON.stringify(Object.keys(config).sort().map(key => [key, config[key]]))).digest('hex')
}

export default BrowserSetup
