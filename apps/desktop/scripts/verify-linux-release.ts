/** Verify a Linux AppImage feed before publication: exact bytes, version, architecture and both channel aliases. */
import { createHash } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { parseArgs } from 'node:util'
import { load } from 'js-yaml'

/** One verified release artifact and its metadata identity. */
export interface VerifiedLinuxRelease {
  readonly version: string
  readonly channel: 'nightly' | 'stable'
  readonly target: 'linux-x64' | 'linux-arm64'
  readonly appImage: string
  readonly checksum: string
  readonly bytes: number
}

interface UpdateInfo {
  readonly version?: unknown
  readonly files?: unknown
}

interface UpdateFile {
  readonly url?: unknown
  readonly path?: unknown
  readonly sha512?: unknown
  readonly size?: unknown
}

function record(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error(`linux release: ${label} must be an object`)
  return value as Record<string, unknown>
}

function text(value: unknown, label: string): string {
  if (typeof value !== 'string' || value === '') throw new Error(`linux release: ${label} must be a non-empty string`)
  return value
}

function positive(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) throw new Error(`linux release: ${label} must be a positive integer`)
  return value
}

async function digest(path: string): Promise<{ sha512: string; bytes: number }> {
  const buffer = await readFile(path)
  return { sha512: createHash('sha512').update(buffer).digest('base64'), bytes: buffer.length }
}

/**
 * Verify the selected channel YAML against the artifacts it names, plus the other channel alias.
 * @param root - Directory containing the AppImage, tar archive, channel YAMLs and release record.
 * @param options - Published version, architecture and the channel YAML the workflow built.
 * @returns Verified identity and AppImage digest.
 */
export async function verifyLinuxRelease(root: string, options: {
  readonly version: string
  readonly arch: 'x64' | 'arm64'
  readonly channel: 'nightly' | 'stable'
}): Promise<VerifiedLinuxRelease> {
  const target = options.arch === 'arm64' ? 'linux-arm64' : 'linux-x64'
  const suffix = options.arch === 'arm64' ? '-arm64' : ''
  const primary = join(root, `${options.channel}-linux${suffix}.yml`)
  const aliasChannel = options.channel === 'nightly' ? 'stable' : 'nightly'
  const alias = join(root, `${aliasChannel}-linux${suffix}.yml`)
  const primaryBytes = await readFile(primary)
  const aliasBytes = await readFile(alias)
  if (!primaryBytes.equals(aliasBytes)) throw new Error('linux release: channel aliases differ; both channels must name the same artifact')
  const info = record(load(primaryBytes.toString('utf8')), 'channel metadata') as UpdateInfo
  if (info.version !== options.version) throw new Error(`linux release: metadata version ${String(info.version)} does not match ${options.version}`)
  if (!Array.isArray(info.files) || info.files.length === 0) throw new Error('linux release: metadata has no files')
  let appImage: VerifiedLinuxRelease | undefined
  for (const raw of info.files) {
    const file = record(raw, 'update file') as UpdateFile
    const filename = basename(text(file.url ?? file.path, 'update file url'))
    if (filename !== text(file.url ?? file.path, 'update file url')) throw new Error(`linux release: update file must name a basename, received ${filename}`)
    const path = join(root, filename)
    const details = await stat(path).catch(() => undefined)
    if (details === undefined || !details.isFile()) throw new Error(`linux release: missing artifact ${filename}`)
    const actual = await digest(path)
    if (actual.bytes !== positive(file.size, `${filename} size`)) throw new Error(`linux release: ${filename} size does not match metadata`)
    if (actual.sha512 !== text(file.sha512, `${filename} sha512`)) throw new Error(`linux release: ${filename} SHA-512 does not match metadata`)
    if (filename.endsWith('.AppImage')) {
      appImage = {
        version: options.version, channel: options.channel, target,
        appImage: filename, checksum: actual.sha512, bytes: actual.bytes,
      }
    }
  }
  if (appImage === undefined) throw new Error('linux release: channel metadata names no AppImage')
  const tar = join(root, `ocean-${options.version}-${target}.tar.gz`)
  if (!(await stat(tar).catch(() => undefined))?.isFile()) throw new Error(`linux release: missing archive ${basename(tar)}`)
  const recordPath = join(root, `${target}-release.json`)
  const release = record(JSON.parse(await readFile(recordPath, 'utf8')), 'release record')
  if (release.version !== options.version || release.target !== target) throw new Error('linux release: release record does not match the built version and target')
  return appImage
}

if (import.meta.main) {
  const { values } = parseArgs({ options: {
    root: { type: 'string' }, version: { type: 'string' }, arch: { type: 'string' }, channel: { type: 'string' },
  } })
  if (values.root === undefined || values.version === undefined || values.arch === undefined || values.channel === undefined) {
    throw new Error('usage: verify-linux-release.ts --root <artifacts> --version <version> --arch <x64|arm64> --channel <nightly|stable>')
  }
  if (values.arch !== 'x64' && values.arch !== 'arm64') throw new Error('linux release: --arch must be x64 or arm64')
  if (values.channel !== 'nightly' && values.channel !== 'stable') throw new Error('linux release: --channel must be nightly or stable')
  const verified = await verifyLinuxRelease(values.root, { version: values.version, arch: values.arch, channel: values.channel })
  process.stdout.write(`${JSON.stringify({ verified })}\n`)
}
