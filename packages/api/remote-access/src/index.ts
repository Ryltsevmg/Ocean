/**
 * Host method-level access control. The Gateway asks `decide()` before it
 * dispatches a non-owner call or forwards an event to a non-owner Peer; list
 * methods filter items through `allows()`; every Peer reads its own access
 * snapshot, first from the index and then from `follow()`. Business packages
 * register one policy per non-owner principal kind.
 * @module @ocean/ocean-api-remote-access
 */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@ocean/ocean-host-webserver'
import {
  Remote,
  RemoteError,
  TypertRemoteService,
  principalOf,
  type Principal,
  type PrincipalMap,
  type PeerScope,
  type RemoteAccessResource,
} from '@ocean/ocean-typert-protocol'
import { REMOTE_ACCESS_SNAPSHOT_KEY } from './snapshot.ts'
import type {
  RemoteAccessAction,
  RemoteAccessDecision,
  RemoteAccessFrame,
  RemoteAccessGrant,
  RemoteAccessPolicy,
  RemoteAccessRequest,
} from './types.ts'

export type * from './types.ts'
export { REMOTE_ACCESS_SNAPSHOT_KEY } from './snapshot.ts'

/** The opening frame of a snapshot generation. */
export type RemoteAccessBaseline = Extract<RemoteAccessFrame, { type: 'baseline' }>

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Host method-level access control for non-owner Peers. */
    remoteAccess: RemoteAccessService
  }
}

/** The snapshot endpoint every Peer may read for itself. */
const FOLLOW_ACTION: RemoteAccessAction = 'remoteAccess/follow'
const ALLOW: RemoteAccessDecision = Object.freeze({ kind: 'allow' })
const NO_ALLOW: RemoteAccessDecision = Object.freeze({ kind: 'deny', reason: 'no-allow' })
const POLICY_FAILED: RemoteAccessDecision = Object.freeze({ kind: 'deny', reason: 'policy-failed' })
const OWNER: Principal = Object.freeze({ kind: 'owner' })
const OWNER_BASELINE: RemoteAccessBaseline = Object.freeze({ type: 'baseline', owner: true })

/**
 * A binding seen without its resource kind. Method syntax keeps the condition
 * of every kind assignable; each condition is called only with a resource
 * equal to its own binding's resource.
 */
interface ErasedBinding {
  readonly role: { readonly actions: readonly RemoteAccessAction[] }
  readonly resource: RemoteAccessResource
  condition?(request: {
    readonly action: RemoteAccessAction
    readonly resource: RemoteAccessResource
    readonly args?: Readonly<Record<string, unknown>>
  }, peer?: PeerScope): RemoteAccessDecision
}

/** One registered policy with the principal kind it serves. */
interface PolicyEntry {
  readonly kind: string
  readonly policy: RemoteAccessPolicy<Principal>
}

/** A condition's refusal. */
type Refusal = Extract<RemoteAccessDecision, { kind: 'deny' }>

/** The answer for one action on one resource, before any `explain()`. */
type Evaluation =
  | { readonly kind: 'allow' }
  /** No binding allows; `refusal` is the first refusing condition's decision, if any condition ran. */
  | { readonly kind: 'refuse'; readonly refusal: Refusal | undefined }
  | { readonly kind: 'failed' }

const ALLOWED: Evaluation = Object.freeze({ kind: 'allow' })
const FAILED: Evaluation = Object.freeze({ kind: 'failed' })

/** One open non-owner snapshot generation; changes coalesce until its reader wakes. */
class AccessFollower {
  private dirty = false
  revision: object = {}
  private wake: (() => void) | undefined

  /** @param principal - the generation's caller identity; never the owner. */
  constructor(readonly principal: Principal) {}

  /** Mark the generation stale and wake its reader. */
  touch(): void {
    this.revision = {}
    this.dirty = true
    this.wake?.()
  }

