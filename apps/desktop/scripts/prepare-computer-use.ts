/** Materialize just the selected computer-use helper in a disposable Desktop runtime. */
import { execFileSync } from 'node:child_process'
import { accessSync, constants, copyFileSync, cpSync, mkdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type { desktopTargetPlatform } from './desktop-build-paths.mjs'

/**
 * Stage platform helpers before runtime inventory and signing. Signed Mac builds consume a
 * separately notarized app whose seal the runtime signer verifies and preserves.
 * @param modules - Materialized production node_modules directory.
 * @param target - Desktop package target.
 * @param unsigned - Allow a locally built ad hoc macOS helper.
 */
export function prepareComputerUse(modules: string, target: ReturnType<typeof desktopTargetPlatform>, unsigned: boolean): void {
  const source = resolve(import.meta.dirname, '../../../packages/integrated')
  const packages = join(modules, '@ocean')
  if (target.platform === 'linux') {
    accessSync(join(packages, 'ocean-cua-linux/native/helper.py'), constants.R_OK)
    return
  }
  if (target.platform === 'win32') {
    const runtime = `win-${target.arch}`
    const output = join(packages, 'ocean-cua-windows/native/bin', runtime)
    execFileSync('dotnet', ['publish', join(source, 'cua-windows/native/entry/CuaWindows.csproj'),
      '--configuration', 'Release', '--runtime', runtime, '--self-contained', 'true',
      '--output', output, '-p:EnableWindowsTargeting=true'], { stdio: 'inherit' })
    accessSync(join(output, 'dsh-cua-windows.exe'))
    return
  }
  const native = join(source, 'cua-macos/native')
  const arch = `darwin-${target.arch}`
  const output = join(packages, 'ocean-experimental-cua-macos/native/bin', arch)
  const input = unsigned ? join(native, '.build/desktop', arch) : join(native, 'bin', arch)
  if (unsigned) {
    execFileSync('/usr/bin/xcrun', ['python3', join(native, 'build_app.py'), '--variant', 'release',
      '--arch', target.arch === 'arm64' ? 'arm64' : 'x86_64', '--output-directory', input], { stdio: 'inherit' })
  }
  const receipt = join(input, 'current.json')
  const data: unknown = JSON.parse(readFileSync(receipt, 'utf8'))
  if (!data || typeof data !== 'object' || !('bundle' in data) || typeof data.bundle !== 'string' || !/^[a-f0-9]{64}$/u.test(data.bundle)) {
    throw new Error(`Invalid computer-use helper receipt at ${receipt}`)
  }
  const app = join(data.bundle, 'Ocean Computer Use.app')
  accessSync(join(input, app, 'Contents/MacOS/dsh-cua-native'), constants.X_OK)
  mkdirSync(join(output, data.bundle), { recursive: true })
  cpSync(join(input, app), join(output, app), { recursive: true, errorOnExist: true, force: false })
  copyFileSync(receipt, join(output, 'current.json'))
}
