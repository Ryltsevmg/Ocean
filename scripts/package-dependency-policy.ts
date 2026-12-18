/** Explicit exceptions and Host packages for the published dependency policy. */

/** Packages treated as Client/Host packages without declaring `ocean.client`. */
const CLIENT_FACE_INCLUDE: readonly string[] = []

/** Packages exempted from automatic Client/Host treatment despite declaring `ocean.client`. */
const CLIENT_FACE_EXCLUDE: readonly string[] = [
  '@ocean/ocean-api-session-controller',
  '@ocean/ocean-api-workspace-controller',
]

/** Host-only packages whose peer relays are deliberately flattened. */
const HOST_DEPENDENCY_PACKAGES: readonly string[] = [
  '@ocean/ocean-llm',
  '@ocean/ocean-session',
]

/** Required Cordis services whose Host imports are type-only. */
const REQUIRED_SERVICE_PEERS = {
  '@ocean/ocean-api-terminal-controller': ['@ocean/ocean-subprocess'],
} as const satisfies Readonly<Record<string, readonly string[]>>

/** Development-only package relationships not represented by source imports. */
const CONFIGURATION_ONLY_DEV_DEPENDENCIES = {
  '@ocean/ocean-client-locale': ['@ocean/ocean-api-remotes'],
  '@ocean/ocean-client-ui-conversation': [
    '@ocean/ocean-api-remotes',
    '@ocean/ocean-client-ui-workspace',
  ],
  '@ocean/ocean-client-ui-model-selection': ['@ocean/ocean-client-ui-input-trigger'],
  '@ocean/ocean-client-ui-sidebar': ['@ocean/ocean-client-ui-workspace'],
  '@ocean/ocean-client-ui-subagent': ['@ocean/ocean-client-ui-input-trigger'],
  '@ocean/ocean-client-ui-theme': ['@ocean/ocean-api-remotes'],
  '@ocean/ocean-client-ui-tool': ['@ocean/ocean-api-remotes'],
} as const satisfies Readonly<Record<string, readonly string[]>>

/** Workspace packages whose complete runtime surface is safe across duplicate installations. */
const DUPLICATE_SAFE_PACKAGES: readonly string[] = [
  '@ocean/ocean-brand',
  '@ocean/ocean-lazy-require',
  '@ocean/ocean-typert-protocol',
  '@ocean/ocean-util-code-language',
  '@ocean/ocean-util-crypto',
  '@ocean/ocean-util-values',
]

/**
 * Runtime exports whose values remain valid when npm installs another package copy.
 * New entries are forbidden by default. Automated agents must not add an
 * exception; every addition requires explicit human review and a dedicated,
 * prominent heading in the pull request description.
 */
const SAFE_HOST_DEPENDENCY_EXPORTS = {
  '@ocean/ocean-credentials': ['credentialKey'],
  '@ocean/ocean-deque': ['Deque'],
  // Reviewed with the 1.4.1 release: brand constructors, validators, configuration schemas, and
  // factories that hold no state across copies; NodePtcRuntime is instantiated by its importer only.
  '@ocean/ocean-attachment': ['admitEncodedImages'],
  '@ocean/ocean-browser-use/brand': ['BrowserUseProviderName'],
  '@ocean/ocean-computer-use/brand': ['ComputerUseProviderName'],
  '@ocean/ocean-mcp-client': ['createMcpToolDefinition'],
  '@ocean/ocean-ptc-runtime-node': ['default'],
  '@ocean/ocean-ptc-runtime-node/configuration': ['resolvePersistentExecution'],
  '@ocean/ocean-session': ['pluginRecordOf'],
  '@ocean/ocean-storage-domain': ['defineDomain'],
  '@ocean/ocean-timeout': ['MAX_TIMER_DELAY_MS', 'deadline'],
  '@ocean/ocean-tool-executor-ptc/run-code': ['RunCodeConfig', 'createRunCodeTool'],
  // Reviewed with the 1.4.1 release: the stateless checkout record schema that both the writer and its readers validate with.
  '@ocean/ocean-experimental-worktree/records': ['createdWorktreeSchema'],
  // Builds a dispatcher from the resolved proxy policy; the caller owns and closes it.
  '@ocean/ocean-llm': ['callConfigEquals'],
  '@ocean/ocean-session-format': ['sessionFormatLogFilename'],
  // Both operate only on the caller's subprocess service and handle; the module memoizes only the binary path.
  '@ocean/ocean-util-ripgrep': ['readRipgrepLines', 'spawnRipgrep'],
  '@deepseek-ai/schemastery': ['default'],
} as const satisfies HostDependencyExports

/** Runtime exports that require every consumer to resolve the provider's shared peer instance. */
const PEER_REQUIRED_HOST_EXPORTS = {
  // The tool registry and every subclass rely on `instanceof` against one HarnessError class.
  '@ocean/ocean-error': ['HarnessError'],
  '@ocean/ocean-scope': ['carrierKeyOf', 'createScope', 'scopeOf', 'scopeTarget'],
  // appendPluginRecord writes through the Session class's private log; pluginRecordOf is stateless.
  '@ocean/ocean-session': ['SESSION_FORMAT_VERSION'],
  '@ocean/ocean-session-persistence': ['SessionPersistenceNotFoundError'],
  // Reviewed with the 1.4.1 release: error classes checked with `instanceof`, and the in-process file lock.
  '@ocean/ocean-atomic-write': ['withFileLock'],
  '@ocean/ocean-fs': ['FsError'],
  '@ocean/ocean-user-questions': ['UserQuestionError'],
} as const satisfies HostDependencyExports

/** Exact import specifier to reviewed runtime exports. */
type HostDependencyExports = Readonly<Record<string, readonly string[]>>

/** Complete configurable input to package dependency classification. */
export interface PackageDependencyPolicy {
  readonly clientFaceInclude: readonly string[]
  readonly clientFaceExclude: readonly string[]
  readonly hostPackages: readonly string[]
  readonly requiredServicePeers?: Readonly<Record<string, readonly string[]>>
  readonly configurationOnlyDevDependencies: Readonly<Record<string, readonly string[]>>
  readonly duplicateSafePackages?: readonly string[]
  readonly safeHostDependencyExports: HostDependencyExports
  readonly peerRequiredHostExports: HostDependencyExports
}

/** Repository dependency policy consumed by verification and benchmarking. */
export const PACKAGE_DEPENDENCY_POLICY: PackageDependencyPolicy = {
  clientFaceInclude: CLIENT_FACE_INCLUDE,
  clientFaceExclude: CLIENT_FACE_EXCLUDE,
  hostPackages: HOST_DEPENDENCY_PACKAGES,
  requiredServicePeers: REQUIRED_SERVICE_PEERS,
  configurationOnlyDevDependencies: CONFIGURATION_ONLY_DEV_DEPENDENCIES,
  duplicateSafePackages: DUPLICATE_SAFE_PACKAGES,
  safeHostDependencyExports: SAFE_HOST_DEPENDENCY_EXPORTS,
  peerRequiredHostExports: PEER_REQUIRED_HOST_EXPORTS,
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Whether a package manifest declares a dynamically loaded Client entry. */
export function hasClientDeclaration(oceanField: unknown): boolean {
  return isRecord(oceanField) && Object.hasOwn(oceanField, 'client')
}
