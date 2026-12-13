/** A page-local listing cache. Stored credentials and draft values never enter the cache. */
import type { ModelDiscoveryOutcome, ModelsOperations } from './operations.ts'

/**
 * Share background reads with the model picker until a settings or credential invalidation.
 * @param read - uncached Host operation.
 * @returns the picker operation and lifecycle controls.
 */
export function catalogCache(read: ModelsOperations['discoverModels']): {
  discover: ModelsOperations['discoverModels']
  clear: () => void
  warm: (providers: readonly string[], refresh?: boolean) => void
} {
  const enabled = new Set<string>()
  const entries = new Map<string, Promise<ModelDiscoveryOutcome>>()
  const pending = new Set<Promise<ModelDiscoveryOutcome>>()
  const discover: ModelsOperations['discoverModels'] = (ns, request) => {
    const provider = request.provider
    if (ns !== 'llm-pi-ai' || !request.refreshCatalog || !provider || !enabled.has(provider)
      || request.baseURL !== undefined || request.apiKey !== undefined || request.api !== undefined || request.checkConnection) {
      return read(ns, request)
    }
    const existing = entries.get(provider)
    if (existing) return existing
    const result = read(ns, request)
    entries.set(provider, result)
    pending.add(result)
    const settle = (answer?: ModelDiscoveryOutcome): void => {
      pending.delete(result)
      if (answer?.kind !== 'found' && entries.get(provider) === result) entries.delete(provider)
    }
    void result.then(settle, () => { settle() })
    return result
  }
  return {
    discover,
    clear: () => { enabled.clear(); entries.clear() },
    warm(providers: readonly string[], refresh = false) {
      for (const provider of providers) {
        if (!refresh && entries.has(provider)) continue
        enabled.add(provider)
        const current = entries.get(provider)
        if (current && pending.has(current)) continue
        entries.delete(provider)
        void discover('llm-pi-ai', { provider, refreshCatalog: true })
      }
    },
  }
}
