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
