/** Host operation callbacks bind directly to the Remote namespaces the plugin injects. */
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'
import { createModelsOperations } from '../src/client/operations.ts'

describe('createModelsOperations', () => {
  it('binds key-limit and OAuth reads to their Remote namespaces', async () => {
    const remaining = vi.fn()
      .mockResolvedValueOnce({ ok: true, value: { remaining: 12, limit: 20 } })
      .mockResolvedValueOnce({ ok: false, error: { message: 'offline' } })
    const status = vi.fn(async () => ({ ok: true, value: 'signed-in' }))
    const login = vi.fn(() => ({ dispose: vi.fn(), end: vi.fn(), send: vi.fn(), async *[Symbol.asyncIterator]() {} }))
    const signOut = vi.fn(async () => ({ ok: true, value: undefined }))
    const ctx = Object.assign(new Context(), {
      remote: { modelLimits: { remaining }, modelOAuth: { status, login, signOut } },
    })
    const operations = createModelsOperations(ctx, key => key)

    await expect(operations.readKeyLimit!('openrouter')).resolves.toEqual({ remaining: 12, limit: 20 })
    await expect(operations.readKeyLimit!('openrouter')).resolves.toBeUndefined()
    expect(remaining).toHaveBeenCalledTimes(2)
    expect(remaining).toHaveBeenNthCalledWith(1, 'openrouter')

    const signal = new AbortController().signal
    await expect(operations.oauth!.status('openai')).resolves.toEqual({ ok: true, value: 'signed-in' })
    expect(status).toHaveBeenCalledExactlyOnceWith('openai')
    const stream = operations.oauth!.login('openai', signal)
    expect(login).toHaveBeenCalledExactlyOnceWith('openai', signal)
    expect(typeof stream.dispose).toBe('function')
    await expect(operations.oauth!.signOut('openai')).resolves.toEqual({ ok: true, value: undefined })
    expect(signOut).toHaveBeenCalledExactlyOnceWith('openai')
  })
})
