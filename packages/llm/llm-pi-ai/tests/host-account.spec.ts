/** Host cloud accounts resolve through pi-ai's ambient context without a stored key. */
import { Context } from '@deepseek-ai/cordis'
import LlmRuntime from '@ocean/ocean-llm'
import * as LlmPiAi from '@ocean/ocean-llm-pi-ai'
import { createLaunchEnvironmentSnapshot, OCEAN_LAUNCH_ENVIRONMENT_KEY } from '@ocean/ocean-launch-environment'
import { expect, it } from 'vitest'

it('resolves a Host cloud account from the launch environment without a stored key', async () => {
  const account = '0123456789abcdef0123456789abcdef'
  const ctx = new Context()
  ctx.provide(OCEAN_LAUNCH_ENVIRONMENT_KEY, createLaunchEnvironmentSnapshot([
    { source: 'process', values: { AWS_PROFILE: 'work' } },
  ]))
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(LlmPiAi, {
    providers: {
      'amazon-bedrock': {
        accounts: { [account]: { displayName: 'Host', method: 'host' } },
        activeAccount: account,
      },
    },
  })
  try {
    const models = await ctx.llm.listModels('amazon-bedrock')
    expect(models.length).toBeGreaterThan(0)
  } finally {
    await ctx.fiber.dispose()
  }
})