  /**
   * Wait until the generation is stale or cancelled.
   * @param signal - generation cancellation.
   * @returns true when stale; false once cancelled.
   */
  async changed(signal: AbortSignal): Promise<boolean> {
    const abort = (): void => { this.wake?.() }
    signal.addEventListener('abort', abort, { once: true })
    try {
      while (!this.dirty && !signal.aborted) {
        await new Promise<void>((resolve) => { this.wake = resolve })
        this.wake = undefined
      }
    } finally {
      signal.removeEventListener('abort', abort)
    }
    this.dirty = false
    return !signal.aborted
  }
}

const EMPTY_ACTIONS: ReadonlySet<RemoteAccessAction> = new Set()
// Fail closed when policy callbacks repeatedly invalidate the snapshot in one synchronous read.
const MAX_UNSTABLE_SNAPSHOT_READS = 16

/**
 * Registry of access policies, the Gateway's access decisions, list
 * filtering, and the per-Peer access snapshot. Every composition that mounts
 * the Gateway mounts this service too.
 */
export class RemoteAccessService extends TypertRemoteService {
  private readonly policies = new Map<string, PolicyEntry>()
  /** Policies whose failure was logged since the last `invalidate()`; their later failures stay silent. */
  private readonly reported = new Set<PolicyEntry>()
  private readonly followers = new Set<AccessFollower>()
  /** Aborted when this instance unloads; every open snapshot generation ends with it. */
  private readonly lifetime = new AbortController()

  /** @param ctx - owning Host plugin Context. */
  constructor(ctx: Context) {
    super(ctx, 'remoteAccess')
    ctx.effect(() => () => { this.lifetime.abort() }, 'remoteAccess: snapshot generations')
    // Every index opens with the access snapshot of the Peer it speaks for.
    ctx.inject(['webServer'], (webCtx) => {
      webCtx.on('webserver/index-inject', (table, peer) => {
        table.push({ kind: 'global', name: REMOTE_ACCESS_SNAPSHOT_KEY, value: this.snapshotForPeer(peer) })
      })
    })
  }

  /**
   * Register the policy of one non-owner principal kind in the caller's
   * fiber; open snapshots are recomputed on registration and removal.
   * @param kind - the principal kind the policy serves; never `owner`.
   * @param policy - business-owned bindings and refusal reasons for principals of `kind`.
   * @returns disposer removing this policy.
   * @throws Error when `kind` already has a policy.
   */
  registerPolicy<K extends Exclude<keyof PrincipalMap, 'owner'>>(kind: K, policy: RemoteAccessPolicy<PrincipalMap[K]>): () => void {
    const policies = this.policies
    if (policies.has(kind)) throw new Error(`remote access: principal kind ${JSON.stringify(kind)} already has a policy`)
    const entry: PolicyEntry = { kind, policy }
    const dispose = this.ctx.effect(() => {
      policies.set(kind, entry)
      this.invalidate()
      return () => {
        policies.delete(kind)
        this.invalidate()
      }
    }, `remoteAccess.registerPolicy(${JSON.stringify(kind)})`)
    return () => { void dispose() }
  }

  /**
   * Report that the bindings or condition answers for `principal` may have
   * changed. Business packages call this on every grant, revocation, mode
   * change, and expiry; open snapshots re-push, and the next failure of each
   * policy is logged again.
   * @param principal - affected principal; omitted for every principal.
   */
  invalidate(principal?: Principal): void {
    this.reported.clear()
    const key = principal === undefined ? undefined : canonicalJson(principal)
    for (const follower of this.followers) {
      if (key === undefined || canonicalJson(follower.principal) === key) follower.touch()
    }
  }

