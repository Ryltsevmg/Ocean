/** Host-side RPC bridge for the setup panel: DSH-authenticated /api route, exact endpoints. @module */
import { ENDPOINTS } from './rpc-contract.js'

/** Connection's client-request envelope fields: validated locally as a wire boundary, mirroring
 * the Codex host route precedent (`rpcId` is declared a plain string by the Connection schema).
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * @typedef {object} RouteSpec
 * @property {string} path
 * @property {string[]} methods
 * @property {string} requestBody
 * @property {(request: Request) => Promise<Response>} fetch
 */
/**
 * @typedef {object} SetupConnection
 * @property {{ register(spec: RouteSpec): () => void }} fetch
 */
/**
 * @typedef {object} SetupDispatcher
 * @property {(endpoint: string, payload: unknown, signal: AbortSignal) => Promise<unknown>} dispatch
 */

/** Register one POST route per setup endpoint under `browser-control/<endpoint>`.
 * Routes answer the Connection RPC envelope; a thrown dispatch becomes a structured failure,
 * never an unhandled rejection reaching the browser caller.
 * @param {SetupConnection} connection - Host connection service supplying `fetch.register`.
 * @param {SetupDispatcher} setup - BrowserSetup instance whose dispatch validates every call.
 * @returns {() => Promise<void>} disposer removing all routes.
 */
export function registerSetupTransport(connection, setup) {
  /** @type {Array<() => void>} */
  const disposers = []
  try {
    for (const endpoint of ENDPOINTS) {
      const method = `browser-control/${endpoint}`
      // The route is owned by this effect: fetch.register returns its own disposer, and an
      // outer throw must not leave a half-registered surface behind.
      const dispose = connection.fetch.register({
        path: `/api/${method}`, methods: ['POST'], requestBody: 'buffered',
        async fetch(request) {
          if (request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase() !== 'application/json') {
            return new Response('content type must be application/json', { status: 415 })
          }
          let body
          try { body = await request.json() } catch (parseError) {
            // Malformed JSON from the client; no server state is affected. The parse error is
            // local and never reaches the model or logs.
            void parseError
            return new Response('invalid JSON', { status: 400 })
          }
          if (!isRecord(body) || body['type'] !== 'client-request' || typeof body['rpcId'] !== 'string' || body['method'] !== method) {
            return new Response('invalid RPC envelope', { status: 400 })
          }
          let result
          try {
            request.signal.throwIfAborted()
            // status and testConnection take no payload; save validates its own strict schema.
            result = { ok: true, value: await setup.dispatch(endpoint, body['payload'], request.signal) }
          } catch (error) {
            result = { ok: false, error: { code: 'internal', message: 'Browser setup request failed', details: { issues: [error instanceof Error ? error.message : String(error)] } } }
          }
          return Response.json({ type: 'server-response', rpcId: body['rpcId'], result })
        },
      })
      disposers.push(dispose)
    }
  } catch (error) {
    for (const dispose of disposers.reverse()) void dispose()
    throw error
  }
  return async () => { for (const dispose of [...disposers].reverse()) await dispose() }
}
