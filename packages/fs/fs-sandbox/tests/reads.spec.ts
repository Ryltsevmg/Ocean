/** The model-facing filesystem preserves the Host-private path policy. */

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import SandboxPolicyService from '@ocean/ocean-sandbox-policy'
import SessionProjectionRegistry from '@ocean/ocean-session-projection'
import { SandboxedFileSystem } from '@ocean/ocean-fs-sandbox'

let base: string
let home: string
let workspace: string
let previous: string | undefined
let ctx: Context
let fiber: Awaited<ReturnType<Context['plugin']>>
let fs: SandboxedFileSystem

beforeEach(async () => {
  previous = process.env['OCEAN_HOME']
  base = await mkdtemp(join(tmpdir(), 'ocean-fs-reads-'))
  home = join(base, 'home')
  workspace = join(base, 'workspace')
  await mkdir(home, { recursive: true })
  await mkdir(workspace, { recursive: true })
  process.env['OCEAN_HOME'] = home
  ctx = new Context()
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SandboxPolicyService, { mode: 'workspace-write', workspaceRoot: workspace })
  fiber = await ctx.plugin(SandboxedFileSystem, { cwd: workspace })
  fs = ctx.fs as SandboxedFileSystem
})

afterEach(async () => {
  await fiber.dispose()
  await ctx.fiber.dispose()
  if (previous === undefined) delete process.env['OCEAN_HOME']
  else process.env['OCEAN_HOME'] = previous
  await rm(base, { recursive: true, force: true })
})

describe('credential store reads', () => {
  it('denies text, byte, and window reads of the harness credential store', async () => {
    const credentials = join(home, '.credentials.yaml')
    await writeFile(credentials, 'deepseek: sk-test\n')
    const target = await fs.resolve(credentials)
    await expect(fs.streamText(target)).rejects.toThrow(expect.objectContaining({ code: 'FS_SANDBOX_DENIED' }))
    await expect(fs.readText(target)).rejects.toThrow(expect.objectContaining({ code: 'FS_SANDBOX_DENIED' }))
    await expect(fs.readBytes(target, undefined, 1024)).rejects.toThrow(expect.objectContaining({ code: 'FS_SANDBOX_DENIED' }))
    await expect(fs.readByteRange(target, { offset: 0, length: 4 })).rejects.toThrow(expect.objectContaining({ code: 'FS_SANDBOX_DENIED' }))
  })

  it('protects the Host run directory including nested files without blocking siblings', async () => {
    const run = join(home, 'run')
    await mkdir(join(run, 'fixture'), { recursive: true })
    const privateFile = join(run, 'fixture', 'synthetic.txt')
    await writeFile(privateFile, 'private fixture')
    const privateTarget = await fs.resolve(privateFile)
    await expect(fs.readText(privateTarget)).rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
    const sibling = join(home, 'runtime-notes.txt')
    await writeFile(sibling, 'public fixture')
    expect(await fs.readText(await fs.resolve(sibling))).toBe('public fixture')
  })

  it('protects Host-owned files against a filesystem mutation in full-access mode', async () => {
    const credentials = join(home, '.credentials.yaml')
    await writeFile(credentials, 'private fixture')
    const target = await fs.resolve(credentials)
    const mode = { mode: 'danger-full-access' as const, workspaceRoot: workspace }
    await expect(fs.writeText(target, 'changed', undefined, undefined, mode))
      .rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
    await expect(fs.deleteFile(target, undefined, undefined, mode))
      .rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
    expect(await readFile(credentials, 'utf8')).toBe('private fixture')
  })

  it('still reads other files under the harness home', async () => {
    const notes = join(home, 'notes.txt')
    await writeFile(notes, 'ok')
    expect(await fs.readText(await fs.resolve(notes))).toBe('ok')
  })
})

describe('public reads through every entry point', () => {
  it('streams, reads bytes, and reads a window of a public file', async () => {
    const notes = join(workspace, 'notes.txt')
    await writeFile(notes, 'alpha-beta')
    const target = await fs.resolve(notes)
    const chunks: string[] = []
    for await (const chunk of await fs.streamText(target)) chunks.push(chunk)
    expect(chunks.join('')).toBe('alpha-beta')
    expect(new TextDecoder().decode(await fs.readBytes(target, undefined, 1024))).toBe('alpha-beta')
    expect(new TextDecoder().decode(await fs.readByteRange(target, { offset: 6, length: 4 }))).toBe('beta')
  })
})

describe('harness home resolution', () => {
  it('falls back to DSH_HOME when OCEAN_HOME is unset', async () => {
    const dshHome = join(base, 'dsh-home')
    await mkdir(dshHome, { recursive: true })
    await writeFile(join(dshHome, '.credentials.yaml'), 'deepseek: sk-test\n')
    delete process.env['OCEAN_HOME']
    const previousDsh = process.env['DSH_HOME']
    process.env['DSH_HOME'] = dshHome
    try {
      const ctx2 = new Context()
      await ctx2.plugin(SessionProjectionRegistry)
      await ctx2.plugin(SandboxPolicyService, { mode: 'workspace-write', workspaceRoot: workspace })
      const fiber2 = await ctx2.plugin(SandboxedFileSystem, { cwd: workspace })
      try {
        const inner = ctx2.fs as SandboxedFileSystem
        const target = await inner.resolve(join(dshHome, '.credentials.yaml'))
        await expect(inner.readText(target)).rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
      }
      finally {
        await fiber2.dispose()
        await ctx2.fiber.dispose()
      }
    }
    finally {
      if (previousDsh === undefined) delete process.env['DSH_HOME']
      else process.env['DSH_HOME'] = previousDsh
    }
  })

  it('falls back to the default home when neither variable is set', async () => {
    delete process.env['OCEAN_HOME']
    const previousDsh = process.env['DSH_HOME']
    delete process.env['DSH_HOME']
    try {
      const ctx2 = new Context()
      await ctx2.plugin(SessionProjectionRegistry)
      await ctx2.plugin(SandboxPolicyService, { mode: 'workspace-write', workspaceRoot: workspace })
      const fiber2 = await ctx2.plugin(SandboxedFileSystem, { cwd: workspace })
      try {
        const inner = ctx2.fs as SandboxedFileSystem
        const target = await inner.resolve(join(workspace, 'notes.txt'))
        await writeFile(join(workspace, 'notes.txt'), 'ok')
        expect(await inner.readText(target)).toBe('ok')
      }
      finally {
        await fiber2.dispose()
        await ctx2.fiber.dispose()
      }
    }
    finally {
      if (previousDsh !== undefined) process.env['DSH_HOME'] = previousDsh
    }
  })
})
