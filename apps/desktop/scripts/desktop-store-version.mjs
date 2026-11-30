/**
 * Resolve the Microsoft Store package version for the Desktop product.
 *
 * The Store reads four numeric parts and reserves the fourth for its own
 * sequencing, so a package carries `<major>.<minor>.<patch>.0`. Prerelease
 * identifiers cannot be represented: the Store compares numeric parts only, so
 * two prereleases of one patch would compare equal and the later submission
 * would be rejected. Successive submissions increment a numeric part instead.
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { parse } from 'semver'

/** Largest value Windows accepts in a package version part. */
const MAX_VERSION_PART = 65535

/**
 * Convert a stable product version to the package version the Store requires.
 * @param {string} productVersion - Version the package publishes.
 * @returns {string} Four-part numeric package version.
 */
export function resolveStorePackageVersion(productVersion) {
  const parsed = parse(productVersion, { loose: false })
  if (parsed === null) throw new Error(`desktop store: ${productVersion} is not a version`)
  if (parsed.build.length > 0) throw new Error(`desktop store: ${productVersion} cannot carry build metadata`)
  if (parsed.prerelease.length > 0) {
    throw new Error(`desktop store: ${productVersion} is a prerelease; a Store package needs a stable version because the fourth part is reserved and prereleases compare equal`)
  }
  const parts = [parsed.major, parsed.minor, parsed.patch]
  if (parts[0] === 0) throw new Error(`desktop store: ${productVersion} must start at 1; Windows rejects package major version 0`)
  if (parts.some(part => part > MAX_VERSION_PART)) {
    throw new Error(`desktop store: ${productVersion} has a part above ${MAX_VERSION_PART}; Windows rejects it`)
  }
  return `${parts.join('.')}.0`
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === import.meta.filename) {
  const product = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  console.log(resolveStorePackageVersion(product.version))
}
