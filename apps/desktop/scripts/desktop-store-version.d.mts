/**
 * Convert a stable product version to the package version the Store requires.
 * @param productVersion - Version the package publishes.
 * @returns Four-part numeric package version.
 */
export function resolveStorePackageVersion(productVersion: string): string
