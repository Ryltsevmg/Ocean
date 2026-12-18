/** Host provider for the bounded `ctx.git` capability. */
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type {} from '@ocean/ocean-sandbox'
import type {} from '@ocean/ocean-subprocess'
import { GitFacade } from './git-facade.ts'
import { GitRunner } from './git.ts'
import { resolveGit } from './provider.ts'

/** Stable Loader identity. */
export const name = 'git'

/** Services used to resolve and run the git executable. */
export const inject = ['subprocess']

/** Command bounds for the shared Git capability. */
export interface Config {
  /** Milliseconds one git command may run before it is cancelled. */
  timeoutMs: number
  /** Bytes of git stdout retained per command. */
  outputMaxBytes: number
}

/** Schemastery validation for {@link Config}. */
export const Config: z<Config> = z.object({
  timeoutMs: z.number().default(30_000),
  outputMaxBytes: z.number().default(8 * 1024 * 1024),
})

/**
 * Provide `ctx.git` over the resolved Host executable with bounded output and an optional sandbox.
 * @param ctx - Host context with subprocess and optional sandbox services.
 * @param config - validated command bounds.
 */
export function apply(ctx: Context, config: Config): void {
  for (const [field, value] of [['timeoutMs', config.timeoutMs], ['outputMaxBytes', config.outputMaxBytes]] as const) {
    if (!Number.isSafeInteger(value) || value < 1) throw new Error(`git requires a positive integer ${field}`)
  }
  const lifetime = new AbortController()
  const subprocess = ctx.subprocess
  const sandbox = ctx.get('sandbox')
  let runner: Promise<GitRunner | null> | undefined
  const gitRunner = (): Promise<GitRunner | null> => {
    runner ??= resolveGit(ctx, lifetime.signal).then((executable) => {
      if (executable === null) return null
      return new GitRunner(subprocess, executable, config, sandbox)
    })
    return runner
  }
  ctx.provide('git', new GitFacade(gitRunner))
  ctx.effect(() => async () => {
    lifetime.abort()
    await runner
  })
}
