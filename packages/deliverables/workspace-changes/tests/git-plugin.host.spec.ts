/** The shipped `git` provider: `ctx.git` over the Host git executable, its absence, and its load-time bounds. */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { SessionId } from '@ocean/ocean-session'
import LocalSubprocessRuntime from '@ocean/ocean-subprocess-local'
import * as GitPlugin from '../src/startup.ts'
import { git } from './support.ts'

const cleanups: Array<() => Promise<unknown>> = []
afterEach(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup()
  cleanups.length = 0
  vi.restoreAllMocks()
})

async function boot(config: Partial<GitPlugin.Config> = {}) {
  const ctx = new Context()
  cleanups.push(() => ctx.fiber.dispose())
  await ctx.plugin(LocalSubprocessRuntime)
  const fiber = await ctx.plugin(GitPlugin, config as GitPlugin.Config)
  return { ctx, fiber }
}

const signal = new AbortController().signal

describe('git provider', () => {
  it('serves the repository through ctx.git until the plugin is disposed', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'ocean-git-plugin-'))
    cleanups.push(() => rm(cwd, { recursive: true, force: true }))
    git(cwd, 'init', '-q', '-b', 'main')
    git(cwd, 'config', 'user.email', 't@example.com'); git(cwd, 'config', 'user.name', 't'); git(cwd, 'config', 'commit.gpgsign', 'false')
    const { ctx, fiber } = await boot()
    await writeFile(join(cwd, 'a.txt'), 'one\n')
    expect(await ctx.git.status(cwd, signal)).toEqual([{ index: '?', worktree: '?', path: 'a.txt' }])
    await ctx.git.stage(cwd, ['a.txt'], signal)
    expect(await ctx.git.commit(cwd, 'init', signal)).toContain('init')
    expect(await ctx.git.worktrees(cwd, signal)).toMatchObject([{ branch: 'refs/heads/main', bare: false }])
    expect(await ctx.git.hooksInfo(cwd, signal)).toEqual({ path: join('.git', 'hooks') })
    await ctx.git.push(cwd, { approved: true }, signal).catch(() => undefined)
    await fiber.dispose()
    expect(ctx.get('git')).toBeUndefined()
  })

  it('reports git as unavailable when the Host cannot resolve the executable', async () => {
    const { ctx } = await boot()
    vi.spyOn(ctx.subprocess, 'resolveExecutable').mockRejectedValue(new Error('git: not found'))
    await expect(ctx.git.status('/repo', signal)).rejects.toThrow('git is unavailable')
  })

  it('refuses a sandbox scope while no sandbox capability is mounted', async () => {
    const { ctx } = await boot()
    const scope = { sessionId: SessionId('scoped'), workspaceRoot: '/repo' }
    await expect(ctx.git.updateRef('/repo', 'refs/heads/task', 'a'.repeat(40), 'b'.repeat(40), signal, scope))
      .rejects.toThrow('requires the sandbox capability')
  })

  it('rejects non-positive command bounds at load', async () => {
    const ctx = new Context()
    cleanups.push(() => ctx.fiber.dispose())
    await ctx.plugin(LocalSubprocessRuntime)
    await expect(ctx.plugin(GitPlugin, { timeoutMs: 0 } as GitPlugin.Config)).rejects.toThrow('positive integer timeoutMs')
    await expect(ctx.plugin(GitPlugin, { outputMaxBytes: 1.5 } as GitPlugin.Config)).rejects.toThrow('positive integer outputMaxBytes')
  })
})
