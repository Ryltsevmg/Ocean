/** Pure save-failure transitions for the setup controller. @module
 * Timing and RPC live in the controller; the snapshot consequences of an uncertain write
 * live here, so they are testable offline without the client snapshot store. */

/** After a save outcome is uncertain, no writable revision may be retained: the visible
 * configuration stays as the last known fact, but its revision is invalidated and the panel
 * must explicitly reload before another write can be reviewed.
 * @template {{ revision: string|null, writable: boolean, blocked: boolean }} S
 * @param {S|null} status - last loaded status, or null.
 * @returns {{ status: S|null, busy: boolean, confirming: boolean, error: string, saved: boolean }} patch for the snapshot.
 */
export function saveFailurePatch(status) {
  return {
    status: status === null ? null : { ...status, revision: null },
    busy: false, confirming: false, error: 'save', saved: false,
  }
}

/** Whether the Review action may be offered at all: a visible writable profile with a live
 * revision, no barrier block and no configuration operation running.
 * @param {{ status: { writable: boolean, blocked: boolean, revision: string|null }|null, busy: boolean }} view
 * @returns {boolean}
 */
export function canReview(view) {
  const status = view.status
  return !view.busy && status !== null && status.writable && !status.blocked && status.revision !== null
}

/** Save requires both the review gate and the explicit human confirmation in progress.
 * @param {{ confirming: boolean, status: { writable: boolean, blocked: boolean, revision: string|null }|null, busy: boolean }} view
 * @returns {boolean}
 */
export function canSave(view) { return canReview(view) && view.confirming === true }
