import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'tsdown'

const id = '@ocean/ocean-browser-control'
const hostExternal = [
  '@deepseek-ai/cordis',
  '@deepseek-ai/schemastery',
  '@ocean/ocean-agent',
  '@ocean/ocean-brand',
  '@ocean/ocean-browser-use',
  '@ocean/ocean-browser-use/brand',
  '@ocean/ocean-config-editor',
  '@ocean/ocean-error',
  '@ocean/ocean-experimental-browser-use-runtime',
  '@ocean/ocean-mcp-client',
  '@ocean/ocean-system-prompt',
  '@ocean/ocean-tools',
  'zod',
]
// The browser half requests the shell-seeded React and the static Client libraries it renders with.
const clientExternal = [
  'react', 'react/jsx-runtime', 'react-dom', '@deepseek-ai/cordis',
  '@ocean/ocean-client-store', '@ocean/ocean-client-ui-primitives',
]
const root = dirname(fileURLToPath(import.meta.url))

const configurations = [
  {
    name: `${id}/host`,
    entry: { index: 'src/index.ts', setup: 'src/registration.ts' },
    outDir: 'lib', format: ['esm'], platform: 'node', target: 'es2024',
    fixedExtension: false, dts: false, clean: false,
    deps: { neverBundle: hostExternal },
  },
  {
    name: `${id}/client`,
    entry: { client: 'src/client.jsx' },
    outDir: 'lib', format: 'cjs', platform: 'browser', target: 'es2022',
    dts: false, sourcemap: true, clean: false,
    // The shell's module table shares react, cordis and the client UI packages; these two are
    // host-plane constants with no runtime dependencies, so the browser face inlines them
    // instead of emitting a require() the page cannot resolve.
    deps: { neverBundle: clientExternal, alwaysBundle: ['@ocean/ocean-brand', '@ocean/ocean-error'] },
    define: { 'process.env.NODE_ENV': JSON.stringify(process.env.NODE_ENV ?? 'production') },
    outputOptions: {
      codeSplitting: false,
      banner: `window.__ModuleLoader__.load({ id: ${JSON.stringify(id)}, factory: (require) => {`,
      footer: 'return module.exports; } });',
      intro: 'var module = { exports: {} }; var exports = module.exports;',
    },
  },
]

// Host and browser artifact steps run independently in the Ocean build graph.
// A directly set process environment selects a face too, for local commands; unset keeps both.
export default defineConfig(({ env }) => {
  const face = process.env.OCEAN_BUILD_FACE ?? env?.OCEAN_BUILD_FACE
  if (face === undefined) return configurations
  if (face === 'host') return configurations.slice(0, 1)
  if (face === 'client') return configurations.slice(1)
  throw new Error(`Unknown Ocean build face: ${face}`)
})
