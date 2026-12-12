/** Stable machine-routable browser control failures; no credential or upstream detail escapes. @module */
import { HarnessError } from '@ocean/ocean-error'
import { brandString } from '@ocean/ocean-brand'

/**
 * @typedef {'BROWSE_CONFIG_INVALID'
 *   | 'BROWSE_RELAY_UNREACHABLE'
 *   | 'BROWSE_RELAY_VERSION_MISMATCH'
 *   | 'BROWSE_RELAY_REJECTED'
 *   | 'BROWSE_TOKEN_INVALID'
 *   | 'BROWSE_SESSION_CONFIRMATION_FAILED'
 *   | 'BROWSE_SESSION_CHANGED'
 *   | 'BROWSE_SESSION_POISONED'
 *   | 'BROWSE_OPERATION_UNKNOWN'
 *   | 'BROWSE_ORIGIN_REJECTED'
 *   | 'BROWSE_ACTION_FAILED'
 *   | 'BROWSE_RESPONSE_TOO_LARGE'
 *   | 'BROWSE_REQUEST_TIMEOUT'
 *   | 'BROWSE_AUTHORITY_BLOCKED'
 *   | 'BROWSE_AUTHORITY_DISPOSED'
 *   | 'BROWSE_AUTHORITY_STALE'
 *   | 'BROWSE_AUTHORITY_OWNED'
 *   | 'BROWSE_CLEANUP_FAILED'
 *   | 'BROWSE_SETUP_NO_ENTRY'
 *   | 'BROWSE_SETUP_REVISION_STALE'
 *   | 'BROWSE_SETUP_ENDPOINT_UNKNOWN'
 *   | 'BROWSE_DISCOVERY_FAILED'
  | 'BROWSE_BROWSER_ASLEEP'
  | 'BROWSE_BROWSER_UNPAIRED'
  | 'BROWSE_BROWSER_WAKE_FAILED'
 *   | 'BROWSE_DISCOVERY_PAYLOAD_INVALID'
 *   | 'BROWSE_INSTALL_URL_INVALID'
 *   | 'BROWSE_INSTALL_OPEN_FAILED'
 *   | 'BROWSE_RPC_ENVELOPE_INVALID'
 *   | 'BROWSE_RPC_FAILED'} BrowseFailureCode
 */

/** Safe machine-routable error; token contents and upstream bodies never enter diagnostics. */
export class BrowseError extends HarnessError {
  /** @param {BrowseFailureCode} code - stable failure classification. @param {string} message - human-readable summary without secrets. @param {ErrorOptions} [options] - optional cause chain. */
  constructor(code, message, options) {
    super(message, code, options)
  }
}

/** @typedef {import('@ocean/ocean-brand').Branded<'browse-session'>} BrowseSessionId */
/** @typedef {import('@ocean/ocean-brand').Branded<'browse-instance'>} BrowseInstanceId */
/** @typedef {import('@ocean/ocean-brand').Branded<'browse-browser'>} BrowseBrowserId */

/**
 * Brand a validated browse session identifier.
 * @param {string|BrowseSessionId} value - session id owned by this adapter.
 * @returns {BrowseSessionId}
 */
export function brandSessionId(value) { return brandString(value) }

/**
 * Brand a relay instance identifier observed from the version endpoint.
 * @param {string|BrowseInstanceId} value - instance id from the relay.
 * @returns {BrowseInstanceId}
 */
export function brandInstanceId(value) { return brandString(value) }

/**
 * Brand a paired browser identifier reported by the relay.
 * @param {string|BrowseBrowserId} value - browser id from extension status.
 * @returns {BrowseBrowserId}
 */
export function brandBrowserId(value) { return brandString(value) }
