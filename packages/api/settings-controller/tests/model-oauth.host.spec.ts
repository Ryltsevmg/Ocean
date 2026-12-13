import { Context } from '@deepseek-ai/cordis'
import AuthorizationService, { type AuthorizationFlow } from '@ocean/ocean-authorization'
import { credentialKey } from '@ocean/ocean-credentials'
import { expect, it } from 'vitest'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import SettingsController from '../src/index.ts'
import { signIn } from '../src/model-oauth.ts'

const key = credentialKey('llm-pi-ai', 'example')

async function collect<T>(stream: AsyncIterable<T>): Promise<T[]> {
  const values: T[] = []
  for await (const value of stream) values.push(value)
  return values
}

async function harness(run: AuthorizationFlow['run']): Promise<Context> {
  const ctx = new Context()
  await ctx.plugin(MemoryCredentials)
  await ctx.plugin(AuthorizationService)
  await ctx.plugin(SettingsController)
  ctx.authorization.registerFlow({ key, label: 'Example', methods: [{ id: 'oauth', label: 'OAuth' }], run })
  return ctx
}

it('keeps prompts on one stream and exposes only the resulting sign-in status', async () => {
  const ctx = await harness(async (session) => {
    session.notify({ message: 'Continue', url: 'https://example.test', code: 'ABC' })
    const answer = await session.prompt({ kind: 'text', message: 'Paste code' })
    await session.commit({ kind: 'grant', payload: { answer } })
  })
  const api = ctx.modelOAuthController
  expect(await api.status('missing')).toBe('unavailable')
  expect(await api.status('example')).toBe('signed-out')
  async function* input() { yield { id: 1, value: 'sample' } }
  const stream = signIn(ctx.authorization, key, input(), new AbortController().signal)
  expect(await collect(stream)).toEqual([
    { kind: 'notice', message: 'Continue', url: 'https://example.test', code: 'ABC' },
    { kind: 'text', id: 1, message: 'Paste code' },
    { kind: 'authorized' },
  ])
  expect(await api.status('example')).toBe('signed-in')
  await api.signOut('example')
  expect(await ctx.credentials.readRecord(key)).toBeUndefined()
})

it('redacts provider errors and refuses to delete a different credential kind', async () => {
  const ctx = await harness(async () => { throw new Error('confidential') })
  async function* input() {}
  expect(await collect(signIn(ctx.authorization, key, input(), new AbortController().signal)))
    .toEqual([{ kind: 'failed' }])
  await ctx.credentials.modifyRecord(key, async () => ({ kind: 'api-key', key: 'sample' }))
  expect(await ctx.modelOAuthController.status('example')).toBe('unavailable')
  await expect(ctx.modelOAuthController.signOut('example')).rejects.toThrow()
  expect((await ctx.credentials.describeRecord(key)).kind).toBe('api-key')
})

it('cancels the private sign-in when the browser leaves during a prompt', async () => {
  const ctx = await harness(async (session) => {
    await session.prompt({ kind: 'select', message: 'Choose', options: [{ id: 'one', label: 'First' }] })
  })
  const controller = new AbortController()
  const pending = Promise.withResolvers<string>()
  async function* input() { yield { id: 1, value: await pending.promise } }
  const stream = signIn(ctx.authorization, key, input(), controller.signal)
  expect((await stream.next()).value).toMatchObject({ kind: 'select', id: 1 })
  controller.abort()
  expect(await collect(stream)).toContainEqual({ kind: 'cancelled' })
  pending.resolve('one')
  expect(await ctx.modelOAuthController.status('example')).toBe('signed-out')
  expect(ctx.authorization.describe(key)?.inFlight).toBe(false)
})

it('addresses only registered named grants and leaves the primary grant intact', async () => {
  const ctx = await harness(async () => {})
  const target = { provider: 'example', account: '0123456789abcdef0123456789abcdef' }
  const slot = credentialKey('llm-pi-ai-account-' + target.account, target.provider)
  const api = ctx.modelOAuthController
  try {
    expect(await api.status(target)).toBe('unavailable')
    expect(await api.status({ ...target, account: 'bad/path' })).toBe('unavailable')
    ctx.authorization.registerFlow({ key: slot, label: 'Work', methods: [{ id: 'oauth', label: 'OAuth' }], run: async () => {} })
    for (const id of [key, slot]) await ctx.credentials.modifyRecord(id, async () => ({ kind: 'grant', payload: {} }))
    expect(await api.status(target)).toBe('signed-in')
    await api.signOut(target)
    expect(await api.status(target)).toBe('signed-out')
    expect(await api.status('example')).toBe('signed-in')
  } finally {
    await ctx.fiber.dispose()
  }
})

it('allows sign-out of legacy Anthropic grants without offering login', async () => {
  const ctx = await harness(async () => {})
  const api = ctx.modelOAuthController
  const account = '0123456789abcdef0123456789abcdef'
  const primary = credentialKey('llm-pi-ai', 'anthropic')
  ctx.authorization.registerFlow({ key: primary, label: 'Anthropic', methods: [{ id: 'api-key', label: 'Key' }], run: async () => {} })
  try {
    for (const target of ['anthropic', { provider: 'anthropic', account }]) {
      const slot = typeof target === 'string' ? primary : credentialKey('llm-pi-ai-account-' + account, 'anthropic')
      await ctx.credentials.modifyRecord(slot, async () => ({ kind: 'grant', payload: {} }))
      expect(await api.status(target)).toBe('signed-in')
      await api.signOut(target)
      expect(await api.status(target)).toBe('signed-out')
      expect(() => api.login(target, new AbortController().signal)).toThrow(/unavailable/)
    }
  } finally {
    await ctx.fiber.dispose()
  }
})
