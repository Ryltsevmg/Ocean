import { describe, expect, it } from 'vitest'
import {
  desktopBuildRecordFilename,
  desktopWebsiteInstallerUrl,
  desktopUpdateMetadataFilename,
  resolveDesktopAutoUpdateConfig,
  resolveDesktopAutoUpdateEnvironment,
  resolveDesktopAutoUpdateTarget,
  resolveDesktopUploadConfig,
  resolveLinuxUpdateConfig,
} from '../scripts/desktop-auto-update-environment.mjs'

const RELEASE_ID = '0123456789abcdef0123456789abcdef'

describe('desktop auto-update environment', () => {
  it.each([undefined, 'test'])('requires a release ID for deployment %s', (deployment) => {
    const environment = { OCEAN_DESKTOP_AUTO_UPDATE_ENV: deployment, DOWNLOAD_TEST_ORIGIN: 'https://updates.example.com',
      DOWNLOAD_TEST_COS_BUCKET: 'test-bucket' }
    expect(() => resolveDesktopAutoUpdateConfig(environment, 'win32', 'x64')).toThrow(/DOWNLOAD_TEST_RELEASE_ID/u)
    expect(() => resolveDesktopUploadConfig(environment, 'win32', 'x64')).toThrow(/DOWNLOAD_TEST_RELEASE_ID/u)
  })

  it.each(['', ' ', 'release-1', 'a'.repeat(31), 'a'.repeat(33), 'A'.repeat(32), 'g'.repeat(32),
    '../feeds', '01234567-89ab-cdef-0123-456789abcdef', `${RELEASE_ID}/bin`])('rejects invalid test release ID %j', (id) => {
    const environment = { DOWNLOAD_TEST_ORIGIN: 'https://updates.example.com', DOWNLOAD_TEST_RELEASE_ID: id }
    expect(() => resolveDesktopAutoUpdateConfig(environment, 'darwin', 'arm64')).toThrow(/DOWNLOAD_TEST_RELEASE_ID/u)
  })

  it.each([['darwin', 'arm64', 'mac-arm64'], ['darwin', 'x64', 'mac-x64'], ['win32', 'x64', 'win-x64']] as const)
  ('uses one test release directory for %s %s feeds and binaries', (platform, arch, target) => {
    expect(resolveDesktopAutoUpdateConfig({ DOWNLOAD_TEST_ORIGIN: 'https://updates.example.com',
      DOWNLOAD_TEST_RELEASE_ID: RELEASE_ID }, platform, arch)).toMatchObject({
      publicUrl: `https://updates.example.com/ocean-desk/${RELEASE_ID}/feeds/${target}/`,
      keyPrefix: `ocean-desk/${RELEASE_ID}/feeds/${target}`,
      binaryKeyPrefix: `ocean-desk/${RELEASE_ID}/bin/${target}`,
    })
  })

  it('defaults packages and uploads to the test deployment', () => {
    expect(resolveDesktopAutoUpdateEnvironment({})).toBe('test')
    expect(resolveDesktopAutoUpdateConfig({
      DOWNLOAD_TEST_ORIGIN: 'https://desktop-updates.example.com/',
      DOWNLOAD_TEST_RELEASE_ID: RELEASE_ID,
    }, 'darwin', 'arm64')).toEqual({
      environment: 'test', channel: 'nightly',
      target: 'mac-arm64',
      origin: 'https://desktop-updates.example.com',
      publicUrl: `https://desktop-updates.example.com/ocean-desk/${RELEASE_ID}/feeds/mac-arm64/`,
      keyPrefix: `ocean-desk/${RELEASE_ID}/feeds/mac-arm64`,
      binaryKeyPrefix: `ocean-desk/${RELEASE_ID}/bin/mac-arm64`,
    })
    expect(resolveDesktopUploadConfig({
      DOWNLOAD_TEST_ORIGIN: 'https://desktop-updates.example.com/',
      DOWNLOAD_TEST_RELEASE_ID: RELEASE_ID,
      DOWNLOAD_TEST_COS_BUCKET: 'test-download-bucket',
    }, 'darwin', 'arm64')).toMatchObject({
      bucket: 'test-download-bucket',
      secretIdEnvName: 'DOWNLOAD_TEST_COS_SECRET_ID',
      secretKeyEnvName: 'DOWNLOAD_TEST_COS_SECRET_KEY',
    })
  })

  it.each([undefined, RELEASE_ID, 'unused-test-value'])('keeps production paths independent of test release ID %s', (id) => {
    expect(resolveDesktopAutoUpdateConfig({
      OCEAN_DESKTOP_AUTO_UPDATE_ENV: 'production', OCEAN_DOWNLOAD_ORIGIN: 'https://updates.example.com',
      DOWNLOAD_TEST_RELEASE_ID: id,
    }, 'win32', 'x64')).toMatchObject({
      environment: 'production',
      target: 'win-x64',
      publicUrl: 'https://updates.example.com/ocean-desk/feeds/win-x64/',
      binaryKeyPrefix: 'ocean-desk/bin/win-x64',
    })
    expect(resolveDesktopUploadConfig({
      OCEAN_DESKTOP_AUTO_UPDATE_ENV: 'production', OCEAN_DOWNLOAD_ORIGIN: 'https://updates.example.com',
      DOWNLOAD_PROD_COS_BUCKET: 'production-download-bucket',
    }, 'win32', 'x64')).toMatchObject({
      bucket: 'production-download-bucket',
      secretIdEnvName: 'DOWNLOAD_PROD_COS_SECRET_ID',
      secretKeyEnvName: 'DOWNLOAD_PROD_COS_SECRET_KEY',
    })
  })

  it('requires the selected deployment origin for packages and bucket only for uploads', () => {
    expect(() => resolveDesktopAutoUpdateConfig({}, 'darwin', 'arm64'))
      .toThrow(/DOWNLOAD_TEST_ORIGIN/u)
    expect(resolveDesktopAutoUpdateConfig({
      DOWNLOAD_TEST_ORIGIN: 'https://desktop-updates.example.com',
      DOWNLOAD_TEST_RELEASE_ID: RELEASE_ID,
    }, 'darwin', 'arm64').publicUrl).toContain('/mac-arm64/')
    expect(() => resolveDesktopUploadConfig({
      DOWNLOAD_TEST_ORIGIN: 'https://desktop-updates.example.com',
      DOWNLOAD_TEST_RELEASE_ID: RELEASE_ID,
    }, 'darwin', 'arm64')).toThrow(/DOWNLOAD_TEST_COS_BUCKET/u)
    expect(() => resolveDesktopUploadConfig({
      OCEAN_DESKTOP_AUTO_UPDATE_ENV: 'production', OCEAN_DOWNLOAD_ORIGIN: 'https://updates.example.com',
    }, 'win32', 'x64')).toThrow(/DOWNLOAD_PROD_COS_BUCKET/u)
  })

  it('rejects a test download URL that is not an HTTPS origin', () => {
    expect(() => resolveDesktopAutoUpdateConfig({
      DOWNLOAD_TEST_ORIGIN: 'https://desktop-updates.example.com/releases',
    }, 'darwin', 'arm64')).toThrow(/HTTPS origin without a path/u)
    expect(() => resolveDesktopAutoUpdateConfig({
      DOWNLOAD_TEST_ORIGIN: 'http://desktop-updates.example.com',
    }, 'darwin', 'arm64')).toThrow(/HTTPS origin/u)
  })

  it('rejects unknown deployments and targets', () => {
    expect(() => resolveDesktopAutoUpdateEnvironment({
      OCEAN_DESKTOP_AUTO_UPDATE_ENV: 'staging',
    })).toThrow(/test.*production/u)
    expect(() => resolveDesktopAutoUpdateTarget('freebsd', 'x64')).toThrow(/unsupported target/u)
    expect(() => desktopBuildRecordFilename('freebsd-x64' as 'mac-arm64')).toThrow(/unsupported target/u)
  })

  it('uses Nightly metadata for stable and prerelease Desktop versions', () => {
    expect(desktopUpdateMetadataFilename('1.2.3', 'darwin')).toBe('nightly-mac.yml')
    expect(desktopUpdateMetadataFilename('1.2.3-alpha.4', 'darwin')).toBe('nightly-mac.yml')
    expect(desktopUpdateMetadataFilename('1.2.3-beta.2', 'win32')).toBe('nightly.yml')
    expect(() => desktopUpdateMetadataFilename('not-semver', 'darwin')).toThrow(/invalid Desktop version/u)
    expect(desktopUpdateMetadataFilename('1.2.3', 'linux')).toBe('nightly-linux.yml')
    expect(desktopUpdateMetadataFilename('1.2.3', 'linux', 'nightly', 'arm64')).toBe('nightly-linux-arm64.yml')
    expect(desktopUpdateMetadataFilename('1.2.3', 'linux', 'stable')).toBe('stable-linux.yml')
    expect(() => desktopUpdateMetadataFilename('1.2.3', 'linux', 'nightly', 'ia32' as 'arm64')).toThrow(/Linux architecture/u)
  })
})