  /**
   * Gateway-only: decide one request whose resources the Gateway resolved.
   * The owner is allowed, and so is `remoteAccess/follow`: every Peer reads
   * its own snapshot. Otherwise the action is allowed only when, on every
   * listed resource, some binding of the principal's policy names that
   * resource, has a role listing the action, and has no condition or a
   * condition that allows. `bindings()` is called once per decision.
   * @param request - the caller or recipient, the action, the resources it
   *   touches, and a call's arguments.
   * @returns `allow`; or `deny` with `no-allow` when the principal kind has
   *   no policy, the first refusing condition's reason on the first resource
   *   no binding allows, else `explain()`'s reason, else `no-allow`;
   *   `policy-failed` when `bindings()`, a condition, or `explain()` throws,
   *   logged once per policy until the next `invalidate()`. The Gateway
   *   throws `remote-access/denied` for a denied call and drops a denied event.
   */
  decide(request: RemoteAccessRequest<Principal>): RemoteAccessDecision {
    return this.decideWithPeer(request)
  }

  /**
   * Decide access using the caller identity carried by a live Peer.
   * @param peer - The calling Peer.
   * @param request - Action, resources, and optional validated arguments.
   * @returns The decision, or a denial when the Peer is disposed.
   */
  decideForPeer(peer: PeerScope, request: Omit<RemoteAccessRequest<Principal>, 'principal'>): RemoteAccessDecision {
    if (peer.signal.aborted) return { kind: 'deny', reason: 'peer-disposed' }
    const decision = this.decideWithPeer({ ...request, principal: peer.principal }, peer)
    // oxlint-disable-next-line typescript/no-unnecessary-condition -- a policy callback can dispose the Peer during the decision.
    return peer.signal.aborted ? { kind: 'deny', reason: 'peer-disposed' } : decision
  }

  private decideWithPeer(request: RemoteAccessRequest<Principal>, peer?: PeerScope): RemoteAccessDecision {
    const { principal, action } = request
    // oxlint-disable-next-line typescript/no-unnecessary-condition -- other packages merge non-owner kinds into PrincipalMap.
    if (principal.kind === 'owner' || action === FOLLOW_ACTION) return ALLOW
    const entry = this.policies.get(principal.kind)
    if (entry === undefined) return NO_ALLOW
    const global = this.globalActionsOf(entry, principal, action, peer)
    if (global === undefined) return POLICY_FAILED
    if (global.has(action)) return ALLOW
    const bindings = this.bindingsOf(entry, principal, action, peer)
    if (bindings === undefined) return POLICY_FAILED
    for (const resource of request.resources) {
      const evaluation = this.evaluate(entry, bindings, action, resource, request.args, peer)
      switch (evaluation.kind) {
        case 'allow':
          continue
        case 'failed':
          return POLICY_FAILED
        case 'refuse':
          return evaluation.refusal ?? this.explain(entry, request, peer)
        /* v8 ignore next -- closed union. */
        default:
          return assertNever(evaluation)
      }
    }
    return ALLOW
  }

  /**
   * Filter items inside a Remote method. The invocation is read from the
   * Context that accessed this service, so call it as
   * `this.ctx.remoteAccess.allows(resource)` from the Remote method. Each
   * check reads the policy's bindings again, so a long-running stream sees
   * binding changes from the next check on.
   * @param resource - resource of one result item.
   * @returns true outside a Remote call or for a live owner Peer; otherwise whether
   *   the invocation's endpoint action is allowed on `resource` without call
   *   arguments, false when the Peer is disposed or the policy is absent or fails.
   */
  allows(resource: RemoteAccessResource): boolean {
    const invocation = this.ctx.invocation
    if (invocation === undefined) return true
    const peer = invocation.peer
    if (peer.signal.aborted) return false
    const principal = principalOf(invocation)
    if (principal === undefined) return true
    const action: RemoteAccessAction = `${invocation.request.namespace}/${invocation.request.method}`
    const entry = this.policies.get(principal.kind)
    if (entry === undefined) return false
    const global = this.globalActionsOf(entry, principal, action, peer)
    // oxlint-disable-next-line typescript/no-unnecessary-condition -- a policy callback can dispose the Peer during the check.
    if (global === undefined || peer.signal.aborted) return false
    if (global.has(action)) return true
    const bindings = this.bindingsOf(entry, principal, action, peer)
    // oxlint-disable-next-line typescript/no-unnecessary-condition -- a policy callback can dispose the Peer during the check.
    if (bindings === undefined || peer.signal.aborted) return false
    const allowed = this.evaluate(entry, bindings, action, resource, undefined, peer).kind === 'allow'
    // oxlint-disable-next-line typescript/no-unnecessary-condition -- a condition callback can dispose the Peer during evaluation.
    return !peer.signal.aborted && allowed
  }

