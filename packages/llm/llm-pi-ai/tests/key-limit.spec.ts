/** Provider key limits never reuse a draft or an OAuth credential. */
import { Context } from '@deepseek-ai/cordis'
import LlmRuntime, { attributionHeaders } from '@ocean/ocean-llm'
import * as LlmPiAi from '@ocean/ocean-llm-pi-ai'
import { afterEach, expect, it, vi } from 'vitest'

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

async function setup(profile: LlmPiAi.PiAiProviderProfile) {
  vi.stubEnv('FIXTURE_LIMIT_KEY', 'sample')
  const ctx = new Context()
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(LlmPiAi, { providers: { openrouter: profile } })
  return ctx
}

it.each([0, 3.125, null])('returns only the OpenRouter key limit %s after an explicit request', async (remaining) => {
  const request = vi.fn(async () => Response.json({ data: { limit_remaining: remaining, label: 'private' } }))
  vi.stubGlobal('fetch', request)
  const ctx = await setup({ apiKeyEnv: 'FIXTURE_LIMIT_KEY' })
  try {
    expect(request).not.toHaveBeenCalled()
    expect(await ctx.modelLimitsController.remaining('openrouter', new AbortController().signal)).toEqual({ remaining })
    expect(request).toHaveBeenCalledWith('https://openrouter.ai/api/v1/key', expect.objectContaining({
      redirect: 'error', headers: { ...attributionHeaders(), authorization: 'Bearer sample' },
    }))
  } finally {
    await ctx.fiber.dispose()
  }
})

it.each([{}, { apiKeyEnv: 'FIXTURE_LIMIT_KEY', baseURL: 'https://proxy.invalid' }])(
  'refuses a route without a dedicated key at the official endpoint', async (profile) => {
    const request = vi.fn()
    vi.stubGlobal('fetch', request)
    const ctx = await setup(profile)
    try {
      await expect(ctx.modelLimitsController.remaining('openrouter', new AbortController().signal)).rejects.toMatchObject({ code: 'gateway/bad-request' })
      expect(request).not.toHaveBeenCalled()
    } finally {
      await ctx.fiber.dispose()
    }
  },
)

it('redacts refusal bodies and rejects malformed limits instead of showing an unlimited key', async () => {
  vi.stubGlobal('fetch', vi.fn()
    .mockResolvedValueOnce(new Response('private', { status: 401 }))
    .mockResolvedValueOnce(Response.json({ data: { limit_remaining: 'private' } })))
  const ctx = await setup({ apiKeyEnv: 'FIXTURE_LIMIT_KEY' })
  try {
    for (let index = 0; index < 2; index++) {
      await expect(ctx.modelLimitsController.remaining('openrouter', new AbortController().signal)).rejects.toMatchObject({
        code: 'gateway/internal', message: 'Could not read the API key limit',
      })
    }
  } finally {
    await ctx.fiber.dispose()
  }
})

it('reports disclosed quota fields without account identifiers or billing details', async () => {
  vi.stubGlobal('fetch', async () => Response.json({ data: {
    limit_remaining: 3, limit: 10, limit_reset: 'monthly', usage: 27, is_free_tier: false,
    free_model_daily_requests: { remaining: 5, limit: 50 }, label: 'private',
  } }))
  const ctx = await setup({ apiKeyEnv: 'FIXTURE_LIMIT_KEY' })
  try {
    expect(await ctx.modelLimitsController.remaining('openrouter', new AbortController().signal)).toEqual({
      remaining: 3, limit: 10, reset: 'monthly', usage: 27, isFreeTier: false,
      freeRequests: { remaining: 5, limit: 50 },
    })
  } finally {
    await ctx.fiber.dispose()
  }
})

it.each([0, 3, null, 'offline'])('uses only the selected backup on confirmed exhaustion (%s)', async (remaining) => {
  const id = 'a'.repeat(32)
  vi.stubEnv(`OCEAN_ACCOUNT_${id.toUpperCase()}_OPENROUTER_API_KEY`, 'secondary')
  const observed: boolean[] = []
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init)
    if (req.url.endsWith('/key')) {
      if (remaining === 'offline') throw new Error('offline')
      return Response.json({ data: { limit_remaining: remaining } })
    }
    observed.push(req.headers.get('authorization') === 'Bearer secondary')
    return Response.json({ error: { message: 'mock refusal' } }, { status: 401 })
  })
  const ctx = await setup({
    apiKeyEnv: 'FIXTURE_LIMIT_KEY', fallbackAccount: id,
    accounts: { [id]: { method: 'api-key', displayName: 'Secondary' } },
  })
  try {
    const { assemble } = await import('./assemble.ts')
    await assemble(ctx, { provider: 'openrouter', model: 'openai/gpt-4o', messages: [] })
    expect(observed).toEqual([remaining === 0])
  } finally {
    await ctx.fiber.dispose()
  }
})

