/** Direct adapter coverage for key limits and account fallback selection. */
import { afterEach, expect, it, vi } from 'vitest'
import type { GenerateOptions, StreamChunk } from '@ocean/ocean-llm'
import { PiAiAdapter } from '@ocean/ocean-llm-pi-ai'
import { resolveProfiles } from '../src/config.ts'
import { memoryAuth } from './auth-double.ts'

const ACCOUNT = 'a'.repeat(32)
const signal = new AbortController().signal

afterEach(() => {
  vi.unstubAllGlobals()
})

function openRouterFallback() {
  return resolveProfiles({
    openrouter: {
      apiKeyEnv: 'PRIMARY_KEY',
      fallbackAccount: ACCOUNT,
      accounts: { [ACCOUNT]: { displayName: 'Backup', method: 'api-key' } },
    },
  })
}

async function collect(stream: AsyncIterable<StreamChunk>): Promise<StreamChunk[]> {
  const chunks: StreamChunk[] = []
  for await (const chunk of stream) chunks.push(chunk)
  return chunks
}

function streamOptions(overrides: Partial<GenerateOptions> = {}): GenerateOptions {
  return { provider: 'openrouter', model: '~deepseek/deepseek-flash-latest', messages: [], ...overrides }
}

it('returns no key limit for an unowned route or absent grants', async () => {
  const unknown = new PiAiAdapter({
    profiles: () => resolveProfiles({}),
    resolveApiKey: () => Promise.resolve('unused'),
    auth: memoryAuth(),
  })
  await expect(unknown.remainingKeyCredits('missing', signal)).resolves.toBeUndefined()

  const codex = new PiAiAdapter({
    profiles: () => resolveProfiles({ 'openai-codex': {} }),
    resolveApiKey: () => Promise.resolve('unused'),
    auth: memoryAuth(),
  })
  await expect(codex.remainingKeyCredits('openai-codex', signal)).resolves.toBeUndefined()

  const zai = new PiAiAdapter({
    profiles: () => resolveProfiles({ zai: {} }),
    resolveApiKey: () => Promise.resolve('unused'),
    auth: memoryAuth(),
  })
  await expect(zai.remainingKeyCredits('zai', signal)).resolves.toBeUndefined()
})

it('leaves an aborted fallback request on the primary account', async () => {
  const profiles = openRouterFallback()
  const fetch = vi.fn()
  vi.stubGlobal('fetch', fetch)
  const adapter = new PiAiAdapter({
    profiles: () => profiles,
    resolveApiKey: () => Promise.resolve('primary'),
    auth: memoryAuth(),
  })
  const chunks = await collect(adapter.stream(streamOptions({ signal: AbortSignal.abort() })))
  expect(chunks.at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'aborted' } })
  expect(fetch).not.toHaveBeenCalled()
})

it('skips account fallback for a free OpenRouter model', async () => {
  const profiles = openRouterFallback()
  const requests: Request[] = []
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    requests.push(new Request(input, init))
    return new Response(JSON.stringify({ error: { message: 'mock refusal' } }), {
      status: 401, headers: { 'content-type': 'application/json' },
    })
  })
  const adapter = new PiAiAdapter({
    profiles: () => profiles,
    resolveApiKey: () => Promise.resolve('primary'),
    auth: memoryAuth(),
  })
  await collect(adapter.stream(streamOptions({ model: 'auto' })))
  expect(requests.map(request => request.url)).toEqual(['https://openrouter.ai/api/v1/chat/completions'])
  expect(requests[0]?.headers.get('authorization')).toBe('Bearer primary')
})

it('switches to the fallback key after confirmed exhaustion with static auth', async () => {
  const profiles = openRouterFallback()
  const requests: Request[] = []
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init)
    requests.push(request)
    if (request.url.endsWith('/key')) return Response.json({ data: { limit_remaining: 0 } })
    return new Response(JSON.stringify({ error: { message: 'mock refusal' } }), {
      status: 401, headers: { 'content-type': 'application/json' },
    })
  })
  const adapter = new PiAiAdapter({
    profiles: () => profiles,
    resolveApiKey: (_provider, profile) => Promise.resolve(
      profile.apiKeyEnv === 'PRIMARY_KEY' ? 'primary' : 'secondary',
    ),
    auth: memoryAuth(),
  })
  await collect(adapter.stream(streamOptions()))
  expect(requests.map(request => new URL(request.url).pathname)).toEqual(['/api/v1/key', '/api/v1/chat/completions'])
  expect(requests[1]?.headers.get('authorization')).toBe('Bearer secondary')
})

it('keeps the primary account when a fallback key is not resolved', async () => {
  const base = openRouterFallback().get('openrouter')!
  const profile = { ...base }
  delete profile.fallbackKey
  const profiles = new Map([['openrouter', profile]])
  const requests: Request[] = []
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init)
    requests.push(request)
    if (request.url.endsWith('/key')) return Response.json({ data: { limit_remaining: 0 } })
    return new Response(JSON.stringify({ error: { message: 'mock refusal' } }), {
      status: 401, headers: { 'content-type': 'application/json' },
    })
  })
  const adapter = new PiAiAdapter({
    profiles: () => profiles,
    resolveApiKey: () => Promise.resolve('primary'),
    auth: memoryAuth(),
  })
  await collect(adapter.stream(streamOptions()))
  expect(requests[1]?.headers.get('authorization')).toBe('Bearer primary')
})
