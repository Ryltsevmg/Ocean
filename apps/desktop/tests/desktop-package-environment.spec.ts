import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { linuxReleasePackageEnvironment, loadDesktopPackageEnvironment, localLinuxPackageEnvironment, localMacOSPackageEnvironment, validateDesktopPackageEnvironment } from '../scripts/desktop-package-environment.mjs'
import { resolveWindowsPackageSettings } from '../scripts/windows-package-settings.mjs'

const WINDOWS = { platform: 'win32', arch: 'x64' } as const
const MACOS = { platform: 'darwin', arch: 'arm64' } as const
const POLICY = { OCEAN_DESKTOP_MANDATORY_UPDATE_TEST_ORIGIN: 'https://policy.example.com',
  OCEAN_DESKTOP_MANDATORY_UPDATE_CONFIG: JSON.stringify({ allowedAuthOrigins: ['https://login.example.com'] }) }
const RELEASE = { ...POLICY, OCEAN_DESKTOP_APP_ID: 'com.example.desktop', DOWNLOAD_TEST_ORIGIN: 'https://updates.example.com',
  DOWNLOAD_TEST_RELEASE_ID: '0123456789abcdef0123456789abcdef' }
const MAC_IDENTITY = { OCEAN_DESKTOP_MACOS_SIGNING_IDENTITY: 'Example Company (TEAMID1234)', OCEAN_DESKTOP_MACOS_TEAM_ID: 'TEAMID1234' }

