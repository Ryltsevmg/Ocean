/** Cache of the file comparisons the Host serves for listed changed files, read once per comparison and again after a failure. */
import type { SessionId } from '@ocean/ocean-session/types'
import { changesDiffUrl, isChangesDiff, type ChangesDiff } from '../changes.ts'
import { HostReadStore } from './host-read-store.ts'
import { cacheDiff, cachedDiff } from './turn-cache.ts'

/**
 * A comparison, `'missing'` once the Host no longer serves it, `'error'` for
 * a failed read a later request retries, or `'loading'` while the request runs.
 */
export type ChangesDiffState = ChangesDiff | 'missing' | 'error' | 'loading'

/** One browser plugin's comparison reads; a failed read is the one state a later request replaces. */
export class ChangesDiffStore extends HostReadStore<ChangesDiffState> {
  private readonly storage = typeof localStorage === 'undefined' ? undefined : localStorage

  constructor() {
    super({
      loading: 'loading',
      failed: 'error',
      retryable: state => state === 'error',
      decode: async (response) => {
        if (response.status === 404) return 'missing'
        if (!response.ok) return 'error'
        const value: unknown = await response.json()
        return isChangesDiff(value) ? value : 'error'
      },
    })
  }

  /**
   * Read one comparison; a cached comparison or a missing one is kept, a failed one is read again.
   * @param sessionId - viewed Session.
   * @param seq - the announcing event's sequence.
   * @param index - the file's index in the summary.
   * @returns after the state is published.
   */
  async load(sessionId: SessionId, seq: number, index: number): Promise<void> {
    const url = changesDiffUrl(sessionId, seq, index)
    await this.loadUrl(url)
    const state = this.state.getSnapshot()[url]
    if (state !== undefined && state !== 'missing' && state !== 'error' && state !== 'loading') cacheDiff(this.storage, url, state)
    else if (state === 'missing' || state === 'error') {
      const cached = cachedDiff(this.storage, url)
      if (cached !== undefined) this.state.update((next) => { next[url] = cached })
    }
  }
}
