/**
 * Session-owned browser resource acquisition and serialized operations.
 * Inlined from the withdrawn `@ocean/ocean-experimental-browser-use-runtime` package
 * for Ocean 1.0.0, where that runtime no longer ships; behavior is unchanged.
 * @module
 */

/**
 * Stop a caller's wait while retaining handlers on the resource owner's work.
 * @template T
 * @param {Promise<T>} operation - owner-owned work that keeps running after this wait ends.
 * @param {AbortSignal} signal - cancellation of this caller's wait only.
 * @returns {Promise<T>} the operation result, or its cancellation/execution failure.
 */
export function awaitOperation(operation, signal) {
  return new Promise((resolve, reject) => {
    const aborted = () => {
      reject(signal.reason instanceof Error ? signal.reason : new Error('browser operation canceled', { cause: signal.reason }))
    }
    signal.addEventListener('abort', aborted, { once: true })
    operation.then((value) => {
      signal.removeEventListener('abort', aborted)
      resolve(value)
    }, (error) => {
      signal.removeEventListener('abort', aborted)
      reject(error instanceof Error ? error : new Error(String(error), { cause: error }))
    })
  })
}

/**
 * @typedef {import('@ocean/ocean-agent').Agent} Agent
 * @typedef {import('@deepseek-ai/cordis').Context} Context
 */
/**
 * One acquired browser resource. `value` is the relay-owned browse client; its type
 * stays `any` because the host closure consumes it through the relay contract only.
 * @typedef {{ value: any, close: () => Promise<void> | void }} Resource
 */
/**
 * @typedef {{
 *   label: string,
 *   exclusive: boolean,
 *   open: (agent: Agent, signal: AbortSignal) => Promise<Resource>,
 * }} Options
 */
/**
 * @typedef {{
 *   controller: AbortController,
 *   ready: Promise<Resource>,
 *   tail: Promise<void>,
 *   closing?: Promise<void>,
 * }} Entry
 */

/**
 * Lazily acquires one resource per live Session and serializes its operations.
 * Provider disposal closes connections before awaiting operations, allowing
 * transport closure to interrupt work whose upstream API has no abort support.
 */
