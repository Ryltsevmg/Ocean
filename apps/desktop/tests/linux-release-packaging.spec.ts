import { describe, expect, it } from 'vitest'
import { createElectronBuilderConfig } from '../scripts/electron-builder-config.mjs'

const RELEASE = {
  OCEAN_DESKTOP_APP_ID: 'app.ocean.chat',
  OCEAN_DESKTOP_LINUX_UPDATE_URL: 'https://updates.example.com/ocean/linux',
  OCEAN_DESKTOP_UPDATE_CHANNEL: 'nightly',
}

describe('Linux release electron-builder configuration', () => {
  it('adds the AppImage target, release feed, and no mandatory-policy metadata', () => {
    const config = createElectronBuilderConfig(RELEASE, 'linux', 'x64')
    expect(config.linux).toMatchObject({
      executableName: 'ocean', category: 'Development', target: ['AppImage', 'tar.gz'],
    })
    expect(config.appImage).toEqual({ artifactName: 'ocean-linux-${arch}.AppImage' })
    expect(config.publish).toEqual([{
      provider: 'generic', url: 'https://updates.example.com/ocean/linux/', channel: 'nightly',
    }])
    expect(config.extraMetadata).not.toHaveProperty('oceanMandatoryUpdatePolicy')
    expect(config.extraMetadata).toMatchObject({ oceanDesktopUpdateChannel: 'nightly' })
  })

  it('keeps local unsigned archives free of an update source and AppImage target', () => {
    const config = createElectronBuilderConfig({ ...RELEASE, OCEAN_DESKTOP_UNSIGNED: '1' }, 'linux', 'x64')
    expect(config.linux.target).toEqual(['tar.gz'])
    expect(config.publish).toBeNull()
    expect(config.extraMetadata).toMatchObject({ oceanDesktopUpdateChannel: 'nightly' })
  })

  it('rejects an HTTP or credentialed Linux release feed', () => {
    for (const value of ['http://updates.example.com/ocean', 'https://user:secret@updates.example.com/ocean']) {
      expect(() => createElectronBuilderConfig({ ...RELEASE, OCEAN_DESKTOP_LINUX_UPDATE_URL: value }, 'linux', 'x64'))
        .toThrow(/LINUX_UPDATE_URL/u)
    }
  })
})
