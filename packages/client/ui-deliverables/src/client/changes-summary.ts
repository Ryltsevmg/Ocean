/** Fetch-once cache of the change summaries the Host serves for announced `workspace/changes` events. */
import type { SessionId } from '@ocean/ocean-session/types'
import { changesSummaryUrl, isChangesSummary, type ChangesSummary } from '../changes.ts'
import { HostReadStore } from './host-read-store.ts'
import { cacheSummary, cachedSummary } from './turn-cache.ts'

/** A summary, `'missing'` once the Host no longer serves it, or `'loading'` while the request runs. */
export type ChangesSummaryState = ChangesSummary | 'missing' | 'loading'

/** One browser plugin's summary reads; a summary or a missing answer is kept until the connection is replaced. */
export class ChangesSummaryStore extends HostReadStore<ChangesSummaryState> {
  private readonly storage = typeof localStorage === 'undefined' ? undefined : localStorage

  constructor() {
    super({
      loading: 'loading',
      failed: 'missing',
      retryable: () => false,
      decode: async (response) => {
        if (!response.ok) return 'missing'
        const value: unknown = await response.json()
        return isChangesSummary(value) ? value : 'missing'
      },
    })
  }

  /**
   * Read one summary once; a later read of the same coordinates returns the cached state.
   * @param sessionId - viewed Session.
   * @param seq - the announcing event's sequence.
   * @returns after the state is published.
   */
  async load(sessionId: SessionId, seq: number): Promise<void> {
    const url = changesSummaryUrl(sessionId, seq)
    await this.loadUrl(url)
    const state = this.state.getSnapshot()[url]
    if (state !== undefined && state !== 'missing' && state !== 'loading') cacheSummary(this.storage, url, state)
    else if (state === 'missing') {
      const cached = cachedSummary(this.storage, url)
      if (cached !== undefined) this.state.update((next) => { next[url] = cached })
    }
  }
}
