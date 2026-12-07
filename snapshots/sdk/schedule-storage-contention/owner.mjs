/** A second backend holds the Schedule unit in the isolated SDK storage directory. */
export const inject = ['loader', 'schedule']

/**
 * The Loader awaits the promise returned from `apply` as part of its lifecycle work, and the
 * SDK answers `initialize` only after that settlement, so the lock is held before the first
 * Schedule write. The body of `ctx.effect` is not part of that settlement.
 * @param {import('@deepseek-ai/cordis').Context} ctx - Scenario services.
 * @param {{ root: string }} config - JSON storage directory shared with the SDK.
 * @returns A disposer that closes the owning backend.
 */
export async function apply(ctx, config) {
  const { JsonStorageBackend } = await ctx.loader.import('@ocean/ocean-storage-json')
  const { descriptorOf } = await ctx.loader.import('@ocean/ocean-storage-domain')
  const { scheduleDomain } = await ctx.loader.import('@ocean/ocean-schedule')
  const owner = new JsonStorageBackend(config.root)
  await owner.kv.openExclusive(descriptorOf(scheduleDomain))
  return () => owner.close()
}
