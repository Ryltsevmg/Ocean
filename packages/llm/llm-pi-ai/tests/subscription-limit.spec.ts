/** Quota reads use only stored Ocean grants on the selected official route. */
import { Context } from '@deepseek-ai/cordis'
import LlmRuntime from '@ocean/ocean-llm'
import * as Pi from '@ocean/ocean-llm-pi-ai'
import { afterEach, expect, it, vi } from 'vitest'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import { recordKeyFor } from '../src/auth.ts'

const id = '0123456789abcdef0123456789abcdef'
const signal = new AbortController().signal
const grant = { type: 'oauth', access: 'fixture', refresh: 'github-fixture', expires: 9e12, accountId: 'workspace' }
afterEach(() => { vi.unstubAllGlobals() })

async function setup(
  provider: string, profile: Pi.PiAiProviderProfile = {},
  payload: typeof grant | Omit<typeof grant, 'accountId'> = grant,
) {
  const ctx = new Context()
  await ctx.plugin(MemoryCredentials)
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(Pi, { providers: { [provider]: profile } })
  await ctx.credentials.modifyRecord(recordKeyFor(provider, profile.activeAccount), async () => ({ kind: 'grant', payload }))
  return ctx
}

it('reports only Codex generation windows for the selected ChatGPT workspace', async () => {
  const provider = 'openai-codex'
  const ctx = await setup(provider, { accounts: { [id]: { method: 'oauth', displayName: 'Work' } }, activeAccount: id })
  const body = {
    plan_type: 'pro', rate_limit: {
      allowed: false, limit_reached: true,
      primary_window: { limit_window_seconds: 18000, used_percent: 100, reset_at: 2000000000 },
      secondary_window: { limit_window_seconds: 604800, used_percent: 15 },
    }, code_review_rate_limit: { limit_reached: true },
  }
  const request = vi.fn().mockResolvedValueOnce(Response.json(body)).mockResolvedValueOnce(Response.json({
    ...body, credits: { has_credits: true },
  }))
  vi.stubGlobal('fetch', request)
  try {
    expect(await ctx.modelLimitsController.remaining(provider, signal)).toEqual({
      plan: 'pro', remaining: null, exhausted: true, windows: [
        { label: '5h', usedPercent: 100, resetsAt: 2000000000000 }, { label: '7d', usedPercent: 15 },
      ],
    })
    expect(request).toHaveBeenCalledWith('https://chatgpt.com/backend-api/wham/usage', expect.objectContaining({
      redirect: 'error', headers: { authorization: 'Bearer fixture', 'ChatGPT-Account-Id': 'workspace' },
    }))
    expect((await ctx.modelLimitsController.remaining(provider, signal)).exhausted).not.toBe(true)
  } finally {
    await ctx.fiber.dispose()
  }
})

it('uses the GitHub OAuth token for public Copilot entitlements and ignores unlimited quotas', async () => {
  const ctx = await setup('github-copilot')
  const request = vi.fn(async () => Response.json({
    copilot_plan: 'individual', quota_reset_date: '2030-01-01', quota_snapshots: {
      premium_interactions: { entitlement: '300', quota_remaining: 60, percent_remaining: 20 },
      chat: { unlimited: true, percent_remaining: 100 },
    },
  }))
  vi.stubGlobal('fetch', request)
  try {
    expect(await ctx.modelLimitsController.remaining('github-copilot', signal)).toEqual({
      plan: 'individual', remaining: null, windows: [{
        label: 'premium_interactions', usedPercent: 80, limit: 300, remaining: 60, resetsAt: Date.parse('2030-01-01'),
      }],
    })
    expect(request).toHaveBeenCalledWith('https://api.github.com/copilot_internal/user', expect.objectContaining({
      redirect: 'error', headers: expect.objectContaining({ authorization: 'Bearer github-fixture' }) as object,
    }))
  } finally {
    await ctx.fiber.dispose()
  }
})