  /**
   * The baseline a page opens with before its snapshot stream connects; every
   * index the webServer renders carries it under
   * {@link REMOTE_ACCESS_SNAPSHOT_KEY} for the Peer the page speaks for.
   * @param principal - the page's caller identity.
   * @returns the owner baseline for the owner; otherwise the principal's current grants.
   */
  snapshotFor(principal: Principal): RemoteAccessBaseline {
    // oxlint-disable-next-line typescript/no-unnecessary-condition -- other packages merge non-owner kinds into PrincipalMap.
    if (principal.kind === 'owner') return OWNER_BASELINE
    return { type: 'baseline', owner: false, grants: this.grantsFor(principal) }
  }

  /**
   * Read the calling Peer's access snapshot.
   * @param peer - The Peer whose identity and lifetime determine the snapshot.
   * @returns An empty non-owner baseline after Peer disposal.
   */
  snapshotForPeer(peer: PeerScope): RemoteAccessBaseline {
    if (peer.signal.aborted) return { type: 'baseline', owner: false, grants: [] }
    // oxlint-disable-next-line typescript/no-unnecessary-condition -- other packages merge non-owner kinds into PrincipalMap.
    const result: RemoteAccessBaseline = peer.principal.kind === 'owner'
      ? OWNER_BASELINE : { type: 'baseline', owner: false, grants: this.grantsFor(peer.principal, peer) }
    // oxlint-disable-next-line typescript/no-unnecessary-condition -- a policy callback can dispose the Peer during the baseline read.
    return peer.signal.aborted ? { type: 'baseline', owner: false, grants: [] } : result
  }

  /**
   * Stream the calling Peer's access snapshot: one baseline, then `upsert`
   * and `remove` frames after each `invalidate()` and each policy
   * registration or removal that changes a grant. The owner receives only
   * `{ owner: true }`. The generation ends when `signal` or the calling Peer's
   * signal aborts or this service unloads, so a reloaded service starts every reader from a fresh
   * baseline. Sixteen consecutive invalidated snapshot reads fail with
   * `remote-access/snapshot-unstable`; the Client must reload to retry.
   * @param signal - generation cancellation.
   * @returns the access frames of one generation.
   */
  @Remote({ mode: 'stream' })
  async *follow(signal: AbortSignal): AsyncIterable<RemoteAccessFrame> {
    signal.throwIfAborted()
    const peer = this.ctx.invocation?.peer
    const generation = AbortSignal.any([signal, this.lifetime.signal, ...peer === undefined ? [] : [peer.signal]])
    const principal = principalOf(this.ctx.invocation)
    if (principal === undefined) {
      if (!generation.aborted) yield peer === undefined ? this.snapshotFor(OWNER) : this.snapshotForPeer(peer)
      await abortion(generation)
      return
    }
    const follower = new AccessFollower(principal)
    this.followers.add(follower)
    try {
      const readStable = (): { revision: object; grants: readonly RemoteAccessGrant[] } | undefined => {
        for (let attempt = 0; attempt < MAX_UNSTABLE_SNAPSHOT_READS; attempt++) {
          if (generation.aborted) return undefined
          const revision = follower.revision
          const grants = this.grantsFor(principal, peer)
          // oxlint-disable-next-line typescript/no-unnecessary-condition -- a policy callback can abort the generation during the read.
          if (generation.aborted) return undefined
          if (revision === follower.revision) return { revision, grants }
        }
        throw new RemoteError('remote-access/snapshot-unstable', 'Remote access snapshot could not stabilize; reload to retry.', {})
      }
      const initial = readStable()
      if (initial === undefined) return
      let sent = [...initial.grants]
      yield { type: 'baseline', owner: false, grants: initial.grants }
      while (await follower.changed(generation)) {
        let target = readStable()
        if (target === undefined) return
        while (true) {
          if (generation.aborted) return
          if (target.revision !== follower.revision) {
            target = readStable()
            if (target === undefined) return
          }
          const targetGrants = target.grants
          const changes = targetGrants.filter((grant) => {
            const previous = sent.find(other => sameResource(other.resource, grant.resource))
            return previous === undefined || !sameActions(previous.actions, grant.actions)
              || !sameActions(previous.allResources ?? [], grant.allResources ?? [])
          })
          const removals = sent.filter(grant => !targetGrants.some(other => sameResource(other.resource, grant.resource)))
          let invalidated = false
          for (const changed of changes) {
            // oxlint-disable-next-line typescript/no-unnecessary-condition -- the generation can abort while a frame is in flight.
            if (generation.aborted) return
            if (target.revision !== follower.revision) { invalidated = true; break }
            sent = [...sent.filter(grant => !sameResource(grant.resource, changed.resource)), changed]
            yield { type: 'upsert', grant: changed }
          }
          if (invalidated) continue
          for (const removed of removals) {
            // oxlint-disable-next-line typescript/no-unnecessary-condition -- the generation can abort while a frame is in flight.
            if (generation.aborted) return
            if (target.revision !== follower.revision) { invalidated = true; break }
            sent = sent.filter(grant => !sameResource(grant.resource, removed.resource))
            yield { type: 'remove', resource: removed.resource }
          }
          if (!invalidated && target.revision === follower.revision) {
            sent = [...targetGrants]
            break
          }
        }
      }
    } finally {
      this.followers.delete(follower)
    }
  }