export class SessionResources {
  /** @type {Map<Agent, Entry>} */
  entries = new Map()
  /** @type {Map<Agent, () => Promise<void>>} */
  ownerCleanups = new Map()
  /** @type {WeakSet<Agent>} */
  disposedOwners = new WeakSet()
  /** @type {Promise<void> | undefined} */
  disposing
  /** @type {Context} */
  ctx
  /** @type {Options} */
  options
  /**
   * @param {Context} ctx - provider context with the live Agent registry.
   * @param {Options} options - provider-owned acquisition and attachment policy.
   */
  constructor(ctx, options) {
    this.ctx = ctx
    this.options = options
  }
  /**
   * Check admission without reserving or acquiring a browser.
   * @param {Agent} agent - exact live Agent that would own the resource.
   * @returns {boolean} whether this owner can use or acquire the configured browser.
   */
  available(agent) {
    return this.disposing === undefined && !this.disposedOwners.has(agent)
      && this.ctx.get('agents')?.get(agent.id) === agent
      && (this.entries.has(agent) || !this.options.exclusive || this.entries.size === 0)
  }
  /**
   * Obtain the current activation's resource, acquiring it once when absent.
   * @param {Agent} agent - exact live owner, never merely a durable Session id.
   * @param {AbortSignal} [signal] - optional cancellation of this wait; acquisition remains Session-owned.
   * @returns {Promise<any>} the provider's resource after acquisition and ownership checks.
   */
  async get(agent, signal) {
    signal?.throwIfAborted()
    const entry = this.entry(agent)
    const resource = await (signal === undefined ? entry.ready : awaitOperation(entry.ready, signal))
    signal?.throwIfAborted()
    entry.controller.signal.throwIfAborted()
    return resource.value
  }
  /**
   * Run after earlier operations on this Session settle; other Sessions proceed independently.
   * Cancellation stops this caller's acquisition wait without canceling Session-owned initialization.
   * It reaches an active provider operation and prevents queued work from starting.
   * @param {Agent} agent - exact live resource owner.
   * @param {AbortSignal} signal - cancellation for this operation.
   * @param {(value: any, signal: AbortSignal) => Promise<unknown>} operation - provider call retaining ownership until settled.
   * @returns {Promise<unknown>} the operation result or its acquisition, cancellation, or execution failure.
   */
  run(agent, signal, operation) {
    signal.throwIfAborted()
    const entry = this.entry(agent)
    const combined = AbortSignal.any([signal, entry.controller.signal])
    const releaseDisposed = () => {
      const reason = signal.reason
      if (typeof reason !== 'object' || reason === null || !('kind' in reason) || reason.kind !== 'disposed') return
      this.disposedOwners.add(agent)
      this.closeEntry(agent, entry).catch((error) => {
        this.ctx.logger.warn(`${this.options.label}: browser cleanup during Session cancellation failed: ${String(error)}`)
      })
    }
    signal.addEventListener('abort', releaseDisposed, { once: true })
    const task = entry.tail.then(async () => {
      combined.throwIfAborted()
      const resource = await awaitOperation(entry.ready, combined)
      combined.throwIfAborted()
      const result = await operation(resource.value, combined)
      combined.throwIfAborted()
      return result
    }).finally(() => {
      signal.removeEventListener('abort', releaseDisposed)
    })
    entry.tail = task.then(() => {}, () => {})
    return task
  }
  /**
   * Stop new acquisitions and await every acquired resource and owned operation.
   * A failed close retains its entry and rejects disposal, preserving exclusive ownership.
   * @returns {Promise<void>} the shared quiescent disposal promise.
   */
  dispose() {
    return this.disposing ??= Promise.resolve().then(async () => {
      const errors = (await Promise.allSettled([...this.entries].map(([agent, entry]) => this.closeEntry(agent, entry))))
        .flatMap((result) => result.status === 'rejected' ? [result.reason] : [])
      if (errors.length > 0) throw new AggregateError(errors, `${this.options.label}: browser cleanup failed`)
      await Promise.all([...this.ownerCleanups.values()].map((close) => close()))
    })
  }
  /**
   * @param {Agent} agent - exact live owner.
   * @returns {Entry} the owner's entry, acquiring it once when absent.
   */
  entry(agent) {
    if (this.disposing !== undefined || this.disposedOwners.has(agent) || this.ctx.get('agents')?.get(agent.id) !== agent) {
      throw new Error(`${this.options.label}: Session is not a live browser owner`)
    }
    const current = this.entries.get(agent)
    if (current !== undefined) return current
    if (this.options.exclusive && this.entries.size > 0) {
      throw new Error(`${this.options.label}: attached browser is already reserved by another Session`)
    }
    if (!this.ownerCleanups.has(agent)) {
      const cleanup = agent.ctx.effect(() => async () => {
        this.disposedOwners.add(agent)
        const owned = this.entries.get(agent)
        if (owned !== undefined) await this.closeEntry(agent, owned)
        this.ownerCleanups.delete(agent)
      }, `${this.options.label}.session`)
      this.ownerCleanups.set(agent, cleanup)
    }
    const controller = new AbortController()
    /** @type {Entry} */
    const entry = {
      controller,
      ready: Promise.resolve().then(() => {
        controller.signal.throwIfAborted()
        return this.options.open(agent, controller.signal)
      }).catch((error) => {
        this.entries.delete(agent)
        throw error
      }),
      tail: Promise.resolve(),
    }
    entry.ready.catch(() => undefined) // the opener observes ready's rejection; this only prevents an unhandled rejection
    this.entries.set(agent, entry)
    return entry
  }
  /**
   * @param {Agent} agent - resource owner being closed.
   * @param {Entry} entry - the owner's entry.
   * @returns {Promise<void>} the shared close promise.
   */
  closeEntry(agent, entry) {
    return entry.closing ??= Promise.resolve().then(async () => {
      entry.controller.abort(new Error(`${this.options.label}: Session browser is closing`))
      const resource = await entry.ready.catch(() => undefined) // a failed acquisition leaves no resource to close
      try {
        await resource?.close()
      } finally {
        await entry.tail
      }
      this.entries.delete(agent)
    })
  }
}
