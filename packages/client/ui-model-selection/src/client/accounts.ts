/** Manual provider-wide account selection from the shared redacted settings mirror. */
import type { SettingsPathOpView } from '@ocean/ocean-api-remotes/client'
import type { Context } from '@deepseek-ai/cordis'
import type { SettingsDescribeFace } from '@ocean/ocean-client-ui-settings/client'
import type { JsonValue } from '@ocean/ocean-util-values'

/** One menu opening uses a single settings revision, including its eventual write. */
export interface AccountMenu {
  provider: string
  active: string
  clearsFallback: boolean
  options: { id: string; label: string }[]
  choose: (id: string) => Promise<boolean>
}

function fields(value: JsonValue | undefined): Record<string, JsonValue> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : {}
}

/**
 * Build the account selector for one saved provider and settings revision.
 * @param provider - current model provider.
 * @param mirror - shared Host settings cache.
 * @param settings - revision-checked Host writer.
 * @returns the named accounts and primary fallback when the user can switch.
 */
export function accountMenu(
  provider: string, mirror: Pick<SettingsDescribeFace, 'getSnapshot' | 'acceptView'>,
  settings: Pick<Context['remote']['settings'], 'mutate'>,
): AccountMenu | undefined {
  const { view, error } = mirror.getSnapshot()
  if (!view?.writable || error !== null) return
  const ns = view.namespaces.find(entry => entry.ns === 'llm-pi-ai')
  if (!ns) return
  const profile = (layer: JsonValue | undefined) => fields(fields(fields(layer)['providers'])[provider])
  // A user-layer unset cannot disable a fallback pinned by the deployment.
  if (profile(ns.base)['fallbackAccount'] !== undefined) return
  const route = profile(ns.value)
  const clearsFallback = route['fallbackAccount'] !== undefined
  const options = Object.entries(fields(route['accounts'])).flatMap(([id, account]) => {
    const label = fields(account)['displayName']
    return typeof label === 'string' && label.trim() !== '' ? [{ id, label }] : []
  })
  if (options.length === 0) return
  if (profile(ns.base)['activeAccount'] === undefined) options.unshift({ id: '', label: '' })
  const active = route['activeAccount'] ?? ''
  if (options.length < 2 || typeof active !== 'string' || !options.some(item => item.id === active)) return
  return {
    provider, active, options, clearsFallback,
    async choose(id) {
      const path = ['providers', provider, 'activeAccount']
      const ops: SettingsPathOpView[] = [id === '' ? { op: 'unset', path } : { op: 'set', path, value: id }]
      if (clearsFallback) ops.push({ op: 'unset', path: ['providers', provider, 'fallbackAccount'] })
      const response = await settings.mutate(ns.ns, ops, ns.revision)
      if (!response.ok) return false
      mirror.acceptView(response.value)
      return true
    },
  }
}
