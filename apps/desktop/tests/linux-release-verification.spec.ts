import { createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { dump } from 'js-yaml'
import { verifyLinuxRelease } from '../scripts/verify-linux-release.ts'

const VERSION = '1.1.3'

async function fixture(): Promise<{ root: string; appImage: string }> {
  const root = await mkdtemp(join(tmpdir(), 'linux-release-'))
  const bytes = Buffer.from('AppImage fixture')
  const appImage = 'ocean-linux-x64.AppImage'
  await writeFile(join(root, appImage), bytes)
  await writeFile(join(root, `ocean-${VERSION}-linux-x64.tar.gz`), 'archive fixture')
  const metadata = dump({
    version: VERSION,
    files: [{ url: appImage, sha512: createHash('sha512').update(bytes).digest('base64'), size: bytes.length }],
    path: appImage,
    sha512: createHash('sha512').update(bytes).digest('base64'),
  })
  await writeFile(join(root, 'nightly-linux.yml'), metadata)
  await writeFile(join(root, 'stable-linux.yml'), metadata)
  await writeFile(join(root, 'linux-x64-release.json'), JSON.stringify({ schemaVersion: 1, target: 'linux-x64', version: VERSION }))
  return { root, appImage }
}

describe('Linux release verification', () => {
  it('accepts matching channel aliases, artifact bytes and release record', async () => {
    const { root, appImage } = await fixture()
    try {
      await expect(verifyLinuxRelease(root, { version: VERSION, arch: 'x64', channel: 'nightly' }))
        .resolves.toMatchObject({ version: VERSION, target: 'linux-x64', channel: 'nightly', appImage })
    } finally { await rm(root, { recursive: true, force: true }) }
  })

  it('rejects changed bytes, a mismatched alias and a foreign version', async () => {
    const { root, appImage } = await fixture()
    try {
      await writeFile(join(root, appImage), 'tampered')
      await expect(verifyLinuxRelease(root, { version: VERSION, arch: 'x64', channel: 'nightly' })).rejects.toThrow(/size|SHA-512/u)
    } finally { await rm(root, { recursive: true, force: true }) }
    const second = await fixture()
    try {
      await writeFile(join(second.root, 'stable-linux.yml'), 'version: 1.1.4\nfiles: []\n')
      await expect(verifyLinuxRelease(second.root, { version: VERSION, arch: 'x64', channel: 'nightly' })).rejects.toThrow(/aliases/u)
    } finally { await rm(second.root, { recursive: true, force: true }) }
  })
})
