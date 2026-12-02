/** Holds the commit lock of the isolated Schedule unit for this replay. */
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

export const inject = ['schedule']

/**
 * @param {import('@deepseek-ai/cordis').Context} ctx - Scenario services.
 * @param {{ root: string }} config - JSON directory of the isolated SDK profile.
 */
export function apply(ctx, config) {
  return ctx.effect(async () => {
    const lockDirectory = join(config.root, 'schedule.json.lock')
    await mkdir(lockDirectory, { recursive: true, mode: 0o700 })
    const db = new DatabaseSync(join(lockDirectory, 'owner'))
    try {
      db.exec('BEGIN EXCLUSIVE')
    } catch (error) {
      db.close()
      throw error
    }
    return () => db.close()
  })
}