it('does not send Enterprise credentials to github.com', async () => {
  const payload = { ...grant, enterpriseUrl: 'company.ghe.com' }
  const ctx = await setup('github-copilot', {}, payload)
  const request = vi.fn()
  vi.stubGlobal('fetch', request)
  try {
    await expect(ctx.modelLimitsController.remaining('github-copilot', signal)).rejects.toMatchObject({ code: 'gateway/bad-request' })
    expect(request).not.toHaveBeenCalled()
  } finally {
    await ctx.fiber.dispose()
  }
})

it('does not use a subscription when an API key or a custom endpoint is configured', async () => {
  const request = vi.fn()
  vi.stubGlobal('fetch', request)
  for (const profile of [{ apiKeyEnv: 'PRIMARY_KEY' }, { baseURL: 'https://custom.example' }]) {
    const ctx = await setup('github-copilot', profile)
    try {
      await expect(ctx.modelLimitsController.remaining('github-copilot', signal)).rejects.toMatchObject({ code: 'gateway/bad-request' })
      expect(request).not.toHaveBeenCalled()
    } finally {
      await ctx.fiber.dispose()
    }
  }
})

it('never infers exhaustion from rounded percentages, review limits or malformed responses', async () => {
  const ctx = await setup('openai-codex')
  const request = vi.fn()
    .mockResolvedValueOnce(Response.json({
      rate_limit: { primary_window: { limit_window_seconds: 900, used_percent: 100 } },
      code_review_rate_limit: { allowed: false, limit_reached: true },
    }))
    .mockResolvedValueOnce(Response.json({
      rate_limit: { primary_window: { limit_window_seconds: 900, used_percent: -5 } },
    }))
    .mockResolvedValueOnce(new Response('private', { status: 403 }))
  vi.stubGlobal('fetch', request)
  try {
    expect(await ctx.modelLimitsController.remaining('openai-codex', signal)).toEqual({
      remaining: null, windows: [{ label: '15m', usedPercent: 100 }],
    })
    await expect(ctx.modelLimitsController.remaining('openai-codex', signal)).rejects.toMatchObject({ code: 'gateway/bad-request' })
    await expect(ctx.modelLimitsController.remaining('openai-codex', signal)).rejects.toMatchObject({ code: 'gateway/internal' })
  } finally {
    await ctx.fiber.dispose()
  }
})

it('handles second-granularity and unusable Codex windows and non-object replies', async () => {
  const ctx = await setup('openai-codex')
  const request = vi.fn()
    .mockResolvedValueOnce(Response.json({
      rate_limit: { primary_window: { limit_window_seconds: 45, used_percent: 10 } },
    }))
    .mockResolvedValueOnce(Response.json({
      rate_limit: { primary_window: { limit_window_seconds: 0, used_percent: 10 } },
    }))
    .mockResolvedValueOnce(Response.json({ plan_type: 'pro' }))
    .mockResolvedValueOnce(Response.json([]))
  vi.stubGlobal('fetch', request)
  try {
    expect(await ctx.modelLimitsController.remaining('openai-codex', signal)).toEqual({
      remaining: null, windows: [{ label: '45s', usedPercent: 10 }],
    })
    for (let index = 0; index < 3; index++) {
      await expect(ctx.modelLimitsController.remaining('openai-codex', signal))
        .rejects.toMatchObject({ code: 'gateway/bad-request' })
    }
  } finally {
    await ctx.fiber.dispose()
  }
})

it.each([
  { credits: { has_credits: false, unlimited: false, balance: '0' }, exhausted: true },
  { credits: { has_credits: false, unlimited: false, balance: '5' }, exhausted: undefined },
  { credits: { has_credits: false, unlimited: true }, exhausted: undefined },
  { credits: { has_credits: false }, exhausted: true },
])('treats Codex credits $credits as exhausted=$exhausted', async ({ credits, exhausted }) => {
  const ctx = await setup('openai-codex')
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({
    plan_type: 'pro',
    rate_limit: {
      allowed: false, limit_reached: true,
      primary_window: { limit_window_seconds: 18000, used_percent: 100 },
    },
    credits,
  })))
  try {
    const limit = await ctx.modelLimitsController.remaining('openai-codex', signal)
    expect(limit.exhausted).toBe(exhausted)
  } finally {
    await ctx.fiber.dispose()
  }
})

