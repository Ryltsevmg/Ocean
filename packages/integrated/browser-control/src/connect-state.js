/** Pure connect/install presentation state for the setup panel. @module
 * The controller owns timing; this module maps observed outcomes to panel keys and merges
 * discovered candidates into the editable draft, so both are testable without a DOM. */

/**
 * @typedef {object} Draft
 * @property {string} endpoint
 * @property {string} tokenFile
 * @property {string} browser
 * @property {string} origins
 * @property {boolean} enabled
 */
/**
 * @typedef {object} Discovered
 * @property {(string|undefined)} [state]
 * @property {{ port: number, instanceId: string }[]|undefined} [candidates]
 * @property {{ port: (number|undefined), instanceId: (string|undefined) }|undefined} [selected]
 * @property {(string|undefined)} [proof]
 * @property {(string|undefined)} [pairingState]
 * @property {{ id: string, connected: boolean }[]|undefined} [browsers]
 */
/**
 * @typedef {object} ConnectView
 * @property {string} key
 * @property {(number|undefined)} [port]
 * @property {(string|undefined)} [instanceId]
 * @property {(string|undefined)} [endpoint]
 * @property {{ port: number, instanceId: string }[]|undefined} [candidates]
 */
/**
 * @typedef {object} InstallView
 * @property {string} key
 * @property {(string|undefined)} [code]
 */

/** @param {unknown} value @returns {value is Record<string, unknown>} */
function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Map one discovery outcome (or its transport failure) to the panel state key.
 * @param {unknown} outcome - resolved `discoverRelays` value, or the string `rpc-failed`.
 * @param {string} configuredBrowser - current draft browser id for the paired judgement.
 * @returns {ConnectView} locale key and the payload the panel renders.
 */
export function connectStateOf(outcome, configuredBrowser) {
  if (outcome === 'rpc-failed') return { key: 'connectFailed' }
  if (!isRecord(outcome)) return { key: 'connectUnknown' }
  /** @type {Discovered} */
  const observed = {
    state: typeof outcome.state === 'string' ? outcome.state : undefined,
    candidates: Array.isArray(outcome.candidates) ? outcome.candidates : undefined,
    selected: isRecord(outcome.selected) ? { port: typeof outcome.selected.port === 'number' ? outcome.selected.port : undefined, instanceId: typeof outcome.selected.instanceId === 'string' ? outcome.selected.instanceId : undefined } : undefined,
    proof: typeof outcome.proof === 'string' ? outcome.proof : undefined,
    pairingState: typeof outcome.pairingState === 'string' ? outcome.pairingState : undefined,
    browsers: Array.isArray(outcome.browsers) ? outcome.browsers : undefined,
  }
  switch (observed.state) {
    case 'not-found': return { key: 'connectNotFound' }
    case 'ambiguous': return { key: 'connectAmbiguous', candidates: observed.candidates }
    case 'selection-unknown': return { key: 'connectStale' }
    case 'single': {
      if (observed.proof === 'proven') {
        const browser = observed.browsers?.find?.(entry => entry.id === configuredBrowser && entry.connected)
        return {
          key: browser ? 'connectPaired' : observed.pairingState === 'paired-offline' ? 'connectPairedOffline' : 'connectFound',
          port: observed.selected?.port,
          instanceId: observed.selected?.instanceId,
          endpoint: observed.selected?.port === undefined ? undefined : `http://127.0.0.1:${observed.selected.port}`,
        }
      }
      if (observed.proof === 'token-invalid') return { key: 'connectTokenInvalid' }
      if (observed.proof === 'token-file-unset') return { key: 'connectTokenUnset' }
      return { key: 'connectUnreachable' }
    }
    default: return { key: 'connectUnknown' }
  }
}

/** Merge a proven discovered candidate into the draft the human reviews before saving.
 * Only endpoint is filled; browser, tokenFile and origins stay exactly as entered —
 * discovery never grants authority and never writes the profile by itself.
 * @param {Draft} draft - current editable draft. @param {ConnectView} state - output of `connectStateOf`.
 * @returns {Draft} a new draft object (the caller decides whether to show it).
 */
export function applyDiscoveredDraft(draft, state) {
  if (typeof state?.endpoint !== 'string') return draft
  return { ...draft, endpoint: state.endpoint }
}

/** Choose the browser id Connect should persist. The configured id wins only when the relay reports
 * it connected; otherwise the first connected browser is adopted, so a fresh pairing with a new id
 * is not masked by a stale profile value. With no connected browser the configured id is kept and
 * the outcome stays `connectFound` (not a connection).
 * @param {unknown} outcome - resolved `discoverRelays` value.
 * @param {string} configured - browser id currently stored in the profile.
 * @returns {string} browser id to judge and persist.
 */
export function pairedBrowserId(outcome, configured) {
  const browsers = isRecord(outcome) && Array.isArray(outcome.browsers) ? outcome.browsers : []
  const connected = browsers.filter(browser => isRecord(browser) && browser.connected === true)
  if (connected.some(browser => browser.id === configured)) return configured
  const first = connected.find(browser => typeof browser.id === 'string' && browser.id.length > 0)
  return typeof first?.id === 'string' ? first.id : configured
}

/** Map an install endpoint outcome to the panel state key.
 * @param {unknown} outcome @returns {InstallView}
 */
export function installStateOf(outcome) {
  if (outcome === 'rpc-failed') return { key: 'installFailed' }
  if (!isRecord(outcome)) return { key: 'installUnknown' }
  const open = typeof outcome.open === 'string' ? outcome.open : undefined
  if (open === 'opened') return { key: 'installOpened' }
  if (open === 'failed') return { key: 'installOpenFailed', code: typeof outcome.code === 'string' ? outcome.code : undefined }
  return { key: 'installUnknown' }
}