  /** The principal's global actions; empty without any, `undefined` after a logged failure of the function form. */
  private globalActionsOf(
    entry: PolicyEntry, principal: Principal, purpose: string, peer?: PeerScope,
  ): ReadonlySet<RemoteAccessAction> | undefined {
    const declared = entry.policy.globalActions
    if (declared === undefined) return EMPTY_ACTIONS
    if (typeof declared !== 'function') return declared
    try {
      return peer === undefined ? declared(principal) : declared(principal, peer)
    } catch (error) {
      this.report(entry, `list global actions for ${purpose}`, error)
      return undefined
    }
  }

  /** One `bindings()` call; `undefined` after a logged failure. */
  private bindingsOf(entry: PolicyEntry, principal: Principal, purpose: string, peer?: PeerScope): readonly ErasedBinding[] | undefined {
    try {
      return peer === undefined ? entry.policy.bindings(principal) : entry.policy.bindings(principal, peer)
    } catch (error) {
      // A policy failure is contained to this question, so one faulty rule cannot break a shared event stream.
      this.report(entry, `list bindings for ${purpose}`, error)
      return undefined
    }
  }

  /** Find a binding on `resource` whose role lists `action` and whose condition, if any, allows. */
  private evaluate(
    entry: PolicyEntry,
    bindings: readonly ErasedBinding[],
    action: RemoteAccessAction,
    resource: RemoteAccessResource,
    args: Readonly<Record<string, unknown>> | undefined,
    peer?: PeerScope,
  ): Evaluation {
    let refusal: Refusal | undefined
    for (const binding of bindings) {
      if (!sameResource(binding.resource, resource) || !binding.role.actions.includes(action)) continue
      if (binding.condition === undefined) return ALLOWED
      let decision: RemoteAccessDecision
      try {
        const request = args === undefined ? { action, resource } : { action, resource, args }
        decision = peer === undefined ? binding.condition(request) : binding.condition(request, peer)
      } catch (error) {
        this.report(entry, `evaluate a condition for ${action}`, error)
        return FAILED
      }
      if (decision.kind === 'allow') return ALLOWED
      refusal ??= decision
    }
    return { kind: 'refuse', refusal }
  }

