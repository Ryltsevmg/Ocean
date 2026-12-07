/** Validate the assembled application, including native Office conversion outside ASAR. */

import { promptRecoveryCuts, verifyPromptRecovery } from '../../web/tests/fixtures/prompt-recovery.ts'
import { desktopPackagedPaths } from './desktop-executable-paths.ts'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { desktopArtifactOutput, resolveDesktopBuildTarget, resolveDesktopTargetBuildPaths } from './desktop-build-paths.mjs'
import { readDesktopRuntime, verifyDesktopRuntime } from '../src/runtime-tree.ts'
import { verifyWindowsCode } from './windows-runtime-signature.mjs'
import { smokePreparedRuntime } from './smoke-prepared-runtime.ts'
import { resolveDesktopPackageTarget } from './package-target.ts'

const paths = resolveDesktopTargetBuildPaths()
const { values } = parseArgs({ options: { unsigned: { type: 'boolean', default: false }, 'skip-notarization': { type: 'boolean', default: false } }, allowPositionals: false })
const target = resolveDesktopBuildTarget()
const windows = target === 'win-x64'
const artifacts = desktopArtifactOutput(paths, { unsigned: values.unsigned, skipNotarization: values['skip-notarization'] }).directory
const { application, resources, executable } = desktopPackagedPaths(artifacts, target)
const descriptor = await verifyDesktopRuntime(paths.ocean, readDesktopRuntime(paths.ocean).release.version,
  resolveDesktopPackageTarget(target))
if (windows && !values.unsigned) await verifyWindowsCode(application)
const linux = target.startsWith('linux-')
const root = linux ? join(resources, 'ocean') : join(resources, 'app.asar', 'ocean')
if (linux) await verifyDesktopRuntime(root, descriptor.release.version, resolveDesktopPackageTarget(target))
const node = linux ? join(resources, 'runtime', 'primary-runtime', 'dependencies', 'node', 'bin', 'node') : executable
await smokePreparedRuntime(root, node, join(resources, 'runtime'), descriptor)
const carrier = { executable: node, args: ['--expose-internals', join(root, 'node_modules', '@ocean', 'ocean-desktop-host', 'lib', 'cli.js')] }
for (const cut of promptRecoveryCuts) {
  await verifyPromptRecovery(cut, carrier)
  console.log('packaged Host prompt recovery passed: ' + cut)
}