it('refuses malformed Z.ai quota replies and leaves unknown plan labels generic', async () => {
  vi.stubEnv('ZAI_API_KEY', 'fixture-key')
  const request = vi.fn()
    .mockResolvedValueOnce(Response.json({ success: false }))
    .mockResolvedValueOnce(Response.json({
      success: true, data: { level: 'Pro', limits: [{ type: 'CREDIT_LIMIT', unit: 1, number: 1, percentage: 10 }] },
    }))
    .mockResolvedValueOnce(Response.json({
      success: true, data: { level: 'custom', limits: [{ type: 'CREDIT_LIMIT', unit: 3, number: 5, percentage: 10 }] },
    }))
  vi.stubGlobal('fetch', request)
  const ctx = new Context()
  try {
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(LlmPiAi, { providers: { zai: { apiKeyEnv: 'ZAI_API_KEY' } } })
    for (let index = 0; index < 2; index++) {
      await expect(ctx.modelLimitsController.remaining('zai', new AbortController().signal))
        .rejects.toMatchObject({ code: 'gateway/internal' })
    }
    expect(await ctx.modelLimitsController.remaining('zai', new AbortController().signal)).toEqual({
      remaining: null, plan: 'GLM Coding Plan', windows: [{ label: '5h', usedPercent: 10 }],
    })
  } finally {
    await ctx.fiber.dispose()
  }
})

it('rejects malformed OpenRouter bodies and ignores unknown reset windows', async () => {
  const request = vi.fn()
    .mockResolvedValueOnce(Response.json([]))
    .mockResolvedValueOnce(Response.json({ data: {} }))
    .mockResolvedValueOnce(Response.json({ data: { limit_remaining: 5, limit_reset: 'yearly' } }))
  vi.stubGlobal('fetch', request)
  const ctx = await setup({ apiKeyEnv: 'FIXTURE_LIMIT_KEY' })
  try {
    for (let index = 0; index < 2; index++) {
      await expect(ctx.modelLimitsController.remaining('openrouter', new AbortController().signal))
        .rejects.toMatchObject({ code: 'gateway/internal' })
    }
    expect(await ctx.modelLimitsController.remaining('openrouter', new AbortController().signal))
      .toEqual({ remaining: 5 })
  } finally {
    await ctx.fiber.dispose()
  }
})

it('reports Z.ai rolling credit windows without assuming exhausted credits block generation', async () => {
  vi.stubEnv('ZAI_API_KEY', 'fixture-key')
  const request = vi.fn(async () => Response.json({
    success: true, data: { level: 'Pro', limits: [
      { type: 'CREDIT_LIMIT', unit: 3, number: 5, percentage: 100, remaining: 0, usage: 100 },
      { type: 'CREDIT_LIMIT', unit: 6, number: 1, percentage: 25, nextResetTime: 1_810_000_000_000 },
      { type: 'TIME_LIMIT', percentage: 100 }, { type: 'TOKENS_LIMIT', unit: 3, number: 5, percentage: 101 },
    ] },
  }))
  vi.stubGlobal('fetch', request)
  const ctx = new Context()
  try {
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(LlmPiAi, { providers: { zai: { apiKeyEnv: 'ZAI_API_KEY' } } })
    expect(request).not.toHaveBeenCalled()
    expect(await ctx.modelLimitsController.remaining('zai', new AbortController().signal)).toEqual({
      remaining: null, plan: 'GLM Coding Plan Pro', windows: [
        { label: '5h', usedPercent: 100, remaining: 0, limit: 100 },
        { label: '7d', usedPercent: 25, resetsAt: 1_810_000_000_000 },
      ],
    })
    expect(request).toHaveBeenCalledWith('https://api.z.ai/api/monitor/usage/quota/limit', expect.objectContaining({
      method: 'GET', redirect: 'error', headers: { ...attributionHeaders(), authorization: 'fixture-key' },
    }))
  } finally {
    await ctx.fiber.dispose()
  }
})

it.each(['https://api.z.ai/api/paas/v4', 'https://proxy.invalid'])('keeps Coding Plan requests off %s', async (baseURL) => {
  const request = vi.fn()
  vi.stubGlobal('fetch', request)
  vi.stubEnv('ZAI_API_KEY', 'fixture-key')
  const ctx = new Context()
  try {
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(LlmPiAi, { providers: { zai: { apiKeyEnv: 'ZAI_API_KEY', baseURL } } })
    await expect(ctx.modelLimitsController.remaining('zai', new AbortController().signal))
      .rejects.toMatchObject({ code: 'gateway/bad-request' })
    expect(request).not.toHaveBeenCalled()
  } finally {
    await ctx.fiber.dispose()
  }
})
