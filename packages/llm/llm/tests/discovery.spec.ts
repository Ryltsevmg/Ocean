import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import LlmRuntime from '@ocean/ocean-llm'

describe('LlmRuntime model discovery', () => {
  it('discards the discovered list after a successful connection check', async () => {
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    let calls = 0
    const dispose = ctx.llm.registerModelDiscovery('fixture', async () => {
      calls++
      return [{ id: 'fixture-model', name: 'Fixture Model' }]
    })
    try {
      await expect(ctx.llm.discoverModels('fixture', { provider: 'fixture', checkConnection: true }))
        .resolves.toEqual([])
      expect(calls).toBe(1)
    } finally {
      dispose()
      await ctx.fiber.dispose()
    }
  })

  it('returns normalized models and drops blank or duplicate ids', async () => {
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    const dispose = ctx.llm.registerModelDiscovery('catalog', async () => [
      { id: 'm1', name: 'Model One', contextWindow: 1000, maxTokens: 100, inputModalities: ['text'],
        supportsTools: true, cost: { input: 1, output: 2 }, reasoningEfforts: { high: 'high' } },
      { id: 'm1' },
      { id: '' },
    ])
    try {
      await expect(ctx.llm.discoverModels('catalog', { provider: 'catalog' })).resolves.toEqual([
        { id: 'm1', name: 'Model One', contextWindow: 1000, maxTokens: 100, inputModalities: ['text'],
          supportsTools: true, cost: { input: 1, output: 2 }, reasoningEfforts: { high: 'high' } },
      ])
    } finally {
      dispose()
      await ctx.fiber.dispose()
    }
  })
})