it.each([
  ['mac-arm64', 'ocean-latest-macos-arm64.dmg'],
  ['mac-x64', 'ocean-latest-macos-x64.dmg'],
  ['win-x64', 'ocean-latest-windows-x64.exe'],
] as const)('uses the production origin for website target %s', (target, filename) => {
  expect(desktopWebsiteInstallerUrl(target, { OCEAN_DOWNLOAD_ORIGIN: 'https://updates.example.com' })).toBe(`https://updates.example.com/desktop/${filename}`)
})

it.each([['darwin', 'arm64', 'mac-arm64', 'stable-mac.yml'], ['darwin', 'x64', 'mac-x64', 'stable-mac.yml'], ['win32', 'x64', 'win-x64', 'stable.yml']] as const)
('routes stable metadata and binaries separately for %s %s', (platform, arch, target, filename) => {
  const config = resolveDesktopAutoUpdateConfig({ OCEAN_DESKTOP_AUTO_UPDATE_ENV: 'production', OCEAN_DOWNLOAD_ORIGIN: 'https://updates.example.com', OCEAN_DESKTOP_UPDATE_CHANNEL: 'stable' }, platform, arch)
  expect(config.channel).toBe('stable')
  expect(config.keyPrefix).toBe(`ocean-desk/feeds/${target}`)
  expect(config.binaryKeyPrefix).toBe(`ocean-desk/bin/${target}/stable`)
  expect(desktopUpdateMetadataFilename('1.0.0', platform, config.channel)).toBe(filename)
  expect(() => resolveDesktopAutoUpdateConfig({ OCEAN_DESKTOP_UPDATE_CHANNEL: 'latest' }, platform, arch)).toThrow(/channel/u)
})


