/** A second backend holds the Schedule unit in the isolated SDK storage directory. */
export const inject = ['loader', 'schedule']

/**
 * @param {import('@deepseek-ai/cordis').Context} ctx - Scenario services.
 * @param {{ root: string }} config - JSON storage directory shared with the SDK.
 */
export function apply(ctx, config) {
  return ctx.effect(async () => {
    const { JsonStorageBackend } = await ctx.loader.import('@ocean/ocean-storage-json')
    const { descriptorOf } = await ctx.loader.import('@ocean/ocean-storage-domain')
    const { scheduleDomain } = await ctx.loader.import('@ocean/ocean-schedule')
    const owner = new JsonStorageBackend(config.root)
    await owner.kv.openExclusive(descriptorOf(scheduleDomain))
    return () => owner.close()
  })
}
