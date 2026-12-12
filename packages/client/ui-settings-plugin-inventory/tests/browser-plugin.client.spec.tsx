// @vitest-environment jsdom
import { createSnapshotStore } from '@ocean/ocean-client-store'
import type { ClientModuleLoader } from '@ocean/ocean-client-modules/client'
import { Context, Service } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { cleanup } from '@testing-library/react'
import { LocaleRuntime } from '@ocean/ocean-client-locale/client'
import { SlotRegistry } from '@ocean/ocean-client-ui-renderer/client'
import { resolveSlotLabel } from '@ocean/ocean-client-ui-slots'
import { usePinnedBrowserLanguages } from '@ocean/ocean-client-test-runtime'
import { apply, inject, NS } from '../src/client/index.ts'
import { PluginInventorySettingsTab } from '../src/client/PluginInventorySettingsTab.tsx'
import { McpContractReviewTab, type McpContractReviewTabInjected } from '../src/client/McpContractReviewTab.tsx'
import type { PluginInventorySettingsTabInjected } from '../src/client/PluginInventorySettingsTab.tsx'
import { apply as hostApply } from '../src/index.ts'

usePinnedBrowserLanguages('zh-CN')
afterEach(cleanup)

const EMPTY = { entries: [] }
type ListResult =
  | { readonly ok: true; readonly value: typeof EMPTY }
  | { readonly ok: false; readonly error: { readonly code: string; readonly message: string } }

async function bench() {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  const retryClient = vi.fn(async () => {})
  ctx.provide('modules', { entries: { state: createSnapshotStore({ syncing: false, failures: [] }), retry: retryClient } } as unknown as ClientModuleLoader)
  await ctx.plugin(SlotRegistry).await()
  const locale = new LocaleRuntime(ctx)
  ctx.provide('locale', locale)
  class RemoteService extends Service {
    constructor(serviceCtx: Context) {
      super(serviceCtx, 'remote')
    }
  }
  new RemoteService(ctx)
  const list = vi.fn<() => Promise<ListResult>>()
    .mockResolvedValue({ ok: true, value: EMPTY })
  ctx.provide('remote.pluginInventory', { list })
  return { ctx, retryClient, slots: ctx.get('slots') as SlotRegistry, locale, list }
}

/** Add the MCP manager service the contract-review tab injects when present. */
function provideMcpManager(ctx: Context, manager: {
  listToolContractReviews: () => Promise<unknown>
  inspectToolContract: (server: string) => Promise<unknown>
  approveToolContract: (server: string, revision: string) => Promise<unknown>
}): void {
  ctx.provide('remote.mcpManager', manager)
}

function declare(slots: SlotRegistry): () => void {
  return slots.register({
    name: 'root',
    children: { 'settings.plugins.tab': { kind: 'list', scope: 'root' } },
  } as never, () => null)
}

