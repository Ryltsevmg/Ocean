/** Passive, per-Peer projection of forwarded interaction metadata. */
import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@ocean/ocean-brand'
import type { SessionId } from '@ocean/ocean-session/types'
import { Remote, RemoteError, TypertRemoteService } from '@ocean/ocean-typert-protocol'
import type { PendingInteractionInfo } from '@ocean/ocean-api-gateway'
import type { PendingInteractionEntry, PendingInteractionFrame, PendingInteractionId } from './types.ts'

const ACTION = 'pendingInteractions/observe'
const MAX_UNSTABLE_READS = 16

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Passive metadata stream for forwarded interactions. */
    pendingInteractions: PendingInteractionsService
  }
}

/** Exposes passive metadata without participating in forwarded interactions. */
export class PendingInteractionsService extends TypertRemoteService {
  static inject = ['typertGateway', 'remoteAccess']
  private readonly lifetime = new AbortController()

  /** @param ctx - Context owning the stream service. */
  constructor(ctx: Context) {
    super(ctx, 'pendingInteractions')
    ctx.effect(() => () => { this.lifetime.abort() }, 'pending interactions: streams')
  }

  /**
   * Observe pending approval and question identities. Existing entries form a silent baseline.
   * Policy callbacks must read synchronously without mutating access; reentrant access changes can yield stale entries.
   * @param signal - Stream cancellation.
   * @returns Baseline and subsequent additions/removals visible to this Peer.
   */
  @Remote({ mode: 'stream' })
  async *observe(signal: AbortSignal): AsyncIterable<PendingInteractionFrame> {
    const peer = this.ctx.invocation?.peer
    if (peer === undefined) throw new Error('pending interactions require an invocation Peer')
    let wake: (() => void) | undefined
    const subscription = this.ctx.typertGateway.onPendingInteractionsChanged(() => { wake?.() })
    const lifetime = AbortSignal.any([signal, peer.signal, this.lifetime.signal, subscription.signal])
    const aborted = (): void => { wake?.() }
    lifetime.addEventListener('abort', aborted, { once: true })
    let sent = new Map<PendingInteractionId, PendingInteractionEntry>()
    const allows = (entry: PendingInteractionEntry): boolean => this.ctx.remoteAccess.decideForPeer(peer, {
      action: ACTION, resources: [{ kind: 'session', id: entry.sessionId }],
    }).kind === 'allow'
    const stableRead = (): { revision: number; entries: Map<PendingInteractionId, PendingInteractionEntry> } | undefined => {
      for (let attempt = 0; attempt < MAX_UNSTABLE_READS; attempt++) {
        if (lifetime.aborted) return undefined
        const revision = subscription.revision
        const entries = new Map<PendingInteractionId, PendingInteractionEntry>()
        for (const item of this.ctx.typertGateway.getPendingInteractions()) {
          const entry = project(item)
          if (entry !== undefined && allows(entry)) entries.set(entry.id, entry)
        }
        // oxlint-disable-next-line typescript/no-unnecessary-condition -- the lifetime can abort during a policy read.
        if (lifetime.aborted) return undefined
        if (revision !== subscription.revision) continue
        const rechecked = [...entries.values()].every(entry => allows(entry))
        // oxlint-disable-next-line typescript/no-unnecessary-condition -- a policy read can abort the lifetime.
        if (lifetime.aborted) return undefined
        if (!rechecked || revision !== subscription.revision) continue
        const current = new Set<string>(this.ctx.typertGateway.getPendingInteractions().map(item => item.id))
        // oxlint-disable-next-line typescript/no-unnecessary-condition -- a pending scan can abort the lifetime.
        if (lifetime.aborted) return undefined
        if (revision !== subscription.revision || [...entries.keys()].some(id => !current.has(id))) continue
        return { revision, entries }
      }
      throw new RemoteError('pending-interactions/snapshot-unstable', 'Pending interactions could not stabilize; reload to retry.', { endpoint: ACTION })
    }
    try {
      let target = stableRead()
      if (target === undefined || lifetime.aborted) return
      sent = new Map(target.entries)
      // These checks protect the producer before yield, not a frame already in the socket queue.
      yield { type: 'baseline', entries: [...sent.values()] }
      while (!lifetime.aborted) {
        if (target.revision === subscription.revision) {
          await new Promise<void>((resolve) => { wake = resolve })
          wake = undefined
          // oxlint-disable-next-line typescript/no-unnecessary-condition -- the lifetime can abort while waiting for a change.
          if (lifetime.aborted) return
        }
        target = stableRead()
        if (target === undefined) return
        const revision = target.revision
        for (const entry of target.entries.values()) {
          // oxlint-disable-next-line typescript/no-unnecessary-condition -- a policy read can abort the lifetime.
          if (lifetime.aborted) return
          if (revision !== subscription.revision) break
          if (sent.has(entry.id)) continue
          if (!allows(entry)) continue
          // oxlint-disable-next-line typescript/no-unnecessary-condition -- a policy check can abort the lifetime.
          if (lifetime.aborted || revision !== subscription.revision) break
          if (!allows(entry)) continue
          // oxlint-disable-next-line typescript/no-unnecessary-condition -- a policy check can abort the lifetime.
          if (lifetime.aborted || revision !== subscription.revision) break
          const stillPending = this.ctx.typertGateway.getPendingInteractions().some(item => String(item.id) === entry.id)
          // oxlint-disable-next-line typescript/no-unnecessary-condition -- a pending scan can abort the lifetime.
          if (lifetime.aborted || revision !== subscription.revision) break
          if (!stillPending) continue
          if (!allows(entry)) continue
          // oxlint-disable-next-line typescript/no-unnecessary-condition -- a policy check can abort the lifetime.
          if (lifetime.aborted || revision !== subscription.revision) break
          if (!this.ctx.typertGateway.getPendingInteractions().some(item => String(item.id) === entry.id)) continue
          // oxlint-disable-next-line typescript/no-unnecessary-condition -- a pending scan can abort the lifetime.
          if (lifetime.aborted || revision !== subscription.revision) break
          sent.set(entry.id, entry)
          yield { type: 'added', entry }
        }
        if (revision !== subscription.revision) continue
        for (const [id, entry] of sent) {
          // oxlint-disable-next-line typescript/no-unnecessary-condition -- the lifetime can abort while a frame is in flight.
          if (lifetime.aborted) return
          if (revision !== subscription.revision) break
          if (target.entries.has(id)) continue
          const permitted = allows(entry)
          // oxlint-disable-next-line typescript/no-unnecessary-condition -- a policy check can abort the lifetime.
          if (lifetime.aborted || revision !== subscription.revision) break
          sent.delete(id)
          if (permitted) yield { type: 'removed', id }
        }
      }
    } finally {
      lifetime.removeEventListener('abort', aborted)
      subscription.dispose()
    }
  }
}

function project(item: PendingInteractionInfo): PendingInteractionEntry | undefined {
  const kind = item.event === 'approval/request' ? 'approval'
    : item.event === 'user-questions/request' ? 'question' : undefined
  return kind === undefined ? undefined : {
    id: brandString<PendingInteractionId>(item.id),
    sessionId: brandString<SessionId>(item.sessionId),
    kind,
  }
}
