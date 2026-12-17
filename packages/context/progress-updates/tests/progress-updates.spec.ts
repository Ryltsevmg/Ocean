import { Context } from '@deepseek-ai/cordis'
import SystemPrompt from '@ocean/ocean-system-prompt'
import * as ProgressUpdates from '@ocean/ocean-progress-updates'
import { expect, it } from 'vitest'

it('adds progress guidance while the plugin is mounted', async () => {
  const ctx = new Context()
  try {
    await ctx.plugin(SystemPrompt)
    const sections = async () => (await ctx.systemPrompt.assemble()).sections
    const initial = await sections()
    const plugin = await ctx.plugin(ProgressUpdates)
    expect((await sections()).find(section => section.name === 'behavior:progress-updates')?.text)
      .toBe("Send the user a 1–2 sentence update before starting and at natural checkpoints so they can follow along. Say what you just found or finished, and what you're doing next.")
    await plugin.dispose()
    expect(await sections()).toEqual(initial)
  } finally {
    await ctx.fiber.dispose()
  }
})
