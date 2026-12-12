/** Plugin-scoped RPC surface for the setup panel. DSH owns transport and authentication. @module */
import { BrowseError } from './errors.js'

export const CHANNEL = '/api'
export const ENDPOINTS = Object.freeze(['status', 'save', 'testConnection', 'discover', 'install'])

/**
 * @typedef {object} RpcTransport
 * @property {(channel: string, endpoint: string, payload: unknown, signal?: AbortSignal) => Promise<unknown>} call
 */

/** @param {unknown} value @returns {value is Record<string, unknown>} */
function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Create one caller bound to the Client connection's generic RPC carrier.
 * @param {RpcTransport} transport - `ctx.get('connection').rpc` on the Client side; its `call`
 *   resolves the endpoint-owned `{ ok, value | error }` envelope that the Connection contract promises.
 * @returns frozen face whose `call` resolves exactly the envelope's `value` and rejects every
 *   other outcome with a typed `BrowseError` (one unwrap seam for all five endpoints).
 */
export function createSetupRpcClient(transport) {
  return Object.freeze({
    async call(/** @type {string} */ endpoint, /** @type {unknown} */ payload, /** @type {AbortSignal|undefined} */ signal) {
      if (!ENDPOINTS.includes(endpoint)) throw new BrowseError('BROWSE_SETUP_ENDPOINT_UNKNOWN', 'Invalid browser setup RPC target')
      return unwrap(await transport.call(CHANNEL, `browser-control/${endpoint}`, payload, signal))
    },
  })
}

/** Unwrap one Connection RPC envelope to its value. The envelope shape is a wire boundary of
 * this plugin, so a malformed form is a typed failure, never a bare value in disguise:
 * `{ ok: false }` rejects with `BROWSE_RPC_FAILED` (server message verbatim when present),
 * anything that is not a `{ ok: boolean }` envelope or is `ok: true` without a defined
 * `value` rejects with `BROWSE_RPC_ENVELOPE_INVALID`.
 * @param {unknown} response - raw result resolved by the Client connection transport.
 * @returns {unknown} the endpoint-owned success value.
 */
export function unwrap(response) {
  if (!isRecord(response) || typeof response['ok'] !== 'boolean') {
    throw new BrowseError('BROWSE_RPC_ENVELOPE_INVALID', 'Browser setup RPC response envelope is malformed')
  }
  if (!response['ok']) {
    const message = typeof response['error'] === 'object' && response['error'] !== null && 'message' in response['error']
      && typeof response['error'].message === 'string' && response['error'].message.length > 0
      ? response['error'].message : 'Browser setup RPC failed'
    throw new BrowseError('BROWSE_RPC_FAILED', message)
  }
  if (!('value' in response) || response['value'] === undefined) {
    throw new BrowseError('BROWSE_RPC_ENVELOPE_INVALID', 'Browser setup RPC success response carries no value')
  }
  return response['value']
}
