/** Invocation-local tracking of marked effects and nested host delivery. */

/** Tracks one invocation and the immediate nested invocations it owns. */
export class EffectFrame {
  private readonly children = new Set<EffectFrame>()
  private phase: 'open' | 'closing' | 'closed' = 'open'
  private active = true
  private marked = false
  private everMarked = false
  private abnormal = false
  private uncertain = false
  private receipt: Error | undefined

  /** @param parent - enclosing invocation, or undefined for a root call.
   * @param signals - caller and owner cancellation signals for this invocation.
   */
  constructor(private readonly parent: EffectFrame | undefined, private readonly signals: readonly AbortSignal[]) {}

  /** Admit an immediate child before its scheduler begins work.
   * @param signals - child's caller and owner cancellation signals.
   * @returns the child frame.
   */
  child(signals: readonly AbortSignal[]): EffectFrame {
    this.assertOpen()
    const child = new EffectFrame(this, signals)
    this.children.add(child)
    return child
  }

  /** Mark an effect immediately before the operation that may mutate state. */
  begin(): void {
    if (!this.active || this.marked) throw new Error('effect marker is unavailable')
    this.assertOpen()
    this.marked = true
    this.everMarked = true
    for (let frame = this.parent; frame !== undefined; frame = frame.parent) frame.everMarked = true
  }

  /** Bind one exact failure produced after the marked operation.
   * @param error - original error to be thrown by the effect owner.
   * @returns whether the receipt was recorded.
   */
  recordUnconfirmed(error: Error): boolean {
    if (!this.active || !this.marked || this.receipt !== undefined) return false
    this.receipt = error
    return true
  }

  /** Compare the caught body error with the recorded exact instance.
   * @param error - value caught from the body.
   * @returns whether it is the recorded failure.
   */
  isUnconfirmed(error: unknown): boolean {
    if (this.receipt === undefined || error !== this.receipt) return false
    if (this.parent !== undefined) this.parent.uncertain = true
    return true
  }

  /** Prevent a body from marking or recording after it exits. */
  revoke(): void { this.active = false }

  /** Record cancellation or another abnormal termination synchronously. */
  abort(): void {
    this.abnormal = true
    if (this.everMarked) this.uncertain = true
  }

  /** Close descendant admission before cancelling and draining the runtime.
   * @param normal - whether the runtime returned normally.
   */
  closeRuntime(normal: boolean): void {
    if (this.phase !== 'open') return
    this.phase = 'closing'
    if ((!normal || this.abnormal) && this.everMarked) this.uncertain = true
    if ([...this.children].some(child => child.everMarked)) this.uncertain = true
  }

  /** Mark the invocation's result as hidden, replaced, or otherwise uncertain. */
  taint(): void { if (this.everMarked) this.uncertain = true }

  /** Release the immediate parent edge after this entire subtree and host delivery settle.
   * @param delivered - whether the host delivered this invocation's result.
   */
  settleToParent(delivered: boolean): void {
    if (this.phase === 'closed') return
    if (this.children.size !== 0) throw new Error('effect frame has unsettled children')
    this.phase = 'closed'
    this.active = false
    if (!delivered && this.everMarked) this.uncertain = true
    if (this.parent !== undefined) {
      if (this.everMarked && (!delivered || this.uncertain)) this.parent.uncertain = true
      this.parent.children.delete(this)
    }
  }

  /** Whether the caller cannot confirm an effect from this invocation's result.
   * @returns whether any marked effect in this subtree has an unknown outcome.
   */
  get outcomeUnknown(): boolean { return this.uncertain }

  /** Whether the fixed disclosure may apply to this invocation's result.
   * @returns whether this invocation or one of its descendants began an effect.
   */
  get hasMarkedEffect(): boolean { return this.everMarked }

  /** The exact persistence failure the effect owner recorded, if any.
   * @returns the recorded failure, or undefined when none was recorded.
   */
  get recordedFailure(): Error | undefined { return this.receipt }

  private assertOpen(): void {
    if (this.closed()) throw new Error('effect invocation is closed or cancelled')
    for (let frame = this.parent; frame !== undefined; frame = frame.parent) {
      if (frame.closed()) throw new Error('effect invocation is closed or cancelled')
    }
  }

  /** Whether this invocation stopped admitting nested effects or one of its cancellation signals fired. */
  private closed(): boolean {
    return this.phase !== 'open' || this.abnormal || this.signals.some(signal => signal.aborted)
  }
}
