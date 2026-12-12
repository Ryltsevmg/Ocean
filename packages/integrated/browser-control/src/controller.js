/** Human-only browser setup drafts. No read or save contacts the relay. @module */
import { createSnapshotStore } from '@ocean/ocean-client-store'
import { connectStateOf, installStateOf, pairedBrowserId } from './connect-state.js'
import { canReview, canSave, saveFailurePatch } from './controller-state.js'

const emptyDraft = { endpoint: 'http://127.0.0.1:19988', tokenFile: '', browser: '', origins: '', enabled: false }
function draftOf(status) {
  return { ...status.configuration, origins: status.configuration.allowedOrigins.join('\n'), enabled: status.enabled }
}

/** Serialize writes and ignore stale/disposed reads; no automatic write or retry.
 * Config reads/writes share one generation; observation actions (test, connect, install)
 * have their own generation and always release their own flag, so a probe can never latch
 * the configuration busy state and a refresh can never latch the probe state (phase-0 A3).
 * @param rpc - `{ call(endpoint, payload, signal) }` face from rpc-contract: it resolves the
 *   endpoint-owned value and rejects failed or malformed envelopes with a typed `BrowseError`,
 *   which the handlers below turn into the panel's visible read/save states.
 * @returns controller with snapshot store and user-bound actions.
 */
export function createSetupController(rpc) {
  const state = createSnapshotStore({ status: null, draft: emptyDraft, busy: false, confirming: false, error: null, saved: false, testing: false, connecting: false, connectState: null, installState: null })
  let closed = false
  let configEpoch = 0
  let probeEpoch = 0
  const configCurrent = generation => !closed && generation === configEpoch
  const probeCurrent = generation => !closed && generation === probeEpoch
  async function refresh() {
    if (closed || state.getSnapshot().busy || state.getSnapshot().confirming) return
    const generation = ++configEpoch
    state.update(value => { value.busy = true; value.confirming = false; value.error = null; value.saved = false })
    try {
      const result = await rpc.call('status')
      if (!configCurrent(generation)) return
      state.update(value => { value.status = result; value.draft = draftOf(result); value.busy = false })
    } catch (error) {
      // Read failure keeps the panel in an error state without leaking transport detail. The user
      // must explicitly refresh; no automatic retry masks a persistent failure.
      void error
      if (configCurrent(generation)) state.update(value => { value.busy = false; value.status = null; value.error = 'read' })
    }
  }
  /** Replace the last relay observation after one Host-side probe; never creates a session. */
  function applyRelay(relay) {
    if (closed) return
    state.update(value => { if (value.status !== null) value.status = { ...value.status, relay } })
  }
  async function test() {
    if (closed || state.getSnapshot().testing) return
    const generation = ++probeEpoch
    state.update(value => { value.testing = true })
    try {
      const relay = await rpc.call('testConnection')
      // A failed probe keeps the last observation; only a fresh one replaces it.
      if (probeCurrent(generation)) applyRelay(relay)
    } catch (probeError) {
      // A failed probe keeps the last observation; the panel never claims an unverified success.
      // The error is local to the client and never reaches the model or logs.
      void probeError
    } finally {
      if (!closed) state.update(value => { if (probeCurrent(generation)) value.testing = false })
    }
  }
  /** Run one discovery attempt on the Host; results are observations and never write anything.
   * @param port - optional human selection among the ambiguous candidates of the previous attempt.
   */
  async function connect(port) {
    if (closed || state.getSnapshot().connecting) return
    const generation = ++probeEpoch
    state.update(value => { value.connecting = true; value.connectState = null })
    try {
      const outcome = await rpc.call('discover', port === undefined ? undefined : { port })
      if (probeCurrent(generation)) {
        // A newly paired extension reports a new browser id: adopt it instead of judging the stale
        // profile value. Only a relay that reports the browser connected is a connection.
        const browser = pairedBrowserId(outcome, state.getSnapshot().draft.browser)
        const view = connectStateOf(outcome, browser)
        state.update(value => { value.connectState = view })
        // A paired-but-asleep browser is still a connection: save the profile; the host wakes it
        // on the first tool call.
        if ((view.key === 'connectPaired' || view.key === 'connectPairedOffline') && typeof view.endpoint === 'string') {
          state.update(value => {
            value.draft = { ...value.draft, endpoint: view.endpoint, browser, enabled: true }
            value.confirming = true
          })
          await save()
        }
      }
    } catch (error) {
      void error
      if (probeCurrent(generation)) state.update(value => { value.connectState = connectStateOf('rpc-failed', '') })
    } finally {
      if (!closed) state.update(value => { if (probeCurrent(generation)) value.connecting = false })
    }
  }
  /** Ask the Host to open the Ocean extension listing in the system browser. */
  async function install() {
    if (closed || state.getSnapshot().installState?.pending) return
    const generation = ++probeEpoch
    state.update(value => { value.installState = { pending: true } })
    try {
      const outcome = await rpc.call('install')
      if (probeCurrent(generation)) state.update(value => { value.installState = installStateOf(outcome) })
    } catch (error) {
      void error
      if (probeCurrent(generation)) state.update(value => { value.installState = installStateOf('rpc-failed') })
    } finally {
      if (!closed) state.update(value => { if (probeCurrent(generation) && value.installState?.pending) value.installState = installStateOf('rpc-failed') })
    }
  }
  async function save() {
    const snapshot = state.getSnapshot()
    if (closed || !canSave(snapshot)) return
    const input = { revision: snapshot.status.revision, endpoint: snapshot.draft.endpoint.trim(),
      tokenFile: snapshot.draft.tokenFile.trim(), browser: snapshot.draft.browser.trim(), enabled: snapshot.draft.enabled,
      allowedOrigins: snapshot.draft.origins.split('\n').map(origin => origin.trim()).filter(Boolean) }
    const generation = ++configEpoch
    state.update(value => { value.busy = true; value.confirming = false; value.error = null; value.saved = false })
    try {
      const result = await rpc.call('save', input)
      if (!configCurrent(generation)) return
      state.update(value => { value.status = result; value.draft = draftOf(result); value.busy = false; value.saved = true })
    } catch (saveError) {
      // Do not retain a writable stale revision after an uncertain write. Refresh is explicit.
      // The error detail is intentionally dropped: the user must reload to see current state.
      void saveError
      if (configCurrent(generation)) state.update(value => Object.assign(value, saveFailurePatch(value.status)))
    }
  }
  return Object.freeze({
    state,
    refresh: () => { void refresh() },
    edit(field, value) {
      const view = state.getSnapshot()
      if (closed || view.busy || !view.status?.writable || view.status.blocked) return
      if ((field === 'enabled') !== (typeof value === 'boolean')) return
      state.update(next => {
        if (field === 'enabled') next.draft.enabled = value
        else next.draft[field] = value
        next.confirming = false; next.saved = false
      })
    },
    requestSave() {
      const view = state.getSnapshot()
      if (!closed && canReview(view)) {
        state.update(next => { next.confirming = true })
      }
    },
    cancelSave: () => { if (!closed) state.update(view => { view.confirming = false }) },
    confirmSave: () => { void save() },
    testConnection: () => { void test() },
    connect: port => { void connect(port) },
    install: () => { void install() },
    dispose: () => { closed = true; configEpoch++; probeEpoch++ },
  })
}