it('requires an Ocean production origin and rejects upstream update infrastructure', () => {
  expect(() => resolveDesktopAutoUpdateConfig({ OCEAN_DESKTOP_AUTO_UPDATE_ENV: 'production' }, 'darwin', 'arm64'))
    .toThrow(/OCEAN_DOWNLOAD_ORIGIN/u)
  expect(() => resolveDesktopAutoUpdateConfig({ OCEAN_DESKTOP_AUTO_UPDATE_ENV: 'production',
    OCEAN_DOWNLOAD_ORIGIN: 'https://download.deepseek.com' }, 'darwin', 'arm64')).toThrow(/own update origin/u)
  expect(() => desktopWebsiteInstallerUrl('mac-arm64', {})).toThrow(/OCEAN_DOWNLOAD_ORIGIN/u)
})


describe('Linux AppImage update feed', () => {
  it('uses the GitHub release feed by default and derives per-architecture metadata names', () => {
    expect(resolveLinuxUpdateConfig({}, 'x64')).toMatchObject({
      channel: 'nightly', target: 'linux-x64', origin: 'https://github.com',
      publicUrl: 'https://github.com/Ryltsevmg/Ocean/releases/download/desktop-linux/',
      keyPrefix: '', binaryKeyPrefix: '',
    })
    expect(resolveLinuxUpdateConfig({ OCEAN_DESKTOP_UPDATE_CHANNEL: 'stable' }, 'arm64')).toMatchObject({
      channel: 'stable', target: 'linux-arm64',
    })
    expect(desktopUpdateMetadataFilename('1.2.3', 'linux', 'nightly', 'x64')).toBe('nightly-linux.yml')
    expect(desktopUpdateMetadataFilename('1.2.3', 'linux', 'nightly', 'arm64')).toBe('nightly-linux-arm64.yml')
  })

  it('accepts an explicit HTTPS release directory but rejects credentials, query, fragment and HTTP', () => {
    expect(resolveLinuxUpdateConfig({ OCEAN_DESKTOP_LINUX_UPDATE_URL: 'https://updates.example.com/ocean/linux' }, 'x64').publicUrl)
      .toBe('https://updates.example.com/ocean/linux/')
    for (const value of ['http://updates.example.com/linux', 'https://user:secret@updates.example.com/linux',
      'https://updates.example.com/linux?token=x', 'https://updates.example.com/linux#x', 'https://download.deepseek.com/linux']) {
      expect(() => resolveLinuxUpdateConfig({ OCEAN_DESKTOP_LINUX_UPDATE_URL: value }, 'x64')).toThrow(/desktop auto-update/u)
    }
  })

  it('keeps COS upload configuration unavailable for Linux', () => {
    expect(() => resolveDesktopUploadConfig({}, 'linux', 'x64')).toThrow(/BUCKET|DOWNLOAD_TEST_ORIGIN|Linux/iu)
  })
})