it('reads numeric Copilot entitlements and fallback remaining fields', async () => {
  const ctx = await setup('github-copilot')
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({
    copilot_plan: 'business', quota_snapshots: {
      premium_interactions: { entitlement: 300, quota_reset_at: '2030-01-01', percent_remaining: 25 },
      chat: { percent_remaining: 50, remaining: 90 },
      completions: { unlimited: true, percent_remaining: 0 },
    },
  })))
  try {
    expect(await ctx.modelLimitsController.remaining('github-copilot', signal)).toEqual({
      plan: 'business', remaining: null, windows: [
        { label: 'premium_interactions', usedPercent: 75, resetsAt: Date.parse('2030-01-01'), limit: 300 },
        { label: 'chat', usedPercent: 50, remaining: 90 },
      ],
    })
  } finally {
    await ctx.fiber.dispose()
  }
})

it('rejects a Copilot reply without quota snapshots', async () => {
  const ctx = await setup('github-copilot')
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ quota_snapshots: [] })))
  try {
    await expect(ctx.modelLimitsController.remaining('github-copilot', signal))
      .rejects.toMatchObject({ code: 'gateway/bad-request' })
  } finally {
    await ctx.fiber.dispose()
  }
})

it('reports no subscription when no OAuth grant is stored or the Codex workspace is unavailable', async () => {
  const missing = new Context()
  await missing.plugin(MemoryCredentials)
  await missing.plugin(LlmRuntime)
  await missing.plugin(Pi, { providers: { 'openai-codex': {} } })
  const request = vi.fn()
  vi.stubGlobal('fetch', request)
  try {
    await expect(missing.modelLimitsController.remaining('openai-codex', signal))
      .rejects.toMatchObject({ code: 'gateway/bad-request' })
    expect(request).not.toHaveBeenCalled()
  } finally {
    await missing.fiber.dispose()
  }

  const { accountId: _accountId, ...withoutAccount } = grant
  const mismatched = await setup('openai-codex', {}, withoutAccount)
  vi.stubGlobal('fetch', request)
  try {
    await expect(mismatched.modelLimitsController.remaining('openai-codex', signal))
      .rejects.toMatchObject({ code: 'gateway/bad-request' })
    expect(request).not.toHaveBeenCalled()
  } finally {
    await mismatched.fiber.dispose()
  }
})

it('uses the named Codex grant only for requests blocked by the active plan', async () => {
  const provider = 'openai-codex'
  const fixture = (accountId: string) => {
    const payload = Buffer.from(JSON.stringify({ 'https://api.openai.com/auth': { chatgpt_account_id: accountId } })).toString('base64url')
    return { ...grant, accountId, access: `e30.${payload}.fixture` }
  }
  const ctx = await setup(provider, { accounts: { [id]: { method: 'oauth', displayName: 'Work' } }, fallbackAccount: id, transport: 'sse' }, fixture('workspace'))
  await ctx.credentials.modifyRecord(recordKeyFor(provider, id), async () => ({
    kind: 'grant', payload: fixture('other'),
  }))
  const seen: boolean[] = []
  let blocked = true
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init)
    const alternate = req.headers.get('authorization') === `Bearer ${fixture('other').access}`
    if (req.url.endsWith('/usage')) {
      expect(alternate).toBe(false)
      return Response.json({ rate_limit: {
        allowed: !blocked, limit_reached: blocked, primary_window: { limit_window_seconds: 18000, used_percent: 100 },
      } })
    }
    seen.push(alternate)
    return Response.json({ error: { message: 'mock refusal' } }, { status: 401 })
  })
  try {
    const { assemble } = await import('./assemble.ts')
    const model = (await ctx.llm.listModels(provider))[0]?.id
    if (!model) throw new Error('Missing Codex fixture model')
    await assemble(ctx, { provider, model, messages: [] })
    blocked = false
    await assemble(ctx, { provider, model, messages: [] })
    expect(seen).toEqual([true, false])
  } finally {
    await ctx.fiber.dispose()
  }
})
