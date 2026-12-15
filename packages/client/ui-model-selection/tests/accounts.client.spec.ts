import { expect, it, vi } from 'vitest'
import type { SettingsNamespaceView } from '@ocean/ocean-api-remotes/client'
import { RemoteError } from '@ocean/ocean-client-test-runtime'
import { accountMenu } from '../src/client/accounts.ts'

function setup(writable = true) {
  const ns: SettingsNamespaceView = {
    ns: 'llm-pi-ai', applies: 'live', autoGenerate: false, schema: {}, secrets: [], revision: 7,
    value: { providers: { zai: {
      accounts: { work: { displayName: 'Work' }, demo: { displayName: 'Demo' } },
      activeAccount: 'work', fallbackAccount: 'demo',
    } } },
  }
  const mirror = {
    getSnapshot: () => ({ status: 'ready' as const, view: { namespaces: [ns], writable, hasDocument: true }, error: null }),
    acceptView: vi.fn(),
  }
  const updated = { ...ns, revision: 8 }
  const settings = { mutate: vi.fn(async () => ({ ok: true as const, value: updated })) }
  return { mirror, settings, updated, ns }
}

it.each(['', 'demo'])('switches to %j and clears fallback at the same revision', async (id) => {
  const { mirror, settings, updated } = setup()
  const menu = accountMenu('zai', mirror, settings)
  expect(menu?.active).toBe('work')
  expect(settings.mutate).not.toHaveBeenCalled()
  expect(await menu?.choose(id)).toBe(true)
  const path = ['providers', 'zai', 'activeAccount']
  expect(settings.mutate).toHaveBeenCalledExactlyOnceWith('llm-pi-ai', [
    id === '' ? { op: 'unset', path } : { op: 'set', path, value: id },
    { op: 'unset', path: ['providers', 'zai', 'fallbackAccount'] },
  ], 7)
  expect(mirror.acceptView).toHaveBeenCalledWith(updated)
})

it('keeps the previous account after a conflicting write', async () => {
  const { mirror } = setup()
  const error = new RemoteError('settings/conflict', 'changed', { ns: 'llm-pi-ai', expected: 7, actual: 8 })
  const menu = accountMenu('zai', mirror, { mutate: async () => ({ ok: false, error }) })
  expect(await menu?.choose('demo')).toBe(false)
  expect(mirror.acceptView).not.toHaveBeenCalled()
})

it('hides read-only accounts and unrelated providers', () => {
  const { mirror, settings } = setup(false)
  expect(accountMenu('zai', mirror, settings)).toBeUndefined()
  expect(accountMenu('other', setup().mirror, settings)).toBeUndefined()
})

it('omits the primary choice when the composition layer pins an account', () => {
  const { mirror, settings, ns } = setup()
  ns.base = { providers: { zai: { activeAccount: 'work' } } }
  expect(accountMenu('zai', mirror, settings)?.options.map(option => option.id)).toEqual(['work', 'demo'])
})

it('refuses to switch while a fallback is pinned in the base profile', () => {
  const { mirror, settings, ns } = setup()
  ns.base = { providers: { zai: { fallbackAccount: 'demo' } } }
  expect(accountMenu('zai', mirror, settings)).toBeUndefined()
})

it('returns no menu when the settings view has no model namespace', () => {
  const { settings } = setup()
  const missing = {
    getSnapshot: () => ({ status: 'ready' as const, view: { namespaces: [], writable: true, hasDocument: true }, error: null }),
    acceptView: vi.fn(),
  }
  expect(accountMenu('zai', missing, settings)).toBeUndefined()
})

it('skips blank labels, falls back to primary when active is unset, and writes without clearing a fallback', async () => {
  const ns: SettingsNamespaceView = {
    ns: 'llm-pi-ai', applies: 'live', autoGenerate: false, schema: {}, secrets: [], revision: 7,
    value: { providers: { zai: {
      accounts: { work: { displayName: 'Work' }, blank: { displayName: '  ' }, missing: {} },
    } } },
  }
  const mirror = {
    getSnapshot: () => ({ status: 'ready' as const, view: { namespaces: [ns], writable: true, hasDocument: true }, error: null }),
    acceptView: vi.fn(),
  }
  const settings = { mutate: vi.fn(async () => ({ ok: true as const, value: { ...ns, revision: 8 } })) }
  const menu = accountMenu('zai', mirror, settings)
  expect(menu?.active).toBe('')
  expect(menu?.clearsFallback).toBe(false)
  expect(menu?.options).toEqual([{ id: '', label: '' }, { id: 'work', label: 'Work' }])
  expect(await menu?.choose('work')).toBe(true)
  expect(settings.mutate).toHaveBeenCalledExactlyOnceWith('llm-pi-ai', [
    { op: 'set', path: ['providers', 'zai', 'activeAccount'], value: 'work' },
  ], 7)
})

it('hides the menu when fewer than two accounts are listed', () => {
  const ns: SettingsNamespaceView = {
    ns: 'llm-pi-ai', applies: 'live', autoGenerate: false, schema: {}, secrets: [], revision: 7,
    base: { providers: { zai: { activeAccount: 'work' } } },
    value: { providers: { zai: { accounts: { work: { displayName: 'Work' } }, activeAccount: 'work' } } },
  }
  const mirror = {
    getSnapshot: () => ({ status: 'ready' as const, view: { namespaces: [ns], writable: true, hasDocument: true }, error: null }),
    acceptView: vi.fn(),
  }
  expect(accountMenu('zai', mirror, { mutate: vi.fn() })).toBeUndefined()
})
