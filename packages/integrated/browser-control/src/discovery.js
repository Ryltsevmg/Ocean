/** Read-only discovery of locally published browse relays and token-ownership proof. @module
 * Candidates come only from upstream registry directories (`<root>/relays/<port>/`); no port range
 * is ever probed, and each discovered candidate is contacted at most once per attempt. The relay's
 * own open `GET /version` is the published identity manifest (version, instanceId, pid); the Bearer
 * `GET /extension/status` is the proof of possession for the configured private token file.
 * Everything read here is untrusted external data and is validated at this boundary; nothing here
 * creates a session, writes configuration or grants authority. */
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { BrowseError, brandInstanceId, brandBrowserId } from './errors.js'
import { token, boundedJson } from './relay.js'

/**
 * @typedef {object} RelayCandidate
 * @property {'relay'} kind
 * @property {number} port
 * @property {import('./errors.js').BrowseInstanceId} instanceId
 */
/**
 * @typedef {object} DiscoveryOutcome
 * @property {'not-found'|'ambiguous'|'selection-unknown'|'single'} state
 * @property {RelayCandidate[]} candidates
 * @property {RelayCandidate} [selected]
 * @property {'proven'|'token-invalid'|'unreachable'|'token-file-unset'} [proof]
 * @property {(string|undefined)} [pairingState]
 * @property {{ id: string, connected: boolean }[]} [browsers]
 */

const manifestSchema = z.object({
  version: z.literal('0.0.16'),
  instanceId: z.string().min(1),
  pid: z.number().int().positive().optional(),
})
const statusSchema = z.object({
  pairingState: z.string().optional(),
  browsers: z.array(z.object({ id: z.string(), connected: z.boolean() })).optional(),
})

