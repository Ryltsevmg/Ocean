/** Apply keeps the direct Host operations when periodic catalog refresh is disabled. */
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { SlotRegistry } from '@ocean/ocean-client-ui-renderer/client'
import { LocaleRuntime } from '@ocean/ocean-client-locale/client'
import { TestRemote } from '@ocean/ocean-client-test-runtime'
import { remoteDefaultResponses } from '@ocean/ocean-client-test-runtime/src/assembly/remote-default-responses.ts'
import { RemoteMock } from '@ocean/ocean-remote-mock'
import { apply as settingsApply, inject as settingsInject } from '@ocean/ocean-client-ui-settings/client'
import { apply, inject } from '../src/client/index.ts'
import type { ModelsSectionInjected } from '../src/client/ModelsSection.tsx'
import { ONBOARDING_CONFIG_GLOBAL } from '../src/onboarding-config.ts'

const mocks = vi.hoisted(() => ({
  discover: vi.fn(async () => ({ kind: 'found', models: [] })),
  warm: vi.fn(),
  clear: vi.fn(),
}))
vi.mock('../src/client/catalog-cache.ts', () => ({
  catalogCache: () => ({ discover: mocks.discover, warm: mocks.warm, clear: mocks.clear }),
}))

describe('ui-settings-models apply without catalog refresh', () => {
  it('skips the cache wrapper and background timer when refresh is disabled', async () => {
    const mock = RemoteMock.create().load(remoteDefaultResponses)
    onTestFinished(() => { mock.assertNoUnmatched(); vi.unstubAllGlobals() })
    vi.stubGlobal(ONBOARDING_CONFIG_GLOBAL, { credentialOnboarding: true, catalogRefreshSeconds: 0 })
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    await ctx.plugin(SlotRegistry).await()
    const locale = new LocaleRuntime(ctx)
    locale.setLocale('en')
    ctx.provide('locale', locale)
    new TestRemote(ctx, {
      credentials: {
        describe: vi.fn(async () => ({ ok: true, value: {} })), set: vi.fn(), unset: vi.fn(),
      },
      llm: {
        listProviders: vi.fn(async () => ({ ok: true, value: [] })),
        listConfigurableProviders: vi.fn(async () => ({ ok: true, value: [] })),
        discoverModels: vi.fn(async () => ({ ok: true, value: [] })),
      },
      modelOAuth: mock.remote.modelOAuth,
      modelLimits: mock.remote.modelLimits,
      settings: mock.remote.settings,
      session: { initializeDefaultModel: vi.fn(async () => ({ ok: true, value: undefined })) },
    })
    await ctx.plugin({ inject: [...settingsInject], apply: settingsApply }).await()
    ctx.slots.register({
      name: 'root',
      children: {
        'settings.section': { kind: 'list', scope: 'root' },
        'settings.onboarding': { kind: 'list', scope: 'root' },
      },
    } as never, () => null)
    await ctx.plugin({ inject: [...inject], apply }).await()
    const entry = ctx.slots.entries('settings.section').find(candidate => candidate.options.id === 'models')!
    const operations = entry.inject!()['operations'] as ModelsSectionInjected['operations']
    await expect(operations.discoverModels('llm-pi-ai', { provider: 'openai' }))
      .resolves.toEqual({ kind: 'found', models: [] })
    expect(mocks.discover).not.toHaveBeenCalled()
    expect(mocks.warm).not.toHaveBeenCalled()
  })
})