async function withDirectory(action: (directory: string) => Promise<void>): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), 'desktop-env-'))
  try {
    await action(directory)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

describe('Desktop local packaging configuration', () => {
  it('loads file-owned compression and defaults to fast Windows archive compression', async () => {
    expect(resolveWindowsPackageSettings({}).compressionLevel).toBe(3)
    await withDirectory(async (directory) => {
      await writeFile(join(directory, '.env.windows'), 'OCEAN_DESKTOP_WINDOWS_COMPRESSION_LEVEL=3\n')
      const selected = loadDesktopPackageEnvironment('win32', { OCEAN_DESKTOP_WINDOWS_COMPRESSION_LEVEL: '0' }, directory)
      expect(resolveWindowsPackageSettings(selected).compressionLevel).toBe(3)
    })
  })

  it.each(['3', '7'])('applies an explicit Windows workflow compression override %s', async (value) => {
    await withDirectory(async (directory) => {
      await writeFile(join(directory, '.env.windows'), 'OCEAN_DESKTOP_WINDOWS_COMPRESSION_LEVEL=5\n')
      const selected = loadDesktopPackageEnvironment('win32', { PACKAGE_WINDOWS_COMPRESSION_LEVEL: value }, directory)
      expect(resolveWindowsPackageSettings(selected).compressionLevel).toBe(Number(value))
      const unchanged = loadDesktopPackageEnvironment('win32', { PACKAGE_WINDOWS_COMPRESSION_LEVEL: '' }, directory)
      expect(resolveWindowsPackageSettings(unchanged).compressionLevel).toBe(5)
    })
  })

  it.each(['0', '5', '7', '9'])('retains explicit Windows file compression %s outside the workflow', async (value) => {
    await withDirectory(async (directory) => {
      await writeFile(join(directory, '.env.windows'), `OCEAN_DESKTOP_WINDOWS_COMPRESSION_LEVEL=${value}\n`)
      expect(resolveWindowsPackageSettings(loadDesktopPackageEnvironment('win32', {}, directory)).compressionLevel).toBe(Number(value))
    })
  })

  it('keeps the legacy builder override below the file-owned Windows setting', () => {
    expect(resolveWindowsPackageSettings({ ELECTRON_BUILDER_COMPRESSION_LEVEL: '7' }).compressionLevel).toBe(7)
    expect(resolveWindowsPackageSettings({ ELECTRON_BUILDER_COMPRESSION_LEVEL: '7', OCEAN_DESKTOP_WINDOWS_COMPRESSION_LEVEL: '3' }).compressionLevel).toBe(3)
  })

  it.each(['test', 'production'])('uses the same Windows compression defaults and overrides for %s', async (preset) => {
    await withDirectory(async (directory) => {
      await mkdir(join(directory, 'presets'))
      const path = join(directory, 'presets', `${preset}.env`)
      const parent = { OCEAN_PACKAGING_CONFIG_DIR: directory, OCEAN_PACKAGING_PRESET: preset }
      await writeFile(path, `OCEAN_DESKTOP_AUTO_UPDATE_ENV=${preset}\n`)
      const load = (environment: NodeJS.ProcessEnv) => resolveWindowsPackageSettings(
        loadDesktopPackageEnvironment('win32', environment, directory, { unsigned: true }),
      ).compressionLevel
      expect(load(parent)).toBe(3)
      await writeFile(path, `OCEAN_DESKTOP_AUTO_UPDATE_ENV=${preset}\nOCEAN_DESKTOP_WINDOWS_COMPRESSION_LEVEL=9\n`)
      expect(load(parent)).toBe(9)
      expect(load({ ...parent, PACKAGE_WINDOWS_COMPRESSION_LEVEL: '3' })).toBe(3)
      expect(load({ ...parent, PACKAGE_WINDOWS_COMPRESSION_LEVEL: '7' })).toBe(7)
    })
  })

  it.each([' ', '0', '5', '9', '-1', '10', '3.5', '03', 'fast'])('rejects invalid workflow compression %j before reading settings', (value) => {
    expect(() => loadDesktopPackageEnvironment('win32', { PACKAGE_WINDOWS_COMPRESSION_LEVEL: value }, 'missing-settings'))
      .toThrow('PACKAGE_WINDOWS_COMPRESSION_LEVEL')
  })

  it('rejects a Windows compression override for macOS before reading settings', () => {
    expect(() => loadDesktopPackageEnvironment('darwin', { PACKAGE_WINDOWS_COMPRESSION_LEVEL: '3' }, 'missing-settings'))
      .toThrow('PACKAGE_WINDOWS_COMPRESSION_LEVEL')
  })
  it.each(['', '-1', '10', '3.5', '03', 'fast'])('rejects invalid compression %j before preparation', (value) => {
    const selected = { ...RELEASE, OCEAN_DESKTOP_WINDOWS_COMPRESSION_LEVEL: value }
    expect(() => { validateDesktopPackageEnvironment(selected, WINDOWS, { unsigned: true }) })
      .toThrow('COMPRESSION_LEVEL')
  })

  it.each(['', ' ', 'relative/cache'])('rejects invalid package caches before any signing mode %j', (directory) => {
    for (const target of [WINDOWS, MACOS]) {
      for (const options of [{ unsigned: true }, { prepareOnly: true }, {}]) {
        expect(() => { validateDesktopPackageEnvironment({ OCEAN_DESKTOP_PACKAGE_CACHE_DIR: directory }, target, options) })
          .toThrow('OCEAN_DESKTOP_PACKAGE_CACHE_DIR')
      }
    }
  })

  it('preserves the machine package cache when loading a release file', async () => {
    await withDirectory(async (directory) => {
      await writeFile(join(directory, '.env.windows'), '')
      expect(loadDesktopPackageEnvironment('win32', { OCEAN_DESKTOP_PACKAGE_CACHE_DIR: directory }, directory))
        .toEqual({ OCEAN_DESKTOP_PACKAGE_CACHE_DIR: directory })
    })
  })
  it('selects macOS local defaults while excluding inherited release settings and retaining build networking', () => {
    const parent = {
      PATH: 'build-tools', HTTPS_PROXY: 'http://proxy.example:8080', OCEAN_DESKTOP_NPM_REGISTRY: 'https://registry.npmmirror.com',
      OCEAN_DESKTOP_APP_ID: 'com.example.release', OCEAN_DESKTOP_UNSIGNED: '0',
      OCEAN_DESKTOP_AUTO_UPDATE_ENV: 'production', OCEAN_DESKTOP_MANDATORY_UPDATE_CONFIG: 'invalid-json',
      OCEAN_DESKTOP_MANDATORY_UPDATE_PROD_ORIGIN: 'https://policy.example.com',
      OCEAN_DESKTOP_MACOS_SIGNING_IDENTITY: 'Release identity', CSC_LINK: 'missing.p12',
      APPLE_API_KEY: 'missing.p8', DOWNLOAD_PROD_COS_SECRET_KEY: 'unused-secret',
    }
    const local = localMacOSPackageEnvironment(parent)
    expect(local).toEqual({
      PATH: parent.PATH, HTTPS_PROXY: parent.HTTPS_PROXY, OCEAN_DESKTOP_NPM_REGISTRY: parent.OCEAN_DESKTOP_NPM_REGISTRY,
      OCEAN_DESKTOP_APP_ID: 'app.ocean.chat', OCEAN_DESKTOP_UNSIGNED: '1',
    })
    expect(() => { validateDesktopPackageEnvironment(local, MACOS, { unsigned: true }) }).not.toThrow()
    expect(parent.OCEAN_DESKTOP_UNSIGNED).toBe('0')
    expect(parent.OCEAN_DESKTOP_APP_ID).toBe('com.example.release')
  })

  it('takes cache concurrency from the Windows file and defaults to four without ambient overrides', async () => {
    await withDirectory(async (directory) => {
      const parent = { OCEAN_DESKTOP_WINDOWS_SIGNATURE_CACHE_CONCURRENCY: '8' }
      await writeFile(join(directory, '.env.windows'), '')
      expect(resolveWindowsPackageSettings(loadDesktopPackageEnvironment('win32', parent, directory)).signatureCacheConcurrency).toBe(4)
      await writeFile(join(directory, '.env.windows'), 'OCEAN_DESKTOP_WINDOWS_SIGNATURE_CACHE_CONCURRENCY=2\n')
      expect(resolveWindowsPackageSettings(loadDesktopPackageEnvironment('win32', parent, directory)).signatureCacheConcurrency).toBe(2)
    })
  })

  it('takes pack concurrency from the Windows file without inheriting ambient tuning', async () => {
    await withDirectory(async (directory) => {
      const parent = { OCEAN_DESKTOP_WINDOWS_PACK_CONCURRENCY: '8' }
      await writeFile(join(directory, '.env.windows'), '')
      expect(resolveWindowsPackageSettings(loadDesktopPackageEnvironment('win32', parent, directory)).packConcurrency).toBe(4)
      await writeFile(join(directory, '.env.windows'), 'OCEAN_DESKTOP_WINDOWS_PACK_CONCURRENCY=2\n')
      expect(resolveWindowsPackageSettings(loadDesktopPackageEnvironment('win32', parent, directory)).packConcurrency).toBe(2)
    })
  })

  it.each(['', '0', '-1', '1.5', 'Infinity', '01', '9007199254740992'])('rejects invalid pack concurrency %s', (value) => {
    expect(() => resolveWindowsPackageSettings({ OCEAN_DESKTOP_WINDOWS_PACK_CONCURRENCY: value })).toThrow('PACK_CONCURRENCY')
    for (const options of [{ unsigned: true }, { prepareOnly: true }]) {
      expect(() => {
        validateDesktopPackageEnvironment({ ...RELEASE, OCEAN_DESKTOP_WINDOWS_PACK_CONCURRENCY: value }, WINDOWS, options)
      }).toThrow('PACK_CONCURRENCY')
    }
  })

  it.each(['1', '2', '4', '8'])('accepts cache concurrency %s', (value) => {
    const settings = resolveWindowsPackageSettings({ OCEAN_DESKTOP_WINDOWS_SIGNATURE_CACHE_CONCURRENCY: value })
    expect(settings.signatureCacheConcurrency).toBe(Number(value))
  })

  it.each(['', '0', '-1', '9', '1.5', 'Infinity', '01'])('rejects invalid cache concurrency %s', (value) => {
    expect(() => resolveWindowsPackageSettings({ OCEAN_DESKTOP_WINDOWS_SIGNATURE_CACHE_CONCURRENCY: value })).toThrow('integer from 1 to 8')
    for (const options of [{ unsigned: true }, { prepareOnly: true }]) {
      expect(() => {
        validateDesktopPackageEnvironment({ ...RELEASE, OCEAN_DESKTOP_WINDOWS_SIGNATURE_CACHE_CONCURRENCY: value }, WINDOWS, options)
      }).toThrow('integer from 1 to 8')
    }
  })

  it('selects the platform file, preserves literal secrets, and excludes stale ambient release settings', async () => {
    await withDirectory(async (directory) => {
      await writeFile(join(directory, '.env.windows'), '\uFEFFOCEAN_DESKTOP_APP_ID=com.example.windows\r\nOCEAN_DESKTOP_WINDOWS_TOKEN_PIN=" #!$%&literal "\r\nOCEAN_DESKTOP_WINDOWS_CER_FILE="keys/public certificate.cer"\r\n')
      await writeFile(join(directory, '.env.macos'), 'OCEAN_DESKTOP_APP_ID=com.example.mac\nAPPLE_KEYCHAIN_PROFILE=release\nCSC_LINK=keys/signing.p12\nCSC_KEY_PASSWORD=" # literal "\n')
      const parent = {
        PATH: 'build-tools', OCEAN_DESKTOP_APP_ID: 'com.stale.desktop',
        OCEAN_DESKTOP_MANDATORY_UPDATE_CONFIG: '{"origin":"https://stale.example.com"}',
        ocean_desktop_mandatory_update_config: 'stale-policy',
        OCEAN_DESKTOP_MANDATORY_UPDATE_TEST_ORIGIN: 'https://stale.example.com',
        ocean_desktop_mandatory_update_prod_origin: 'https://stale.example.com',
        OCEAN_DESKTOP_WINDOWS_TOKEN_PIN: 'stale-pin', APPLE_ID: 'stale-apple-id',
        CSC_LINK: 'stale-certificate', DOWNLOAD_TEST_ORIGIN: 'https://stale.example.com',
        DOWNLOAD_TEST_RELEASE_ID: 'a'.repeat(32), download_test_release_id: 'b'.repeat(32),
        ocean_desktop_windows_key_container: 'case-insensitive-stale-container',
      }
      expect(loadDesktopPackageEnvironment('win32', parent, directory)).toEqual({
        PATH: 'build-tools', OCEAN_DESKTOP_APP_ID: 'com.example.windows',
        OCEAN_DESKTOP_WINDOWS_TOKEN_PIN: ' #!$%&literal ',
        OCEAN_DESKTOP_WINDOWS_CER_FILE: join(directory, 'keys', 'public certificate.cer'),
      })
      expect(loadDesktopPackageEnvironment('darwin', parent, directory)).toEqual({
        PATH: 'build-tools', OCEAN_DESKTOP_APP_ID: 'com.example.mac', APPLE_KEYCHAIN_PROFILE: 'release',
        CSC_LINK: join(directory, 'keys/signing.p12'), CSC_KEY_PASSWORD: ' # literal ',
      })
      expect(parent.OCEAN_DESKTOP_WINDOWS_TOKEN_PIN).toBe('stale-pin')
      expect(parent.ocean_desktop_mandatory_update_config).toBe('stale-policy')
    })
  })

  it.each(['win32', 'darwin'] as const)('owns the %s release ID in its platform file', async (platform) => {
    await withDirectory(async (directory) => {
      const settings = Object.entries(RELEASE).map(([name, value]) => `${name}='${value}'`).join('\n') + '\n'
      const file = join(directory, platform === 'win32' ? '.env.windows' : '.env.macos')
      const parent = { DOWNLOAD_TEST_RELEASE_ID: 'a'.repeat(32) }
      await writeFile(file, settings)
      expect(loadDesktopPackageEnvironment(platform, parent, directory).DOWNLOAD_TEST_RELEASE_ID).toBe(RELEASE.DOWNLOAD_TEST_RELEASE_ID)
      await writeFile(file, settings.replace(`DOWNLOAD_TEST_RELEASE_ID='${RELEASE.DOWNLOAD_TEST_RELEASE_ID}'\n`, ''))
      const missing = loadDesktopPackageEnvironment(platform, parent, directory)
      expect(missing.DOWNLOAD_TEST_RELEASE_ID).toBeUndefined()
      expect(() => {
        validateDesktopPackageEnvironment(missing, platform === 'win32' ? WINDOWS : MACOS)
      }).toThrow(/DOWNLOAD_TEST_RELEASE_ID/u)
      expect(parent.DOWNLOAD_TEST_RELEASE_ID).toBe('a'.repeat(32))
    })
  })

  it('loads mandatory update origins and options only from the platform file without changing its parent', async () => {
    await withDirectory(async (directory) => {
      const windowsPolicy = JSON.stringify({ intervalMs: 5000, allowedPageOrigins: ['https://download.example.invalid'] })
      const macPolicy = JSON.stringify({ intervalMs: 6000, allowedPageOrigins: ['https://download.example.invalid'] })
      const origins = { OCEAN_DESKTOP_MANDATORY_UPDATE_TEST_ORIGIN: 'https://test.example.invalid',
        OCEAN_DESKTOP_MANDATORY_UPDATE_PROD_ORIGIN: 'https://prod.example.invalid' }
      const lines = Object.entries(origins).map(([key, value]) => `${key}=${value}\n`).join('')
      await writeFile(join(directory, '.env.windows'), `${lines}OCEAN_DESKTOP_MANDATORY_UPDATE_CONFIG='${windowsPolicy}'\n`)
      await writeFile(join(directory, '.env.macos'), `${lines}OCEAN_DESKTOP_MANDATORY_UPDATE_CONFIG='${macPolicy}'\n`)
      const parent = { OCEAN_DESKTOP_MANDATORY_UPDATE_CONFIG: 'stale-policy' }
      expect(loadDesktopPackageEnvironment('win32', parent, directory)).toEqual({ ...origins, OCEAN_DESKTOP_MANDATORY_UPDATE_CONFIG: windowsPolicy })
      expect(loadDesktopPackageEnvironment('darwin', parent, directory)).toEqual({ ...origins, OCEAN_DESKTOP_MANDATORY_UPDATE_CONFIG: macPolicy })
      expect(parent).toEqual({ OCEAN_DESKTOP_MANDATORY_UPDATE_CONFIG: 'stale-policy' })
    })
  })

  it('requires the local file even when ambient configuration exists and rejects other-platform fields', async () => {
    await withDirectory(async (directory) => {
      expect(() => loadDesktopPackageEnvironment('win32', RELEASE, directory)).toThrow(/copy .*\.env.windows.example/u)
      await writeFile(join(directory, '.env.windows'), 'APPLE_APP_SPECIFIC_PASSWORD=secret-sentinel\n')
      expect(() => loadDesktopPackageEnvironment('win32', {}, directory)).toThrow(/unsupported setting APPLE_APP_SPECIFIC_PASSWORD/u)
      expect(() => loadDesktopPackageEnvironment('win32', {}, directory)).not.toThrow(/secret-sentinel/u)
    })
  })

  it('checks application and update configuration before Windows credentials while preserving unsigned and preparation modes', () => {
    expect(() => {
      validateDesktopPackageEnvironment({}, WINDOWS, { unsigned: true })
    }).toThrow(/OCEAN_DESKTOP_APP_ID/u)
    expect(() => {
      validateDesktopPackageEnvironment({ OCEAN_DESKTOP_APP_ID: 'invalid' }, WINDOWS)
    }).toThrow(/reverse-DNS/u)
    expect(() => {
      validateDesktopPackageEnvironment({ ...POLICY, OCEAN_DESKTOP_APP_ID: RELEASE.OCEAN_DESKTOP_APP_ID }, WINDOWS)
    }).toThrow(/DOWNLOAD_TEST_ORIGIN/u)
    expect(() => {
      validateDesktopPackageEnvironment(RELEASE, WINDOWS)
    }).toThrow(/OCEAN_DESKTOP_WINDOWS_CER_FILE/u)
    expect(() => {
      validateDesktopPackageEnvironment({ ...POLICY, OCEAN_DESKTOP_APP_ID: RELEASE.OCEAN_DESKTOP_APP_ID }, WINDOWS, { unsigned: true })
    }).not.toThrow()
    expect(() => {
      validateDesktopPackageEnvironment({ ...POLICY, OCEAN_DESKTOP_APP_ID: RELEASE.OCEAN_DESKTOP_APP_ID }, WINDOWS, { prepareOnly: true })
    }).not.toThrow()
  })

  it('accepts unsigned macOS configuration without Apple or update policy settings while keeping release validation', () => {
    const local = localMacOSPackageEnvironment({})
    expect(() => { validateDesktopPackageEnvironment(local, MACOS, { unsigned: true }) }).not.toThrow()
    expect(() => { validateDesktopPackageEnvironment(local, MACOS) })
      .toThrow('OCEAN_DESKTOP_MANDATORY_UPDATE_TEST_ORIGIN')
    expect(() => { validateDesktopPackageEnvironment(RELEASE, MACOS) }).toThrow('OCEAN_DESKTOP_MACOS_SIGNING_IDENTITY')
  })

  it('accepts one local npm registry mirror and rejects other registry forms', () => {
    const release = { ...POLICY, OCEAN_DESKTOP_APP_ID: RELEASE.OCEAN_DESKTOP_APP_ID }
    expect(() => {
      validateDesktopPackageEnvironment({ ...release, OCEAN_DESKTOP_NPM_REGISTRY: 'https://registry.npmmirror.com/' }, WINDOWS, { unsigned: true })
    }).not.toThrow()
    for (const value of ['http://registry.example.com/', 'https://registry.example.com/path', 'https://user:secret@registry.example.com/', 'not-a-url']) {
      expect(() => {
        validateDesktopPackageEnvironment({ ...release, OCEAN_DESKTOP_NPM_REGISTRY: value }, WINDOWS, { unsigned: true })
      }).toThrow(/OCEAN_DESKTOP_NPM_REGISTRY/u)
    }
  })

  it('rejects incomplete macOS identity and credentials and checks referenced files without contacting Apple', async () => {
    expect(() => {
      validateDesktopPackageEnvironment(RELEASE, MACOS)
    }).toThrow(/OCEAN_DESKTOP_MACOS_SIGNING_IDENTITY/u)
    expect(() => {
      validateDesktopPackageEnvironment({ ...RELEASE, ...MAC_IDENTITY }, MACOS)
    }).toThrow(/macOS packaging requires/u)
    expect(() => {
      validateDesktopPackageEnvironment({ ...RELEASE, ...MAC_IDENTITY, APPLE_API_KEY: 'missing.p8' }, MACOS)
    }).toThrow(/APPLE_API_KEY_ID/u)
    expect(() => {
      validateDesktopPackageEnvironment({ ...RELEASE, ...MAC_IDENTITY, APPLE_KEYCHAIN_PROFILE: 'release' }, MACOS)
    }).toThrow(/CSC_LINK/u)
    expect(() => {
      validateDesktopPackageEnvironment({ ...RELEASE, ...MAC_IDENTITY, APPLE_KEYCHAIN_PROFILE: 'release', APPLE_API_KEY: '' }, MACOS)
    }).toThrow(/exactly one macOS notarization strategy/u)
    expect(() => {
      validateDesktopPackageEnvironment({ ...RELEASE, ...MAC_IDENTITY, APPLE_ID: 'user@example.com', APPLE_APP_SPECIFIC_PASSWORD: 'fixture', APPLE_TEAM_ID: 'TEAMID1234' }, MACOS)
    }).toThrow(/CSC_LINK/u)
    await withDirectory(async (directory) => {
      const appleApiKey = join(directory, 'AuthKey.p8')
      const environment = { ...RELEASE, ...MAC_IDENTITY, CSC_LINK: appleApiKey, CSC_KEY_PASSWORD: '', APPLE_API_KEY: appleApiKey, APPLE_API_KEY_ID: 'TEST123456', APPLE_API_ISSUER: '11111111-2222-3333-4444-555555555555' }
      expect(() => {
        validateDesktopPackageEnvironment(environment, MACOS)
      }).toThrow(/APPLE_API_KEY must identify a readable local file/u)
      await writeFile(appleApiKey, 'local-file-fixture')
      expect(() => {
        validateDesktopPackageEnvironment(environment, MACOS)
      }).not.toThrow()
      expect(() => {
        validateDesktopPackageEnvironment({ ...environment, CSC_KEY_PASSWORD: undefined }, MACOS)
      }).toThrow(/CSC_KEY_PASSWORD/u)
      expect(() => { validateDesktopPackageEnvironment({ ...environment, CSC_LINK: directory }, MACOS) }).toThrow(/CSC_LINK/u)
      expect(() => { validateDesktopPackageEnvironment({ ...environment, CSC_LINK: 'missing.p12' }, MACOS, { prepareOnly: true }) }).toThrow(/CSC_LINK/u)
      expect(() => {
        validateDesktopPackageEnvironment({ ...RELEASE, ...MAC_IDENTITY, APPLE_KEYCHAIN_PROFILE: 'release', APPLE_KEYCHAIN: directory }, MACOS)
      }).toThrow(/APPLE_KEYCHAIN/u)
    })
  })
})

it('owns macOS tuning in the local file and validates it before signing credentials', async () => {
  await withDirectory(async (directory) => {
    await writeFile(join(directory, '.env.macos'), 'OCEAN_DESKTOP_MACOS_PACK_CONCURRENCY=2\nOCEAN_DESKTOP_MACOS_DOWNLOAD_PROXY=http://proxy.example:8080\nOCEAN_DESKTOP_MACOS_NOTARIZATION_PROXY=\n')
    const env = loadDesktopPackageEnvironment('darwin', { OCEAN_DESKTOP_MACOS_PACK_CONCURRENCY: '99' }, directory)
    expect(env.OCEAN_DESKTOP_MACOS_PACK_CONCURRENCY).toBe('2')
    expect(env.OCEAN_DESKTOP_MACOS_NOTARIZATION_PROXY).toBe('')
    expect(() =>{  validateDesktopPackageEnvironment({ ...RELEASE, OCEAN_DESKTOP_MACOS_PACK_CONCURRENCY: '' }, MACOS) }).toThrow('PACK_CONCURRENCY')
    expect(() =>{  validateDesktopPackageEnvironment({ ...RELEASE, OCEAN_DESKTOP_MACOS_NOTARIZATION_PROXY: 'socks5://localhost:8080' }, MACOS) }).toThrow('NOTARIZATION_PROXY')
  })
})

it('rejects an explicit invalid macOS cache before signing while leaving unsigned builds independent', () => {
  const environment = { ...RELEASE, OCEAN_DESKTOP_MACOS_SIGNATURE_CACHE_DIR: '' }
  for (const options of [{}, { prepareOnly: true }]) {
    expect(() => { validateDesktopPackageEnvironment(environment, MACOS, options) }).toThrow('SIGNATURE_CACHE_DIR')
  }
  expect(() => { validateDesktopPackageEnvironment(environment, MACOS, { unsigned: true }) }).not.toThrow()
})

it('skips Apple credentials but still requires signing credentials for unnotarized packages', async () => {
  await withDirectory(async (directory) => {
    const certificate = join(directory, 'signing.p12')
    await writeFile(certificate, 'fixture')
    const environment = { ...RELEASE, ...MAC_IDENTITY, CSC_LINK: certificate, CSC_KEY_PASSWORD: '' }
    expect(() => { validateDesktopPackageEnvironment(environment, MACOS, { skipNotarization: true }) }).not.toThrow()
    expect(() => { validateDesktopPackageEnvironment(environment, MACOS) }).toThrow()
    expect(() => {
      validateDesktopPackageEnvironment({ ...environment, CSC_LINK: undefined }, MACOS, { skipNotarization: true })
    }).toThrow(/CSC_LINK/u)
    expect(() => {
      validateDesktopPackageEnvironment({ ...environment, CSC_KEY_PASSWORD: undefined }, MACOS, { skipNotarization: true })
    }).toThrow(/CSC_KEY_PASSWORD/u)
  })
})

it('takes ZIP compression from the Mac file instead of ambient release settings', async () => {
  await withDirectory(async (directory) => {
    await writeFile(join(directory, '.env.macos'), 'OCEAN_DESKTOP_MACOS_ZIP_COMPRESSION_LEVEL=5\n')
    const loaded = loadDesktopPackageEnvironment('darwin', { OCEAN_DESKTOP_MACOS_ZIP_COMPRESSION_LEVEL: '9' }, directory)
    expect(loaded.OCEAN_DESKTOP_MACOS_ZIP_COMPRESSION_LEVEL).toBe('5')
    await writeFile(join(directory, '.env.macos'), '')
    expect(loadDesktopPackageEnvironment('darwin', { OCEAN_DESKTOP_MACOS_ZIP_COMPRESSION_LEVEL: '9' }, directory))
      .not.toHaveProperty('OCEAN_DESKTOP_MACOS_ZIP_COMPRESSION_LEVEL')
  })
})

it.each(['', 'relative-cache'])('rejects invalid build cache paths during preflight (%s)', (cache) => {
  expect(() => { validateDesktopPackageEnvironment({ ...RELEASE, OCEAN_DESKTOP_PACKAGE_CACHE_DIR: cache }, MACOS, { unsigned: true }) })
    .toThrow('OCEAN_DESKTOP_PACKAGE_CACHE_DIR must be a nonempty absolute directory')
})

it.each(['3', '7'])('applies the workflow ZIP choice %s over the Mac file setting', async (level) => {
  await withDirectory(async (directory) => {
    await writeFile(join(directory, '.env.macos'), 'OCEAN_DESKTOP_MACOS_ZIP_COMPRESSION_LEVEL=5\n')
    const loaded = loadDesktopPackageEnvironment('darwin', { PACKAGE_MACOS_ZIP_COMPRESSION_LEVEL: level }, directory)
    expect(loaded.OCEAN_DESKTOP_MACOS_ZIP_COMPRESSION_LEVEL).toBe(level)
  })
})

it.each(['', '3', '7'])('rejects Mac workflow ZIP choice %j on Windows before reading settings', (level) => {
  expect(() => loadDesktopPackageEnvironment('win32', { PACKAGE_MACOS_ZIP_COMPRESSION_LEVEL: level }, 'missing-settings'))
    .toThrow('PACKAGE_MACOS_ZIP_COMPRESSION_LEVEL requires macOS')
})

it.each(['', '0', '9', 'invalid'])('rejects unsupported workflow ZIP choice %j', async (level) => {
  await withDirectory(async (directory) => {
    await writeFile(join(directory, '.env.macos'), '')
    expect(() => loadDesktopPackageEnvironment('darwin', { PACKAGE_MACOS_ZIP_COMPRESSION_LEVEL: level }, directory))
      .toThrow('workflow ZIP compression must be 3 or 7')
  })
})


describe('Linux packaging environment', () => {
  const parent = {
    PATH: 'build-tools', HTTPS_PROXY: 'http://proxy.example:8080',
    OCEAN_DESKTOP_APP_ID: 'com.example.release', OCEAN_DESKTOP_UNSIGNED: '1',
    OCEAN_DESKTOP_AUTO_UPDATE_ENV: 'production', OCEAN_DESKTOP_UPDATE_CHANNEL: 'stable',
    OCEAN_DESKTOP_LINUX_UPDATE_URL: 'https://updates.example.com/ocean/linux',
    OCEAN_DESKTOP_MANDATORY_UPDATE_CONFIG: 'invalid-json', CSC_LINK: 'missing.p12',
    DOWNLOAD_PROD_COS_SECRET_KEY: 'unused-secret',
  }

  it('selects local unsigned defaults without release settings', () => {
    expect(localLinuxPackageEnvironment(parent)).toEqual({
      PATH: parent.PATH, HTTPS_PROXY: parent.HTTPS_PROXY,
      OCEAN_DESKTOP_APP_ID: 'app.ocean.chat', OCEAN_DESKTOP_UNSIGNED: '1',
    })
  })

  it('keeps only Linux release settings and defaults the app id, deployment and channel', () => {
    expect(linuxReleasePackageEnvironment(parent)).toEqual({
      PATH: parent.PATH, HTTPS_PROXY: parent.HTTPS_PROXY,
      OCEAN_DESKTOP_APP_ID: 'com.example.release', OCEAN_DESKTOP_AUTO_UPDATE_ENV: 'production',
      OCEAN_DESKTOP_UPDATE_CHANNEL: 'stable', OCEAN_DESKTOP_UNSIGNED: '0',
      OCEAN_DESKTOP_LINUX_UPDATE_URL: 'https://updates.example.com/ocean/linux',
    })
    expect(linuxReleasePackageEnvironment({})).toMatchObject({
      OCEAN_DESKTOP_APP_ID: 'app.ocean.chat', OCEAN_DESKTOP_AUTO_UPDATE_ENV: 'production',
      OCEAN_DESKTOP_UPDATE_CHANNEL: 'nightly', OCEAN_DESKTOP_UNSIGNED: '0',
    })
  })

  it('validates a Linux release without Windows or macOS signing configuration', () => {
    const environment = linuxReleasePackageEnvironment({})
    expect(() => { validateDesktopPackageEnvironment(environment, { platform: 'linux', arch: 'x64' }) }).not.toThrow()
    expect(() => { validateDesktopPackageEnvironment(localLinuxPackageEnvironment({}), { platform: 'linux', arch: 'x64' }, { unsigned: true }) }).not.toThrow()
    expect(loadDesktopPackageEnvironment('linux', { OCEAN_DESKTOP_UNSIGNED: '1' }, 'missing-settings', { unsigned: true }))
      .toMatchObject({ OCEAN_DESKTOP_UNSIGNED: '1' })
  })
})
