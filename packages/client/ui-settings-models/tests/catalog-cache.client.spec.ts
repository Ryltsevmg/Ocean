/** Background listing and editor reads share only the current account's answer. */
import { expect, it, vi } from 'vitest'
import { catalogCache } from '../src/client/catalog-cache.ts'
import type { ModelDiscoveryOutcome, ModelsOperations } from '../src/client/operations.ts'

const ns = 'llm-pi-ai'
const request = { provider: 'zai', refreshCatalog: true }

it('coalesces automatic and interactive reads and isolates a changed account', async () => {
  const old = Promise.withResolvers<ModelDiscoveryOutcome>()
  const current = { kind: 'found', models: [{ id: 'new' }] } as const
  const read = vi.fn<ModelsOperations['discoverModels']>().mockReturnValueOnce(old.promise).mockResolvedValue(current)
  const cache = catalogCache(read)
  cache.warm(['zai'])
  const first = cache.discover(ns, request)
  expect(read).toHaveBeenCalledTimes(1)
  cache.clear()
  cache.warm(['zai'])
  expect(await cache.discover(ns, request)).toBe(current)
  old.resolve({ kind: 'found', models: [{ id: 'old' }] })
  await first
  expect(await cache.discover(ns, request)).toBe(current)
  expect(read).toHaveBeenCalledTimes(2)
  cache.warm(['zai'])
  expect(read).toHaveBeenCalledTimes(2)
  cache.warm(['zai'], true)
  expect(read).toHaveBeenCalledTimes(3)
})

it('retries refusals and never caches connection checks or drafts', async () => {
  const read = vi.fn<ModelsOperations['discoverModels']>().mockResolvedValue({ kind: 'refused', message: 'offline' })
  const cache = catalogCache(read)
  cache.warm(['zai'])
  for (const probe of [request, { provider: 'zai', checkConnection: true }, { provider: 'zai' }]) {
    await cache.discover(ns, probe)
    await cache.discover(ns, probe)
  }
  expect(read).toHaveBeenCalledTimes(6)
})

it('drops a rejected read so the next attempt retries', async () => {
  const read = vi.fn<ModelsOperations['discoverModels']>()
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValue({ kind: 'found', models: [] })
  const cache = catalogCache(read)
  cache.warm(['zai'])
  await expect(cache.discover(ns, request)).rejects.toThrow('offline')
  await Promise.resolve()
  await expect(cache.discover(ns, request)).resolves.toEqual({ kind: 'found', models: [] })
  expect(read).toHaveBeenCalledTimes(2)
})

it('skips a refresh while a warm read for the same provider is still pending', async () => {
  const pending = Promise.withResolvers<ModelDiscoveryOutcome>()
  const read = vi.fn<ModelsOperations['discoverModels']>()
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValue({ kind: 'found', models: [] })
  const cache = catalogCache(read)
  cache.warm(['zai'])
  expect(read).toHaveBeenCalledTimes(1)
  cache.warm(['zai'], true)
  expect(read).toHaveBeenCalledTimes(1)
  pending.resolve({ kind: 'found', models: [] })
  await Promise.resolve()
  await Promise.resolve()
  cache.warm(['zai'], true)
  expect(read).toHaveBeenCalledTimes(2)
})