  /** The refusal reason `explain()` names, else `no-allow`; `policy-failed` when it throws. */
  private explain(entry: PolicyEntry, request: RemoteAccessRequest<Principal>, peer?: PeerScope): RemoteAccessDecision {
    let reason: string | undefined
    try {
      reason = peer === undefined ? entry.policy.explain?.(request) : entry.policy.explain?.(request, peer)
    } catch (error) {
      this.report(entry, `explain a refusal of ${request.action}`, error)
      return POLICY_FAILED
    }
    return reason === undefined ? NO_ALLOW : { kind: 'deny', reason }
  }

  /**
   * One grant per bound resource, in first-binding order: the endpoint
   * actions of the resource's bindings that `decide()` would allow there
   * without call arguments. A resource with no such action gets no grant;
   * event actions stay out of the snapshot.
   */
  private grantsFor(principal: Principal, peer?: PeerScope): readonly RemoteAccessGrant[] {
    const entry = this.policies.get(principal.kind)
    if (entry === undefined) return []
    const bindings = this.bindingsOf(entry, principal, 'a snapshot', peer)
    const global = this.globalActionsOf(entry, principal, 'a snapshot', peer)
    if (bindings === undefined || global === undefined) return []
    const grants: RemoteAccessGrant[] = []
    const seen: RemoteAccessResource[] = []
    const resources = bindings.map(binding => binding.resource)
    if (entry.policy.globalActions !== undefined) resources.push({ kind: 'global' })
    for (const resource of resources) {
      if (seen.some(other => sameResource(other, resource))) continue
      seen.push(resource)
      const candidates = new Set<RemoteAccessAction>()
      for (const binding of bindings) {
        if (!sameResource(binding.resource, resource)) continue
        for (const action of binding.role.actions) {
          if (!action.startsWith('event:')) candidates.add(action)
        }
      }
      const actions = new Set([...candidates].filter(action =>
        this.evaluate(entry, bindings, action, resource, undefined, peer).kind === 'allow'))
      // The resource union is extended by Host domains.
      // oxlint-disable-next-line typescript/no-unnecessary-condition
      const allResources = resource.kind === 'global'
        ? [...global].filter(action => !action.startsWith('event:')).sort()
        : []
      for (const action of allResources) actions.add(action)
      if (actions.size > 0) grants.push(Object.freeze({
        resource: Object.freeze({ ...resource }), actions: Object.freeze([...actions].sort()),
        ...(allResources.length === 0 ? {} : { allResources: Object.freeze(allResources) }),
      }))
    }
    return grants
  }

  /** Log a policy failure once per policy until the next `invalidate()`; snapshots and lists ask many times per change. */
  private report(entry: PolicyEntry, action: string, error: unknown): void {
    if (this.reported.has(entry)) return
    this.reported.add(entry)
    this.ctx.logger.warn(
      `remote access: the ${JSON.stringify(entry.kind)} policy failed to ${action}; its further failures are not logged until access state changes`)
    this.ctx.logger.warn(error)
  }
}

/* v8 ignore next 3 -- closed-union backstop. */
function assertNever(value: never): never {
  throw new Error(`remote access: unreachable value ${JSON.stringify(value)}`)
}

/** Key-order-independent JSON text identifying one principal. */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (typeof value === 'object' && value !== null) {
    // Own keys are unique, so no two entries compare equal.
    const entries = Object.entries(value).sort(([left], [right]) => (left < right ? -1 : 1))
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(',')}}`
  }
  return JSON.stringify(value)
}

/** Resources are equal when their kinds and ids are; `global` carries no id. */
function sameResource(
  left: { readonly kind: string; readonly id?: unknown },
  right: { readonly kind: string; readonly id?: unknown },
): boolean {
  return left.kind === right.kind && left.id === right.id
}

function sameActions(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((action, index) => action === right[index])
}

function abortion(signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) resolve()
    else signal.addEventListener('abort', () => { resolve() }, { once: true })
  })
}

export default RemoteAccessService
