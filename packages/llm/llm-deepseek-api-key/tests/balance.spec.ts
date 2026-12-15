/** DeepSeek balance access stays tied to the official saved API-key endpoint. */
import { Context } from '@deepseek-ai/cordis'
import LlmRuntime, { attributionHeaders, createUserMessage } from '@ocean/ocean-llm'
import { afterEach, expect, it, vi } from 'vitest'
import * as ApiKey from '../src/index.ts'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

async function setup(baseURL?: string) {
  vi.stubEnv('DEEPSEEK_API_KEY', 'fixture-key')
  vi.stubEnv('DEEPSEEK_BASE_URL', undefined)
  const ctx = new Context()
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(ApiKey, baseURL ? { baseURL } : {})
  return ctx
}

it('checks funds on demand, keeping currencies separate and respecting reported availability', async () => {
  const request = vi.fn(async () => Response.json({
    is_available: false, balance_infos: [
      { currency: 'CNY', total_balance: '-0.02' }, { currency: 'USD', total_balance: '0.00' },
      { currency: 'private', total_balance: '10' }, { currency: 'USD', total_balance: '1e10' },
    ],
  }))
  vi.stubGlobal('fetch', request)
  const ctx = await setup()
  try {
    expect(request).not.toHaveBeenCalled()
    expect(await ctx.modelLimitsController.remaining('deepseek-official', new AbortController().signal)).toEqual({
      remaining: null, exhausted: true, balances: [{ currency: 'CNY', amount: -0.02 }, { currency: 'USD', amount: 0 }],
    })
    expect(request).toHaveBeenCalledWith('https://api.deepseek.com/user/balance', expect.objectContaining({
      method: 'GET', redirect: 'error', headers: { ...attributionHeaders(), authorization: 'Bearer fixture-key' },
    }))
  } finally {
    await ctx.fiber.dispose()
  }
})

it('bounds balance reads by the stream idle timeout when a customized catalog has no listing', async () => {
  const request = vi.fn(async () => Response.json({
    is_available: true, balance_infos: [{ currency: 'USD', total_balance: '5' }],
  }))
  vi.stubEnv('DEEPSEEK_API_KEY', 'fixture-key')
  vi.stubEnv('DEEPSEEK_BASE_URL', undefined)
  vi.stubGlobal('fetch', request)
  const ctx = new Context()
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(ApiKey, { models: [{ id: 'custom' }], streamIdleTimeoutMs: 1_234 })
  try {
    expect(await ctx.modelLimitsController.remaining('deepseek-official', new AbortController().signal)).toEqual({
      remaining: null, exhausted: false, balances: [{ currency: 'USD', amount: 5 }],
    })
    expect(request).toHaveBeenCalledOnce()
  } finally {
    await ctx.fiber.dispose()
  }
})

it('resolves the saved API key into request auth headers', async () => {
  const request = vi.fn(async () => new Response('denied', { status: 401 }))
  vi.stubGlobal('fetch', request)
  const ctx = await setup()
  try {
    const stream = ctx.llm.stream({
      provider: 'deepseek-official', model: 'deepseek-flash',
      messages: [createUserMessage({ content: [{ type: 'text', text: 'hello' }], source: { kind: 'user' } })],
      signal: new AbortController().signal,
    })
    try {
      for await (const _chunk of stream) { /* the stub rejects the body; auth runs before transport */ }
    } catch {
      // The saved key still resolves into the request headers before the stub response fails.
    }
    expect(request).toHaveBeenCalledWith(expect.stringContaining('api.deepseek.com'), expect.objectContaining({
      headers: expect.objectContaining({ 'x-api-key': 'fixture-key' }) as object,
    }))
  } finally {
    await ctx.fiber.dispose()
  }
})

it('rejects a proxy before reading account funds', async () => {
  const request = vi.fn()
  vi.stubGlobal('fetch', request)
  const ctx = await setup('https://proxy.invalid/anthropic')
  try {
    await expect(ctx.modelLimitsController.remaining('deepseek-official', new AbortController().signal))
      .rejects.toMatchObject({ code: 'gateway/bad-request' })
    expect(request).not.toHaveBeenCalled()
  } finally {
    await ctx.fiber.dispose()
  }
})

it('refuses malformed balances and never relays upstream errors', async () => {
  vi.stubGlobal('fetch', vi.fn()
    .mockResolvedValueOnce(new Response('private', { status: 401 }))
    .mockResolvedValueOnce(Response.json({ is_available: true, balance_infos: [] }))
    .mockResolvedValueOnce(Response.json({})))
  const ctx = await setup()
  try {
    for (let index = 0; index < 3; index++) {
      await expect(ctx.modelLimitsController.remaining('deepseek-official', new AbortController().signal))
        .rejects.toMatchObject({ code: 'gateway/internal', message: 'Could not read the API key limit' })
    }
  } finally {
    await ctx.fiber.dispose()
  }
})
