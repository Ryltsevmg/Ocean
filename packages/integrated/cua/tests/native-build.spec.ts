/** Native compilation resolves the platform executable only after successful process cleanup. */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SubprocessHandle } from '@ocean/ocean-subprocess'
import { expect, it, onTestFinished, vi } from 'vitest'
import { buildNativeExecutable, sourceNativePackage } from '../src/native-build.ts'

async function fixture(exitCode = 0, exited = true) {
  const root = await mkdtemp(join(tmpdir(), 'cua-build-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const handle = {
    stdin: undefined, stdout: undefined, stderr: undefined, control: undefined, collected: {},
    done: Promise.resolve({ exitCode, signal: null }), terminate: vi.fn(), waitForExit: vi.fn(async () => exited),
  } satisfies SubprocessHandle
  const executable = join(root, 'bin', 'helper.exe')
  const resolveExecutable = vi.fn(async () => {
    expect(handle.waitForExit).toHaveBeenCalledOnce()
    return executable
  })
  const spec = {
    packageRoot: root, subprocess: { spawn: () => handle }, signal: new AbortController().signal,
    timeoutMs: 60_000, graceMs: 100, argv: ['fixture-compiler'],
    lockPath: join(root, 'locks', 'compiler'), resolveExecutable,
  }
  return { spec, handle, executable, resolveExecutable }
}

it('returns the platform executable after the compiler exits', async () => {
  const f = await fixture()
  expect(await buildNativeExecutable(f.spec)).toBe(f.executable)
  expect(f.handle.terminate).toHaveBeenCalledOnce()
  expect(f.resolveExecutable).toHaveBeenCalledOnce()
})

it.each([{ exitCode: 1, exited: true }, { exitCode: 0, exited: false }])('does not resolve output after compiler failure or incomplete cleanup ($exitCode, $exited)', async ({ exitCode, exited }) => {
  const f = await fixture(exitCode, exited)
  await expect(buildNativeExecutable(f.spec)).rejects.toThrow()
  expect(f.handle.terminate).toHaveBeenCalledOnce()
  expect(f.handle.waitForExit).toHaveBeenCalledOnce()
  expect(f.resolveExecutable).not.toHaveBeenCalled()
})

it('permits source compilation only under the repository root with its manifest', async () => {
  const root = await mkdtemp(join(tmpdir(), 'cua-source-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const packageRoot = join(root, 'packages', 'integrated', 'cua')
  await mkdir(packageRoot, { recursive: true })
  expect(await sourceNativePackage(packageRoot, 'packages/integrated/cua')).toBe(false)
  await writeFile(join(root, 'package.json'), JSON.stringify({ name: '@ocean/ocean-root' }))
  expect(await sourceNativePackage(packageRoot, 'packages/integrated/cua')).toBe(true)
  const other = join(root, 'packages', 'integrated', 'other')
  await mkdir(other, { recursive: true })
  expect(await sourceNativePackage(other, 'packages/integrated/cua')).toBe(false)
  for (const manifest of [null, 2, {}, { name: 'other' }, { name: 2 }]) {
    await writeFile(join(root, 'package.json'), JSON.stringify(manifest))
    expect(await sourceNativePackage(packageRoot, 'packages/integrated/cua')).toBe(false)
  }
  await writeFile(join(root, 'package.json'), '{')
  await expect(sourceNativePackage(packageRoot, 'packages/integrated/cua')).rejects.toThrow(SyntaxError)
  await rm(join(root, 'package.json'))
  await mkdir(join(root, 'package.json'))
  await expect(sourceNativePackage(packageRoot, 'packages/integrated/cua')).rejects.toMatchObject({ code: 'EISDIR' })
})
