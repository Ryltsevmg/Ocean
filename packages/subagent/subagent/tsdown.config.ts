import { defineConfig } from 'tsdown'
import { staticLinked } from '../../client/tsdown.client.ts'

/**
 * Host face restates the plugin lib build, because a package-level config
 * replaces the root workspace layout for this package. Client face bundles the
 * browser-safe client module as the shell's statically linked workspace module:
 * `seed.ts` imports the `./client` specifier, so the roster requires the
 * staticLinked preset here.
 */
export default defineConfig(({ env }) => {
  if (env?.OCEAN_BUILD_FACE === 'client') {
    return staticLinked(import.meta.dirname, ['lib/types/client.js'])({ env })
  }
  return [
    {
      entry: ['lib/types/index.js'],
      outDir: 'lib',
      format: ['esm'],
      platform: 'node',
      target: 'es2024',
      fixedExtension: false,
      dts: false,
      clean: false,
    },
  ]
})
