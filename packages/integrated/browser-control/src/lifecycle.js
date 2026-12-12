/** Stable authority barrier retained outside provider reloads. @module */
import { BrowseError } from './errors.js'

/**
 * @typedef {object} Lease
 * @property {number} generation
 * @property {AbortSignal} signal
 */
/**
 * @typedef {object} Owner
 * @property {Lease} lease
 * @property {AbortController} controller
 * @property {() => void | Promise<void>} close
 * @property {Set<Promise<unknown>>} operations
 * @property {Promise<void>|undefined} [closing]
 */

/** A cleanup failure requires explicit external recovery, never another activation.
 * Serializes authority changes and retains cleanup failures across reloads.
 */
export class BrowserLifecycle {
  /** @param {boolean} [blocked] - start blocked after an unconfirmed cleanup in this Host root. */
  constructor(blocked = false) {
    /** @type {BrowseError|undefined} */
    this.failure = blocked ? new BrowseError('BROWSE_CLEANUP_FAILED', 'Earlier browser cleanup was not confirmed') : undefined
    /** @type {Owner|undefined} */
    this.owner = undefined
    /** @type {number} */
    this.generation = 0
    /** @type {Promise<void>} */
    this.tail = Promise.resolve()
    /** @type {boolean} */
    this.draining = false
    /** @type {boolean} */
    this.applying = false
    /** @type {boolean} */
    this.closed = false
    /** @type {Promise<void>|undefined} */
    this.disposal = undefined
  }

  get blocked() { return this.failure !== undefined }

  /** Release the exact provider generation; an old disposer cannot close a successor.
   * @param {Lease} lease @returns {Promise<void>}
   */
  release(lease) {
    return this.owner?.lease === lease ? this.drain() : Promise.resolve()
  }

  /** Attach only after the previous owner has quiesced; this does not open a browser.
   * @param {() => void | Promise<void>} close @returns {Lease}
   */
  attach(close) {
    this.assertOpen()
    if (this.draining || this.owner !== undefined) throw new BrowseError('BROWSE_AUTHORITY_OWNED', 'Browser authority already owned or draining')
    const controller = new AbortController()
    const lease = Object.freeze({ generation: ++this.generation, signal: controller.signal })
    this.owner = { lease, controller, close, operations: new Set() }
    return lease
  }

  /** Admit and retain an operation under an exact current generation.
   * @param {Lease} lease
   * @param {(signal: AbortSignal) => unknown} operation
   * @returns {Promise<unknown>}
   */
  run(lease, operation) {
    this.assertOpen()
    const owner = this.owner
    if (this.draining || this.applying || owner === undefined || owner.lease !== lease || lease.signal.aborted) throw new BrowseError('BROWSE_AUTHORITY_STALE', 'Stale browser authority')
    // Register before calling user code, including code that re-enters disposal.
    const task = Promise.resolve().then(() => {
      lease.signal.throwIfAborted()
      return operation(lease.signal)
    })
    owner.operations.add(task)
    void task.then(() => owner.operations.delete(task), () => owner.operations.delete(task))
    return task
  }

  /** Validate before revoking authority; apply only after cleanup and operations settle.
   * @param {() => unknown} validate
   * @param {(validated: unknown) => Promise<void>} apply
   * @returns {Promise<void>}
   */
  reconfigure(validate, apply) {
    return this.enqueue(async () => {
      this.assertOpen()
      const validated = validate()
      await this.drain()
      this.assertOpen()
      this.applying = true
      try {
        await apply(validated)
        this.assertOpen()
      } catch (error) {
        await this.drain()
        this.failure = error instanceof BrowseError ? error : new BrowseError('BROWSE_CLEANUP_FAILED', 'Browser configuration write was not confirmed', { cause: error })
        throw error
      } finally {
        this.applying = false
      }
    })
  }

  /** Stop admission synchronously and wait for queued changes and current cleanup.
   * @returns {Promise<void>}
   */
  dispose() {
    this.closed = true
    this.owner?.controller.abort(new Error('Browser authority disposed'))
    return this.disposal ??= this.enqueue(() => this.drain())
  }

  assertOpen() {
    if (this.failure !== undefined) throw new BrowseError('BROWSE_AUTHORITY_BLOCKED', 'Browser cleanup failed; authority remains blocked', { cause: this.failure })
    if (this.closed) throw new BrowseError('BROWSE_AUTHORITY_DISPOSED', 'Browser authority disposed')
  }

  /** @param {() => Promise<void>} work @returns {Promise<void>} */
  enqueue(work) {
    const task = this.tail.then(work)
    this.tail = task.then(() => undefined, () => undefined)
    return task
  }

  /** @returns {Promise<void>} */
  drain() {
    if (this.failure !== undefined) throw new BrowseError('BROWSE_AUTHORITY_BLOCKED', 'Browser cleanup failed; authority remains blocked', { cause: this.failure })
    const owner = this.owner
    if (owner === undefined) return Promise.resolve()
    this.draining = true
    owner.controller.abort(new Error('Browser authority changing'))
    return owner.closing ??= this.closeOwner(owner)
  }

  /** @param {Owner} owner @returns {Promise<void>} */
  async closeOwner(owner) {
    // Closing interrupts pending transport calls; settle those calls even when close fails.
    const [closed] = await Promise.allSettled([
      Promise.resolve().then(owner.close),
      Promise.allSettled([...owner.operations]),
    ])
    if (closed.status === 'rejected') {
      this.failure = closed.reason instanceof BrowseError ? closed.reason : new BrowseError('BROWSE_CLEANUP_FAILED', 'Browser cleanup failed', { cause: closed.reason })
      throw new BrowseError('BROWSE_AUTHORITY_BLOCKED', 'Browser cleanup failed; authority remains blocked', { cause: this.failure })
    }
    this.owner = undefined
    this.draining = false
  }
}