describe('ui-settings-plugin-inventory browser plugin', () => {
  it('keeps the host Loader entry inert', () => {
    expect(hostApply).not.toThrow()
  })

  it('declares only the services used by the Settings Remote contribution', () => {
    expect(inject).toEqual(['slots', 'locale', 'remote', 'remote.pluginInventory', 'modules'])
  })

  it('registers a localized tab without reading the Remote eagerly', async () => {
    const b = await bench()
    declare(b.slots)
    await b.ctx.plugin({ inject: [...inject], apply }).await()

    const entry = b.slots.entries('settings.plugins.tab')[0]!
    expect(entry.component).toBe(PluginInventorySettingsTab)
    expect(entry.options).toMatchObject({ id: 'all', order: 10 })
    expect(entry.locale).toBe(NS)
    expect(resolveSlotLabel(entry.options.label)).toBe('插件列表')
    expect(b.list).not.toHaveBeenCalled()

    const injected = (entry.inject as unknown as () => PluginInventorySettingsTabInjected)()
    const text = { en: 'Local tools', zh: '本地工具' }
    expect(injected.resolveText(text)).toBe('本地工具')
    b.locale.setLocale('en')
    expect(injected.resolveText(text)).toBe('Local tools')
    b.locale.setLocale('zh')
    injected.retryClient()
    const retryError = vi.spyOn(b.ctx.logger, 'error').mockImplementation(() => {})
    b.retryClient.mockRejectedValueOnce(new Error('retry unavailable'))
    injected.retryClient()
    await vi.waitFor(() => { expect(retryError).toHaveBeenCalled() })
    retryError.mockRestore()
    await expect(injected.list()).resolves.toEqual(EMPTY)
    expect(b.list).toHaveBeenCalledOnce()
    b.list.mockResolvedValueOnce({ ok: false, error: { code: 'REMOTE_ERROR', message: 'unavailable' } })
    await expect(injected.list()).rejects.toThrow('pluginInventory.list failed: REMOTE_ERROR: unavailable')

    // Shipped preset names resolve over the agent-preset dictionaries the
    // real plugin registers; user-authored metadata stays untranslated.
    b.locale.register('settings.agentPreset', 'zh', { presetStandardName: '标准模式' } as never)
    expect(injected.presetName({ id: 'standard', isDefault: true, rows: [] })).toBe('标准模式')
    expect(injected.presetName({ id: 'mine', name: '我自己的', isDefault: false, rows: [] })).toBe('我自己的')
    await b.ctx.fiber.dispose()
  })

  it('registers the MCP review tab only when its Remote namespace is available', async () => {
    const b = await bench()
    declare(b.slots)
    const listToolContractReviews = vi.fn(async () => ({ ok: true, value: [] }))
    b.ctx.provide('remote.mcpManager', { listToolContractReviews })
    await b.ctx.plugin({ inject: [...inject], apply }).await()
    await vi.waitFor(() => {
      expect(b.slots.entries('settings.plugins.tab').map(entry => entry.options.id)).toEqual(['all', 'mcp-contract-review'])
    })
    expect(listToolContractReviews).not.toHaveBeenCalled()
  })

  it('follows locale and recovers across late declaration and declarer reload', async () => {
    const b = await bench()
    const fiber = b.ctx.plugin({ inject: [...inject], apply })
    await fiber.await()
    expect(b.slots.entries('settings.plugins.tab')).toHaveLength(0)

    const stop = declare(b.slots)
    await vi.waitFor(() => { expect(b.slots.entries('settings.plugins.tab')).toHaveLength(1) })
    b.locale.setLocale('en')
    expect(resolveSlotLabel(b.slots.entries('settings.plugins.tab')[0]!.options.label)).toBe('Plugin list')

    stop()
    expect(b.slots.entries('settings.plugins.tab')).toHaveLength(0)
    declare(b.slots)
    await vi.waitFor(() => {
      expect(b.slots.entries('settings.plugins.tab')[0]?.component).toBe(PluginInventorySettingsTab)
    })

    await fiber.dispose()
    expect(b.slots.entries('settings.plugins.tab')).toHaveLength(0)
    expect(() => b.locale.register(NS, 'zh', {})).not.toThrow()
    await b.ctx.fiber.dispose()
  })

  it('registers the contract-review tab only when the MCP manager exists, and forwards each command', async () => {
    const managed = await bench()
    const reviews: unknown = { ok: true, value: ['alpha'] }
    const inspection: unknown = { ok: true, value: { revision: 'r1', changes: [] } }
    const approval: unknown = { ok: true, value: undefined }
    const listToolContractReviews = vi.fn(async () => reviews)
    const inspectToolContract = vi.fn(async () => inspection)
    const approveToolContract = vi.fn(async () => approval)
    provideMcpManager(managed.ctx, { listToolContractReviews, inspectToolContract, approveToolContract })
    declare(managed.slots)
    await managed.ctx.plugin({ inject: [...inject], apply }).await()

    const entry = managed.slots.entries('settings.plugins.tab')
      .find(candidate => candidate.options.id === 'mcp-contract-review')
    expect(entry?.component).toBe(McpContractReviewTab)
    expect(entry?.options).toMatchObject({ order: 20 })
    expect(resolveSlotLabel(entry!.options.label)).toBe('MCP 工具变更')
    const injected = entry!.inject!() as McpContractReviewTabInjected & Record<string, unknown>
    await expect(injected.listReviews()).resolves.toEqual(['alpha'])
    await expect(injected.inspectReview('alpha')).resolves.toEqual({ revision: 'r1', changes: [] })
    await expect(injected.approveReview('alpha', 'r1')).resolves.toBeUndefined()
    expect(approveToolContract).toHaveBeenCalledWith('alpha', 'r1')

    const failed: unknown = { ok: false, error: { code: 'REMOTE_ERROR', message: 'unavailable' } }
    listToolContractReviews.mockResolvedValue(failed)
    inspectToolContract.mockResolvedValue(failed)
    approveToolContract.mockResolvedValue(failed)
    await expect(injected.listReviews()).rejects.toMatchObject({ code: 'REMOTE_ERROR' })
    await expect(injected.inspectReview('alpha')).rejects.toMatchObject({ code: 'REMOTE_ERROR' })
    await expect(injected.approveReview('alpha', 'r1')).rejects.toMatchObject({ code: 'REMOTE_ERROR' })
  })

  it('omits the contract-review tab when the profile has no MCP manager', async () => {
    const plain = await bench()
    declare(plain.slots)
    await plain.ctx.plugin({ inject: [...inject], apply }).await()
    expect(plain.slots.entries('settings.plugins.tab').some(candidate => candidate.options.id === 'mcp-contract-review')).toBe(false)
  })
})
