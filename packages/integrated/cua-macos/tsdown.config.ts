/**
 * Host bundle configuration for `@ocean/ocean-experimental-cua-macos`.
 *
 * Bundles the per-file compiler output into `lib/index.js` so the module's
 * `import.meta.url` sits at the package's `lib/` root: the native preparation
 * resolves `native/bin` relative to that location, which a re-export shim in
 * `lib/types/` would misplace.
 */
import type { UserConfig } from 'tsdown'

const config: UserConfig = {
  entry: { index: 'lib/types/index.js' },
  outDir: 'lib',
  format: ['esm'],
  platform: 'node',
  target: 'es2024',
  fixedExtension: false,
  dts: false,
  clean: false,
}

export default config