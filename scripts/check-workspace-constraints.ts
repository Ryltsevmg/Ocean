/**
 * Workspace package invariant checks for package-manager-independent quality
 * gates.
 *
 * Run: `tsx scripts/check-workspace-constraints.ts`.
 */

import { existsSync, globSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { load as loadYaml } from 'js-yaml'
import { hasTypertRemoteNavigation } from './publication-payload.ts'
import type { OceanBundleManifest } from '../packages/util/package-manifest/src/types.ts'
import { detailPath } from '../packages/util/plugin-detail/src/document.ts'
import { bundlePatchFiles } from '../packages/boot/app-boot/src/profile.ts'
import {
  PACKAGE_ASSET_EXPORT,
  PACKAGE_ASSET_EXPORT_TARGET,
  PACKAGE_ASSET_FILES_ENTRY,
} from '../packages/client/modules/src/assets.ts'
import { collectProjectReferenceFaceViolations } from './project-reference-faces.ts'

const root = resolve(import.meta.dirname, '..')
// Publication rules cover these package trees; dependency rules read all pnpm members.
const workspaceGlobs = [
  { dir: 'vendor', depth: 1 },
  { dir: 'packages', depth: 2 },
  { dir: 'native', depth: 1 },
  { dir: 'native/system/packages', depth: 1 },
  { dir: 'apps', depth: 1 },
] as const
const vendoredPackages = new Set([
  '@deepseek-ai/cordis',
  '@deepseek-ai/cosmokit',
  '@deepseek-ai/schemastery',
  '@deepseek-ai/cordis-plugin-loader',
  '@deepseek-ai/cordis-plugin-include',
  '@deepseek-ai/cordis-plugin-group',
  '@deepseek-ai/cordis-plugin-timer',
  '@deepseek-ai/cordis-plugin-hmr',
  '@deepseek-ai/cordis-plugin-logger-console',
])
const publicNativePackages = new Set([
  '@deepseek-ai/node-addon-system',
  '@deepseek-ai/node-addon-system-darwin-arm64',
  '@deepseek-ai/node-addon-system-darwin-x64',
  '@deepseek-ai/node-addon-system-linux-arm64',
  '@deepseek-ai/node-addon-system-linux-x64',
])
/** Public source home recorded in maintained package manifests. */
const publishedRepositoryUrl = 'git+https://github.com/Ryltsevmg/Ocean.git'
/** Ordinary directories whose packages this repository publishes: one release member each. */
const standardReleaseMemberDirectory = /^(?:packages\/[^/]+\/[^/]+|apps\/(?!desktop(?:-host)?$)[^/]+|vendor\/[^/]+)$/u
/** Installable application assembled by electron-builder rather than published to npm. */
const desktopApplicationDirectory = 'apps/desktop'
const localArtifactDirs = new Set(['node_modules'])
const appPackageFiles: Readonly<Record<string, readonly string[]>> = {
  // Only `prepack` stages `docs`; every other reader of this directory sees
  // whatever the checkout holds.
  '@ocean/ocean': ['lib/*.js', 'lib/*.js.map', 'lib/types/*.d.ts', 'lib/types/*.d.ts.map', 'docs', 'src'],
  '@ocean/ocean-desktop-host': [
    'lib/index.js', 'lib/cli.js',
  ],
  '@ocean/ocean-web-frontend': ['dist', 'src'],
}

/** The subset of package.json fields this constraint check cares about. */
export interface PackageManifest {
  name?: string
  version?: string
  private?: boolean
  type?: string
  main?: string
  types?: string
  bin?: string | Record<string, string>
  exports?: Record<string, ExportTarget | undefined>
  files?: string[]
  icon?: string
  publishConfig?: { access?: string }
  repository?: { type?: string; url?: string; directory?: string }
  peerDependencies?: Record<string, string>
  devDependencies?: Record<string, string>
  dependencies?: Record<string, string>
  optionalDependencies?: Record<string, string>
  ocean?: {
    bundle?: OceanBundleManifest
  }
}

/** Node package export target: a path, a fallback list, a conditional map, or an exclusion. */
export type ExportTarget = string | readonly ExportTarget[] | { readonly [condition: string]: ExportTarget | undefined } | null

/** One workspace manifest and its repo-relative path. */
export interface WorkspaceManifest {
  dir: string
  manifest: PackageManifest
}

function readJson(path: string): PackageManifest {
  return JSON.parse(readFileSync(path, 'utf8')) as PackageManifest
}

const rootManifest = readJson(join(root, 'package.json'))
const repositoryVersion = rootManifest.version
const nativeWorkspaceManifest = readJson(join(root, 'native/system/package.json'))
const nativeVersion = nativeWorkspaceManifest.version

/** Repo-relative dirs holding a package.json, walked to the configured depth. */
function packageDirs(base: string, depth: number): string[] {
  if (depth === 1) {
    return readdirSync(join(root, base), { withFileTypes: true })
      .filter(entry => entry.isDirectory())
      .filter(entry => !localArtifactDirs.has(entry.name))
      .filter(entry => existsSync(join(root, base, entry.name, 'package.json')))
      .map(entry => `${base}/${entry.name}`)
  }
  return readdirSync(join(root, base), { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .filter(entry => !localArtifactDirs.has(entry.name))
    .flatMap(group => packageDirs(`${base}/${group.name}`, depth - 1))
}

function workspaceManifests(): WorkspaceManifest[] {
  const manifests: WorkspaceManifest[] = [
    { dir: '.', manifest: rootManifest },
  ]

  for (const { dir: base, depth } of workspaceGlobs) {
    for (const dir of packageDirs(base, depth)) {
      manifests.push({ dir, manifest: readJson(join(root, dir, 'package.json')) })
    }
  }

  return manifests
}

/**
 * Read the root manifest and every member declared by pnpm-workspace.yaml.
 * @param repositoryRoot - repository or fixture root containing the workspace declaration.
 * @returns Manifests with normalized repository-relative directories.
 * @throws When the workspace declaration is invalid or matches no member manifests.
 */
export function readWorkspaceManifests(repositoryRoot: string): WorkspaceManifest[] {
  const config = loadYaml(readFileSync(join(repositoryRoot, 'pnpm-workspace.yaml'), 'utf8'))
  if (typeof config !== 'object' || config === null || !('packages' in config)
    || !Array.isArray(config.packages) || config.packages.length === 0
    || !config.packages.every((member: unknown): member is string => typeof member === 'string' && member.length > 0)) {
    throw new Error('pnpm-workspace.yaml: packages must be a non-empty list of workspace patterns')
  }
  const patterns = config.packages.filter(member => !member.startsWith('!')).map(member => `${member}/package.json`)
  const exclude = config.packages.filter(member => member.startsWith('!')).map(member => `${member.slice(1)}/package.json`)
  const paths = globSync(patterns, {
    cwd: repositoryRoot,
    exclude: ['**/node_modules/**', '**/.git/**', ...exclude],
  }).map(path => path.replaceAll('\\', '/'))
  if (paths.length === 0) throw new Error('pnpm-workspace.yaml: packages matched no workspace manifests')
  return [...new Set(['package.json', ...paths])].sort().map(path => ({
    dir: dirname(path).replaceAll('\\', '/'),
    manifest: readJson(join(repositoryRoot, path)),
  }))
}

const helperEntries: Readonly<Record<string, readonly [entry: string, runtime: string]>> = {
  '@ocean/ocean-tools': ['pipeline', 'pipeline'],
  '@ocean/ocean-mcp-client': ['review', 'review'],
  '@ocean/ocean-agent-team': ['types', 'types/types'],
  '@ocean/ocean-workspace': ['presets', 'types/presets'],
}

const packageFileExtras: Readonly<Record<string, readonly string[]>> = {
  // Tools entry points share error classes and invocation stages through runtime chunks.
  '@ocean/ocean-tools': ['lib/pipeline.js', 'lib/shared-*.js'],
  // The manager and MCP plugin share the same connection cells and review scope.
  '@ocean/ocean-mcp-client': ['lib/review.js', 'lib/shared-*.js'],
  '@ocean/ocean-tool-executor-ptc': ['lib/run-code.js', 'lib/_chunks/*.js'],
  '@ocean/ocean-client-connection': ['lib/device.js', 'lib/protocol.js'],
  '@ocean/ocean-api-gateway': ['lib/device.js'],
  '@ocean/ocean-client-file-upload': ['lib/protocol.js'],
  // Owned Worker bundles import this public bootstrap before their business entry.
  '@ocean/ocean-app-boot': ['lib/worker/profile-resolution-bootstrap.js'],
  // Statically linked client libraries keep their stylesheets next to the emitted
  // JavaScript, which imports them by relative path: the compile shell runs
  // them through its own CSS pipeline, so the sheets are published artifacts.
  // The glob covers whichever sheets a package emits; sourcemaps stay
  // unpublished, as everywhere else in the repository.
  '@ocean/ocean-client-ui-primitives': ['lib/**/*.css'],
  '@ocean/ocean-client-ui-dockkit': ['lib/**/*.css'],
  '@ocean/ocean-client-ui-sidebar-documentpreview': ['lib/client.*.js'],
  '@ocean/ocean-client-ui-sidebar-terminal': ['lib/client.*.js'],
  '@ocean/ocean-client-web': ['lib/**/*.css', 'lib/apply-injections.js'],
  '@ocean/ocean-client-ui-theme': ['lib/styles'],
  // The physical-key protocol is a public entry usable without the browser service.
  '@ocean/ocean-client-shortcuts': ['lib/protocol.js'],
  // Node profile configuration and process bootstraps have separate bundles.
  '@ocean/ocean-ptc-runtime-node': ['lib/configuration.js', 'lib/process.js', 'lib/persistent-process.js'],
  // Creator's composition guidance travels with the declaration package.
  '@ocean/ocean-agent-preset': ['skills'],
  // The Web Host mounts the default-off settings owner independently of the
  // delegation-tool instances.
  '@ocean/ocean-tool-subagent': ['lib/model-selection-settings.js'],
  // The JSONL backend resolves its private verification Worker relative to
  // import.meta.url; it is shipped without a public package subpath.
  '@ocean/ocean-session-persistence-jsonl': ['lib/worker.cjs'],
  // The argv-prefix runner entry ships beside the lib as its own bundle;
  // sandbox-local resolves it through the package's ./runner export. tsdown
  // also shares its generated FFI code through a hashed runtime chunk.
  '@ocean/ocean-sandbox-windows-acl': ['lib/runner.js', 'lib/types-*.js', 'assets'],
  '@ocean/ocean-skill-office': ['assets'],
  '@ocean/ocean-subprocess': ['lib/control.js'],
  // SSH launches a private helper and shares wire definitions and TLS setup
  // between that helper and the connection owner.
  '@ocean/ocean-ssh': [
    'lib/helper.js', 'lib/protocol.js', 'lib/schemas.js',
    'lib/protocol-*.js', 'lib/schemas-*.js', 'lib/stream-security-*.js',
  ],
  // Ordinary native containment ships a path-loaded runner and its shared
  // runner chunk beside the existing node-pty permission repair.
  '@ocean/ocean-subprocess-local': [
    'lib/runner.js',
    'lib/runner-*.js',
    'lib/output.js',
    'scripts/ensure-spawn-helper.mjs',
  ],
  // Startup and runtime share the advertised URL parser and the Tailscale HTTPS
  // setup through one hashed chunk that tsdown names after either module.
  '@ocean/ocean-web-app': ['lib/public-url-*.js', 'lib/tailscale-*.js'],
  // The headless entry and its startup row share the JSON projection code
  // through a hashed tsdown chunk; both import it by relative path.
  '@ocean/ocean-headless': ['lib/json-stream-*.js'],
  // The package entry and its startup row share the Git facade through a hashed tsdown chunk.
  '@ocean/ocean-workspace-changes': ['lib/git-facade-*.js'],
  // Optional bundles ship their own Loader patch beside the package.
  '@ocean/ocean-auto-review': ['cordis.patch.yml'],
  '@ocean/ocean-experimental-tool-worktree': ['cordis.patch.yml'],
  // The computer-use family ships native drivers, their build sources and licences, and the shared guide.
  '@ocean/ocean-browser-control': ['lib/setup.js', 'lib/setup-*.js', 'lib/config-*.js', 'lib/client.cjs', 'lib/client.cjs.map'],
  '@ocean/ocean-cua': [
    'assets/computer-use.md', 'lib/remote-types.js', 'lib/api.js', 'lib/bridge.js', 'lib/native-client.js', 'lib/protocol.js',
    'lib/config.js', 'lib/native-schema.js', 'lib/native-build.js', 'lib/guidance.js', 'lib/provider.js',
  ],
  '@ocean/ocean-cua-linux': ['native/*.py'],
  '@ocean/ocean-experimental-cua-macos': [
    'native/Package.swift', 'native/Info.plist', 'native/OceanComputerUse.icns', 'native/build_app.py', 'native/Sources',
    'native/tests/swift', 'native/tests/test_swift.py', 'native/LICENSE.cua-driver', 'native/LICENSE.computer-use-icon',
    'native/upstream.json', 'native/README.md', 'native/README.zh.md', 'native/protocol.schema.json',
  ],
  '@ocean/ocean-cua-windows': ['native/bin'],
  // The inspector ships its DevTools bundle, worker, and hashed client chunks.
  '@ocean/ocean-experimental-inspector': ['lib/client.*.js', 'lib/worker.js', 'lib/devtools/**'],
  // The local recognizer ships its runtime asset manifest.
  '@ocean/ocean-experimental-speech-to-text-sensevoice': ['runtime/assets.json'],
}

function sameStringList(actual: readonly string[] | undefined, expected: readonly string[]): boolean {
  return !!actual && actual.length === expected.length && actual.every((value, index) => value === expected[index])
}

/**
 * List the publication entries that locale `meta.detail` documents need: the top-level directory holding
 * each document and its images.
 * @param packageDir - absolute package directory.
 * @returns sorted, deduplicated entries.
 * @throws Error when a declared document is not a package-relative Markdown file in a subdirectory or does not exist,
 * so a typo cannot publish a directory that holds no document.
 */
export function detailDocumentFiles(packageDir: string): readonly string[] {
  const entries = new Set<string>()
  for (const file of globSync('locale/*.json', { cwd: packageDir })) {
    let meta: unknown
    try {
      meta = (JSON.parse(readFileSync(join(packageDir, file), 'utf8')) as { meta?: unknown } | null)?.meta
    } catch (error: unknown) {
      // SyntaxError: verify-package-meta reports malformed locale files; this check only adds publication entries.
      void error
      continue
    }
    const label = `${join(packageDir, file)}: meta.detail`
    const detail = detailPath(typeof meta === 'object' && meta !== null ? (meta as { detail?: unknown }).detail : undefined, label)
    if (detail === undefined) continue
    const slash = detail.indexOf('/')
    if (slash < 0) throw new Error(`${label} ${JSON.stringify(detail)} must name a file in a subdirectory such as docs/`)
    if (!existsSync(join(packageDir, detail))) throw new Error(`${label} ${JSON.stringify(detail)} does not exist`)
    entries.add(detail.slice(0, slash))
  }
  return [...entries].sort()
}

/**
 * Compute canonical publication patterns, including declared and exported icon paths, exported locale JSON resources,
 * detail documents, and the built package-asset directory when `exports["./assets/*"]` targets it.
 * @param manifest - workspace package manifest.
 * @param detailFiles - entries from {@link detailDocumentFiles}.
 * @returns the icon, deduplicated locale targets, and detail documents followed by runtime, package-asset, and declaration payloads.
 */
export function expectedOceanPackageFiles(manifest: PackageManifest, detailFiles: readonly string[] = []): readonly string[] {
  const localeFiles = new Set<string>()
  for (const resource of Object.keys(manifest.exports ?? {})) {
    if (!/^\.\/(?:.+\/)?locale\/[^/]+\.json$/u.test(resource)) continue
    const target = exportDefault(manifest, resource)
    if (target?.startsWith('./') && target.endsWith('.json')) localeFiles.add(target.slice(2))
  }
  const browserClient = exportDefault(manifest, './client')
  const bundle = manifest.ocean?.bundle
  const bundleFiles = bundle === undefined ? [] : bundlePatchFiles(bundle).map(file => file.replace(/^\.\//, ''))
  const extras = [
    ...bundleFiles,
    ...(manifest.name ? packageFileExtras[manifest.name] ?? [] : []),
  ]
  const targets = (value: ExportTarget | undefined): string[] => typeof value === 'string' ? [value]
    : typeof value === 'object' && value !== null ? Object.values(value).flatMap(targets) : []
  const icons = [
    ...typeof manifest.icon === 'string' ? [manifest.icon.replace(/^\.\//u, '')] : [],
    ...Object.entries(manifest.exports ?? {}).filter(([key]) => /^\.\/(?:.+\/)?icon$/u.test(key))
      .flatMap(([, target]) => targets(target)).filter(icon => icon.startsWith('./')).map(icon => icon.slice(2)),
  ]
  return [
    ...new Set(icons),
    ...[...localeFiles].sort(),
    ...detailFiles,
    'lib/index.js',
    ...manifest.bin ? ['lib/bin.js'] : [],
    // Worker-thread packages ship a CJS worker entry; the browser worker
    // bundle is an ES module a page loads with `new Worker(type: 'module')`.
    // Keyed on the artifact path, like ./client below.
    ...exportDefault(manifest, './worker') === './lib/worker.cjs' ? ['lib/worker.cjs'] : [],
    ...exportDefault(manifest, './worker') === './lib/worker.js' ? ['lib/worker.js'] : [],
    // Only physical browser bundles need a publication entry; a ./client
    // subpath may instead expose a browser-safe emitted source tree.
    ...browserClient === './lib/client.js' ? ['lib/client.js'] : [],
    ...browserClient === './lib/client.browser.js' ? ['lib/client.browser.js'] : [],
    ...exportCondition(manifest, './client', 'node') === './lib/client.node.js' ? ['lib/client.node.js'] : [],
    ...exportDefault(manifest, PACKAGE_ASSET_EXPORT) === PACKAGE_ASSET_EXPORT_TARGET ? [PACKAGE_ASSET_FILES_ENTRY] : [],
    // runtime's shell-held loader subpath ships as its own bundle beside the client half.
    ...exportDefault(manifest, './loader') === './lib/loader.js' ? ['lib/loader.js'] : [],
    // A store subpath ships its own bundle (single-entry builds; no shared chunk).
    ...exportDefault(manifest, './store') === './lib/store/index.js' ? ['lib/store/index.js'] : [],
    // A surface bundle's startup row is its own bundle: the Loader imports it
    // as a row module, so it cannot ride inside the package entry.
    ...exportDefault(manifest, './startup') === './lib/startup.js' ? ['lib/startup.js'] : [],
    ...extras,
    // Subpaths whose runtime default is the tsc-emitted tree (lib/types/*.js —
    // browser-safe source channels rehomed off src so plain Node can import
    // them without type stripping) publish the emitted JS alongside the
    // declarations.
    ...usesEmittedTreeDefaults(manifest) ? ['lib/types/**/*.js'] : [],
    'lib/types/**/*.d.ts',
    // A published declaration map plus `src` lets a consumer editor open the
    // implementation behind an exported declaration, and lets a plugin author
    // read it without a repository checkout.
    'lib/types/**/*.d.ts.map',
    // Every emitted map ships beside the JavaScript it describes, so a stack
    // frame or a debugger session resolves into the published `src`.
    'lib/**/*.js.map',
    ...hasExportPair(manifest, './typert', './lib/typert.host.d.ts', './lib/typert.host.js')
      ? ['lib/typert.host.js', 'lib/typert.host.d.ts']
      : [],
    ...hasExportPair(manifest, './client/typert', './lib/typert.client.d.ts', './lib/typert.client.js')
      ? ['lib/typert.client.js', 'lib/typert.client.d.ts']
      : [],
    ...hasTypertRemoteNavigation(manifest)
      // The generated Remote declaration carries a `sourceMappingURL` its map
      // resolves, and that map resolves the Host method through `src`.
      ? ['lib/typert.remote-client.js', 'lib/typert.remote-client.d.ts', 'lib/typert.remote-client.d.ts.map']
      : [],
    'src',
  ]
}

/** Fields of a conditional export; scalar and list targets have no named conditions. */
function exportFields(value: ExportTarget | undefined): { readonly [condition: string]: ExportTarget | undefined } | undefined {
  return typeof value !== 'object' || value === null || isExportList(value) ? undefined : value
}

function isExportList(value: ExportTarget): value is readonly ExportTarget[] {
  return Array.isArray(value)
}

/** Whether one conditional export exactly names the generated runtime and declaration pair. */
function hasExportPair(
  manifest: PackageManifest,
  subpath: string,
  types: string,
  runtime: string,
): boolean {
  const entry = exportFields(manifest.exports?.[subpath])
  return entry?.types === types && entry.default === runtime
}

/** Runtime target of an export entry: conditional `default`, or the bare-string shorthand. */
function exportDefault(manifest: PackageManifest, subpath: string): string | undefined {
  const entry = manifest.exports?.[subpath]
  if (typeof entry === 'string') return entry
  const target = exportFields(entry)?.default
  return typeof target === 'string' ? target : undefined
}

/** Exact named condition target of an export entry. */
function exportCondition(manifest: PackageManifest, subpath: string, condition: string): string | undefined {
  const target = exportFields(manifest.exports?.[subpath])?.[condition]
  return typeof target === 'string' ? target : undefined
}

/** Whether any export's runtime default points into the tsc-emitted lib/types tree. */
function usesEmittedTreeDefaults(manifest: PackageManifest): boolean {
  return Object.keys(manifest.exports ?? {}).some(subpath =>
    exportDefault(manifest, subpath)?.startsWith('./lib/types/') === true)
}

function isReleaseMemberDirectory(dir: string): boolean {
  // The SSH carrier is distributed as executable archives, never as an npm application.
  if (dir === 'packages/ssh/ssh-helper-runtime') return false
  return standardReleaseMemberDirectory.test(dir)
}

/**
 * Require a ocean-family manifest to carry the workspace version.
 *
 * The ocean release sequence publishes packages/ and apps/ members and every
 * private ocean package on one shared version, written by `release:ocean` and
 * shared with the workspace root. This name test is that boundary: it covers
 * the family wherever the manifest lives, so apps/ members cannot drift with
 * only the release lane noticing.
 * @param manifest - the workspace package manifest.
 * @param expected - the version every ocean-family manifest must carry (the root's).
 * @returns one violation naming the manifest and the expected version, or
 * undefined when the manifest is compliant or not in the family.
 */
export function checkOceanFamilyVersion(manifest: PackageManifest, expected: string | undefined): string | undefined {
  const name = manifest.name
  if (name !== '@ocean/ocean' && name?.startsWith('@ocean/ocean-') !== true) return undefined
  if (manifest.version !== expected) {
    return `${name}: package.json version must match root version ${expected ?? '(missing)'}`
  }
  return undefined
}

/**
 * Check one workspace manifest against publication and ocean-package policy.
 * @param workspace - package directory and parsed manifest.
 * @returns path-qualified policy violations.
 */
export function checkWorkspaceManifest({ dir, manifest }: WorkspaceManifest): string[] {
  const errors: string[] = []
  const label = manifest.name ?? dir
  const familyVersionError = checkOceanFamilyVersion(manifest, repositoryVersion)
  if (familyVersionError !== undefined) errors.push(familyVersionError)
  const isNativePackageDir = dir.startsWith('native/system/packages/')
  const isPublicNativePackage = isNativePackageDir
    && manifest.name !== undefined
    && publicNativePackages.has(manifest.name)

  if (isPublicNativePackage) {
    if (manifest.private === true) {
      errors.push(`${label}: published Landlock package must not set "private": true`)
    }
    if (manifest.publishConfig?.access !== 'public') {
      errors.push(`${label}: published Landlock package must set publishConfig.access to "public"`)
    }
    const expectedDirectory = dir
    if (manifest.repository?.type !== 'git'
      || manifest.repository.url !== publishedRepositoryUrl
      || manifest.repository.directory !== expectedDirectory) {
      errors.push(`${label}: published Landlock package repository must use ${publishedRepositoryUrl} with directory ${expectedDirectory}`)
    }
  } else if (isReleaseMemberDirectory(dir)) {
    // Release members state that they are publishable: npm refuses a private
    // package, and the repository field is how a consumer finds the source of
    // the package it installed.
    //
    // Access is per release sequence, not per scope: the vendored framework and
    // the Landlock packages publish publicly because outside consumers install
    // them, and the ocean family published publicly with its own sequence on
    // 2026-08-13. No publish path passes `--access`; each packed manifest declares
    // it, and this gate requires every release member to be public.
    if (manifest.private === true) {
      errors.push(`${label}: release member must not set "private": true`)
    }
    if (manifest.publishConfig?.access !== 'public') {
      errors.push(`${label}: release member must set publishConfig.access to "public"`)
    }
    if (manifest.repository?.type !== 'git'
      || manifest.repository.url !== publishedRepositoryUrl
      || manifest.repository.directory !== dir) {
      errors.push(`${label}: release member repository must use ${publishedRepositoryUrl} with directory ${dir}`)
    }
  } else if (manifest.private !== true) {
    errors.push(`${label}: package.json must set "private": true`)
  }

  if (manifest.name && vendoredPackages.has(manifest.name)) {
    return errors
  }

  if (dir.startsWith('apps/') && dir !== desktopApplicationDirectory && manifest.name?.startsWith('@ocean/')) {
    const expectedFiles = appPackageFiles[manifest.name]
    if (expectedFiles === undefined) {
      errors.push(`${label}: app package has no publication files policy`)
    } else if (!sameStringList(manifest.files, expectedFiles)) {
      errors.push(`${label}: package.json files must be ${JSON.stringify(expectedFiles)}`)
    }
  }

  if (isNativePackageDir) {
    if (!isPublicNativePackage) {
      errors.push(`${label}: unexpected package in the public Landlock package family`)
    }
    if (manifest.version !== nativeVersion) {
      errors.push(`${label}: package.json version must match native workspace version ${nativeVersion ?? '(missing)'}`)
    }
  }

  if (dir.startsWith('packages/') && manifest.name?.startsWith('@ocean/ocean-')) {
    const peer = manifest.peerDependencies?.['@deepseek-ai/cordis']
    const dev = manifest.devDependencies?.['@deepseek-ai/cordis']

    if (!peer) errors.push(`${label}: @deepseek-ai/cordis must be a peerDependency`)
    if (!dev) errors.push(`${label}: @deepseek-ai/cordis must also be a devDependency`)
    if (peer && dev && peer !== dev) {
      errors.push(`${label}: @deepseek-ai/cordis peer (${peer}) and dev (${dev}) ranges must match`)
    }
    if (manifest.type !== 'module') {
      errors.push(`${label}: package.json must set "type": "module"`)
    }
    if (manifest.main !== 'lib/index.js') {
      errors.push(`${label}: package.json must set "main": "lib/index.js"`)
    }
    if (manifest.types !== 'lib/types/index.d.ts') {
      errors.push(`${label}: package.json must set "types": "lib/types/index.d.ts"`)
    }
    const rootEntry = exportFields(manifest.exports?.['.'])
    if (rootEntry?.types !== './lib/types/index.d.ts') {
      errors.push(`${label}: package.json exports["."].types must be "./lib/types/index.d.ts"`)
    }
    if (rootEntry?.default !== './lib/index.js') {
      errors.push(`${label}: package.json exports["."].default must be "./lib/index.js"`)
    }
    const helper = helperEntries[manifest.name]
    if (helper) {
      const [entry, runtime] = helper
      if (!hasExportPair(manifest, `./${entry}`, `./lib/types/${entry}.d.ts`, `./lib/${runtime}.js`)) {
        errors.push(`${label}: exports["./${entry}"] must expose lib/types/${entry}.d.ts and lib/${runtime}.js`)
      }
    }
    if (manifest.name === '@ocean/ocean-tool-executor-ptc'
      && !hasExportPair(manifest, './run-code', './lib/types/run-code.d.ts', './lib/run-code.js')) {
      errors.push(`${label}: exports["./run-code"] must expose lib/types/run-code.d.ts and lib/run-code.js`)
    }
    const transportEntries = manifest.name === '@ocean/ocean-client-connection' ? ['device', 'protocol']
      : manifest.name === '@ocean/ocean-api-gateway' ? ['device']
        : manifest.name === '@ocean/ocean-client-file-upload' ? ['protocol'] : []
    for (const entry of transportEntries) {
      if (!hasExportPair(manifest, `./${entry}`, `./lib/types/${entry}.d.ts`, `./lib/${entry}.js`)) {
        errors.push(`${label}: exports["./${entry}"] must expose lib/types/${entry}.d.ts and lib/${entry}.js`)
      }
    }
    const expectedFiles = expectedOceanPackageFiles(manifest, detailDocumentFiles(join(root, dir)))
    if (!sameStringList(manifest.files, expectedFiles)) {
      errors.push(`${label}: package.json files must be ${JSON.stringify(expectedFiles)}`)
    }
  }

  return errors.map(error => `${relative(root, join(root, dir, 'package.json'))}: ${error}`)
}

/**
 * Enforce `packages/<group>/<pkg>`: groups are open-named containers without a
 * package.json, and packages may be neither flat nor more deeply nested.
 */
function checkHierarchyShape(): string[] {
  const errors: string[] = []
  const packagesRoot = join(root, 'packages')
  for (const group of readdirSync(packagesRoot, { withFileTypes: true })) {
    if (!group.isDirectory()) continue
    const groupRel = join('packages', group.name)
    if (existsSync(join(packagesRoot, group.name, 'package.json'))) {
      errors.push(`${groupRel}: a group dir must not contain a package.json — packages live at packages/<group>/<pkg>, not directly under packages/`)
      continue
    }
    for (const pkg of readdirSync(join(packagesRoot, group.name), { withFileTypes: true })) {
      if (!pkg.isDirectory()) continue
      if (localArtifactDirs.has(pkg.name)) continue
      const pkgRel = join(groupRel, pkg.name)
      if (!existsSync(join(packagesRoot, group.name, pkg.name, 'package.json'))) {
        errors.push(`${pkgRel}: expected a package here (no package.json found) — the hierarchy is exactly packages/<group>/<pkg>, no deeper nesting`)
      }
    }
  }
  return errors
}

function checkRepositoryVersion(): string[] {
  // The root carries the ocean release family's version, so a prerelease such as
  // 0.0.1-rc.1 is a valid state between `release:ocean` and its publication.
  if (repositoryVersion && /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(repositoryVersion)) return []
  return ['package.json: version must be X.Y.Z with an optional prerelease segment']
}

/** Dependency sections whose ranges reach a published tarball or a local install. */
const dependencySections = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'] as const

/**
 * Require exact OCEAN ranges, tilde vendor/native ranges, and the workspace protocol elsewhere.
 *
 * A hand-written range says nothing about the version the workspace actually
 * carries, and `pnpm pack` leaves it alone: `^0.0.1` published from version
 * `0.0.2` names a version that does not exist. The protocol makes pack
 * substitute the member's real version. Dependency targets determine the range,
 * regardless of the consuming manifest's name or directory.
 * @param manifests - every workspace manifest.
 * @returns One error per workspace reference with a disallowed range.
 */
export function checkWorkspaceProtocol(manifests: readonly WorkspaceManifest[]): string[] {
  const members = new Set(manifests.map(entry => entry.manifest.name).filter(name => name !== undefined))
  const vendors = new Set(manifests.filter(entry => entry.dir.startsWith('vendor/')
    || entry.dir === 'native/system' || entry.dir.startsWith('native/system/packages/')).map(entry => entry.manifest.name))
  const errors: string[] = []
  for (const { dir, manifest } of manifests) {
    for (const section of dependencySections) {
      for (const [name, range] of Object.entries(manifest[section] ?? {})) {
        if (!members.has(name)) continue
        const expected = name === '@ocean/ocean' || name.startsWith('@ocean/ocean-')
          ? 'workspace:*'
          : vendors.has(name) ? 'workspace:~' : undefined
        if (expected !== undefined ? range === expected : range.startsWith('workspace:')) continue
        errors.push(`${manifest.name ?? dir}: ${section}.${name} must use ${expected ?? 'the workspace: protocol'}, got ${range}`)
      }
    }
  }
  return errors
}

/** Run the repository constraint gate. */
export function main(): void {
  const manifests = readWorkspaceManifests(root)
  const errors = [
    ...checkRepositoryVersion(),
    ...workspaceManifests().flatMap(checkWorkspaceManifest),
    ...checkWorkspaceProtocol(manifests),
    ...checkHierarchyShape(),
    ...collectProjectReferenceFaceViolations(root),
  ]
  if (errors.length > 0) {
    console.error(errors.join('\n'))
    process.exitCode = 1
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main()
