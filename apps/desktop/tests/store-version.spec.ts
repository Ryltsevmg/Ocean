import { describe, expect, it } from 'vitest'
import { resolveStorePackageVersion } from '../scripts/desktop-store-version.mjs'

describe('Microsoft Store package version', () => {
  it('reserves the fourth part for the Store', () => {
    expect(resolveStorePackageVersion('1.1.3')).toBe('1.1.3.0')
    expect(resolveStorePackageVersion('12.0.0')).toBe('12.0.0.0')
  })

  it.each([
    ['0.1.6', 'major version 0'],
    ['1.2.3-alpha.1', 'prerelease'],
    ['1.2.3+build.1', 'build metadata'],
    ['1.2.3.4', 'is not a version'],
    ['1.2', 'is not a version'],
    ['1.70000.0', 'above 65535'],
  ])('rejects %s', (version, message) => {
    expect(() => resolveStorePackageVersion(version)).toThrow(message)
  })
})