/** Extract a Node error code without assertions. @param {unknown} error @returns {string|undefined} */
function codeOf(error) {
  if (typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string') return error.code
  return undefined
}

/** True when the pid exists; EPERM means it exists under another uid and ownership is decided
 * later by the token proof, which that process cannot pass without our private token.
 * @param {number} pid - process id from the published manifest.
 * @returns {boolean}
 */
function processAlive(pid) {
  try { process.kill(pid, 0); return true } catch (error) {
    const code = codeOf(error)
    if (code === 'ESRCH') return false
    if (code === 'EPERM') return true
    throw new BrowseError('BROWSE_DISCOVERY_FAILED', 'Browser control relay process state could not be read', { cause: error })
  }
}

/**
 * @param {AbortSignal} signal - caller cancellation.
 * @param {number} timeoutMs - local bound for one probe.
 * @param {(combined: AbortSignal) => Promise<Response>} run - the fetch body.
 * @returns {Promise<Response>}
 */
async function bounded(signal, timeoutMs, run) {
  const controller = new AbortController()
  const timer = setTimeout(() => { controller.abort(new Error('browser control discovery probe timed out')) }, timeoutMs)
  try { return await run(AbortSignal.any([signal, controller.signal])) } finally { clearTimeout(timer) }
}

/** List distinct registry ports from both upstream state roots. Missing roots are empty; an
 * existing-but-unreadable root is a typed failure, never a silent skip.
 * @param {string} dataRoot - upstream data root. @param {string} stateRoot - upstream state root.
 * @returns {Promise<number[]>} ascending candidate ports.
 */
export async function listCandidatePorts(dataRoot, stateRoot) {
  const ports = new Set()
  for (const root of [join(dataRoot, 'relays'), join(stateRoot, 'relays')]) {
    let dirents
    try { dirents = await readdir(root, { withFileTypes: true }) } catch (error) {
      const code = codeOf(error)
      if (code === 'ENOENT' || code === 'ENOTDIR') continue
      throw new BrowseError('BROWSE_DISCOVERY_FAILED', 'Browser control relay registry could not be read', { cause: error })
    }
    for (const entry of dirents) {
      if (!entry.isDirectory() || !/^[0-9]+$/.test(entry.name)) continue
      const port = Number(entry.name)
      if (port >= 1 && port <= 65535) ports.add(port)
    }
  }
  return [...ports].sort((a, b) => a - b)
}

/** Ask one candidate's published manifest for its pinned identity. Absence, a foreign answer,
 * a wrong generation, an oversize body or a dead pid all collapse to `unreachable`.
 * @param {number} port - candidate loopback port. @param {number} timeoutMs - probe bound.
 * @param {number} maxBytes - response bound inherited from the profile limits.
 * @param {AbortSignal} signal - caller cancellation.
 * @returns {Promise<RelayCandidate|{kind:'unreachable'}>}
 */
export async function probeVersion(port, timeoutMs, maxBytes, signal) {
  try {
    const response = await bounded(signal, timeoutMs, combined =>
      fetch(`http://127.0.0.1:${port}/version`, { signal: combined, redirect: 'error' }))
    if (!response.ok) { await response.body?.cancel().catch(() => undefined); return { kind: 'unreachable' } } // discarding an error body has nothing to report
    const raw = await boundedJson(response, maxBytes)
    const manifest = manifestSchema.safeParse(raw)
    if (!manifest.success) return { kind: 'unreachable' }
    if (manifest.data.pid !== undefined && !processAlive(manifest.data.pid)) return { kind: 'unreachable' }
    return { kind: 'relay', port, instanceId: brandInstanceId(manifest.data.instanceId) }
  } catch (error) {
    if (signal.aborted) throw signal.reason
    if (error instanceof BrowseError) throw error
    return { kind: 'unreachable' }
  }
}

/** Prove the configured private token is held by the caller: the relay compares the Bearer value
 * in constant time. The token value never leaves this function except as that header.
 * @param {number} port @param {string} tokenFile @param {number} timeoutMs @param {number} maxBytes @param {AbortSignal} signal
 * @returns {Promise<{kind:'proven', pairingState: string|undefined, browsers: { id: import('./errors.js').BrowseBrowserId, connected: boolean }[]}|{kind:'token-invalid'}|{kind:'unreachable'}>}
 */
export async function proveOwnership(port, tokenFile, timeoutMs, maxBytes, signal) {
  let secret
  try { secret = await token(tokenFile) } catch (error) {
    if (error instanceof BrowseError && error.code === 'BROWSE_TOKEN_INVALID') return { kind: 'token-invalid' }
    throw error
  }
  try {
    const response = await bounded(signal, timeoutMs, combined =>
      fetch(`http://127.0.0.1:${port}/extension/status`, {
        headers: { authorization: `Bearer ${secret}` }, signal: combined, redirect: 'error',
      }))
    if (!response.ok) { await response.body?.cancel().catch(() => undefined); return { kind: 'unreachable' } } // discarding an error body has nothing to report
    const parsed = await boundedJson(response, maxBytes)
    const status = statusSchema.safeParse(parsed)
    if (!status.success) return { kind: 'unreachable' }
    return { kind: 'proven', pairingState: status.data.pairingState, browsers: (status.data.browsers ?? []).map(browser => ({ id: brandBrowserId(browser.id), connected: browser.connected })) }
  } catch (error) {
    if (signal.aborted) throw signal.reason
    if (error instanceof BrowseError) throw error
    return { kind: 'unreachable' }
  }
}

/** One discovery attempt: enumerate, probe at most once per candidate, then prove ownership of
 * the single (or explicitly selected) relay. Returns a tagged observation; it never writes.
 * @param {object} options
 * @param {string} options.dataRoot @param {string} options.stateRoot
 * @param {string} options.tokenFile - absolute token path from the profile config (may be empty)
 * @param {number} options.timeoutMs @param {number} options.maxBytes - response bound for probes
 * @param {number} [options.port] - human selection
 * @param {AbortSignal} options.signal
 * @returns {Promise<DiscoveryOutcome>}
 */
export async function discoverRelays({ dataRoot, stateRoot, tokenFile, timeoutMs, maxBytes, port, signal }) {
  const candidates = []
  for (const candidatePort of await listCandidatePorts(dataRoot, stateRoot)) {
    const probe = await probeVersion(candidatePort, timeoutMs, maxBytes, signal)
    if (probe.kind === 'relay') candidates.push(probe)
  }
  if (candidates.length === 0) return { state: 'not-found', candidates: [] }
  if (port !== undefined) {
    const selected = candidates.find(candidate => candidate.port === port)
    if (selected === undefined) return { state: 'selection-unknown', candidates }
    return await attachProof(selected, tokenFile, timeoutMs, maxBytes, signal)
  }
  if (candidates.length > 1) return { state: 'ambiguous', candidates }
  const only = candidates[0]
  if (only === undefined) return { state: 'not-found', candidates: [] }
  return await attachProof(only, tokenFile, timeoutMs, maxBytes, signal)
}

/**
 * @param {RelayCandidate} selected @param {string} tokenFile @param {number} timeoutMs @param {number} maxBytes @param {AbortSignal} signal
 * @returns {Promise<DiscoveryOutcome>}
 */
async function attachProof(selected, tokenFile, timeoutMs, maxBytes, signal) {
  if (!tokenFile) return { state: 'single', selected, proof: 'token-file-unset', candidates: [selected] }
  const outcome = await proveOwnership(selected.port, tokenFile, timeoutMs, maxBytes, signal)
  if (outcome.kind === 'proven') return { state: 'single', selected, proof: 'proven', pairingState: outcome.pairingState, browsers: outcome.browsers, candidates: [selected] }
  if (outcome.kind === 'token-invalid') return { state: 'single', selected, proof: 'token-invalid', candidates: [selected] }
  return { state: 'single', selected, proof: 'unreachable', candidates: [selected] }
}
