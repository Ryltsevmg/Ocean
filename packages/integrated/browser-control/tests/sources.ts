/** Typed facade over browser-control's untyped JavaScript modules for tests. */
import type { Context } from '@deepseek-ai/cordis'

export interface ConnectionConfig {
  endpoint: string
  tokenFile: string
  browser: string
  allowedOrigins: string[]
  timeoutMs: number
  handoffTimeoutMs: number
  maxResponseBytes: number
}

export interface BrowserControlConfig extends ConnectionConfig {
  enabled: boolean
}

export interface ZodSchema {
  parse(input: unknown): unknown
  safeParse(input: unknown): { success: boolean }
}

export interface OperationInputs {
  navigate: ZodSchema
  snapshot: ZodSchema
  click: ZodSchema
  fill: ZodSchema
  handoff: ZodSchema
}

export interface BrowseFailure extends Error {
  code: string
}

export interface BrowseFailureConstructor {
  new (code: string, message: string, options?: ErrorOptions): BrowseFailure
}

export interface BrowseClient {
  execute(method: string, args: unknown, signal: AbortSignal): Promise<string>
  close(): Promise<void>
}

export interface ProbeObservation {
  instanceId: string
  pairingState: string | undefined
  browsers: { id: string; connected: boolean }[]
}

export interface BrowserLease {
  generation: number
  signal: AbortSignal
}

export interface BrowserLifecycleInstance {
  readonly blocked: boolean
  attach(close: () => unknown): BrowserLease
  release(lease: BrowserLease): Promise<void>
  run<T>(lease: BrowserLease, operation: (signal: AbortSignal) => Promise<T> | T): Promise<T>
  reconfigure<T>(validate: () => T, apply: (validated: T) => Promise<void>): Promise<void>
  dispose(): Promise<void>
}

export interface BrowserLifecycleConstructor {
  new (blocked?: boolean): BrowserLifecycleInstance
}

export interface RelayCandidate {
  kind: 'relay'
  port: number
  instanceId: string
}

export interface ProofOutcome {
  kind: 'proven' | 'token-invalid' | 'unreachable'
  pairingState?: string
  browsers?: { id: string; connected: boolean }[]
}

export interface DiscoveryOutcome {
  state: string
  candidates: RelayCandidate[]
  selected?: RelayCandidate
  proof?: string
  pairingState?: string
  browsers?: { id: string; connected: boolean }[]
}

export interface DiscoveryModule {
  listCandidatePorts: (dataRoot: string, stateRoot: string) => Promise<number[]>
  probeVersion: (port: number, timeoutMs: number, maxBytes: number, signal: AbortSignal) => Promise<RelayCandidate | { kind: 'unreachable' }>
  proveOwnership: (port: number, tokenFile: string, timeoutMs: number, maxBytes: number, signal: AbortSignal) => Promise<ProofOutcome>
  discoverRelays: (options: {
    dataRoot: string
    stateRoot: string
    tokenFile: string
    timeoutMs: number
    maxBytes: number
    port?: number
    signal: AbortSignal
  }) => Promise<DiscoveryOutcome>
}

export interface OpenerExec {
  (command: string, args: string[], options: { timeout: number; killSignal: NodeJS.Signals; signal?: AbortSignal }): Promise<void>
}

export interface SetupPluginModule {
  name: string
  inject: string[]
  apply: (ctx: Context) => void
}

export interface EntryModule {
  name: string
  inject: string[]
  Config: (input: unknown) => BrowserControlConfig
  apply: (ctx: unknown, input?: Record<string, unknown>) => void
}

export interface BrowserSetupPlugin {
  new (ctx: Context, config?: Record<string, unknown>): unknown
}

export interface SetupModule {
  default: BrowserSetupPlugin
  defaultRoots: (env: Record<string, string | undefined>, home: string) => { dataRoot: string; stateRoot: string }
}

export interface RouteSpec {
  path: string
  methods: string[]
  requestBody: string
  fetch: (request: Request) => Promise<Response>
}

export interface SetupConnection {
  fetch: { register: (spec: RouteSpec) => () => void }
}

export interface SetupDispatcher {
  dispatch: (endpoint: string, payload: unknown, signal: AbortSignal) => Promise<unknown>
}

export interface RpcTransport {
  call: (channel: string, endpoint: string, payload: unknown, signal?: AbortSignal) => Promise<unknown>
}

export interface SetupRpcClient {
  call: (endpoint: string, payload?: unknown, signal?: AbortSignal) => Promise<unknown>
}

export interface ConnectView {
  key: string
  port?: number
  instanceId?: string
  endpoint?: string
  candidates?: unknown[]
}

export interface InstallView {
  key: string
  code?: string
}

export interface ControllerDraft {
  endpoint: string
  tokenFile: string
  browser: string
  origins: string
  enabled: boolean
}

export interface ControllerStatus {
  revision: string
  enabled: boolean
  writable: boolean
  blocked: boolean
  configuration: { endpoint: string; tokenFile: string; browser: string; allowedOrigins: string[] }
  connection: string
  relay: { state: string; paired: boolean; pairedOffline: boolean; observedAt: number; instanceId?: string }
}

export interface ControllerSnapshot {
  status: ControllerStatus | null
  draft: ControllerDraft
  busy: boolean
  confirming: boolean
  error: string | null
  saved: boolean
  testing: boolean
  connecting: boolean
  connectState: ConnectView | null
  installState: InstallView | null
}

export interface SetupController {
  state: { getSnapshot(): ControllerSnapshot }
  refresh(): void
  edit(field: string, value: unknown): void
  requestSave(): void
  cancelSave(): void
  confirmSave(): void
  testConnection(): void
  connect(port?: number): void
  install(): void
  dispose(): void
}

export interface ReviewView {
  status: { revision: string | null; writable: boolean; blocked: boolean } | null
  busy: boolean
}

export interface SessionResourcesInstance {
  readonly entries: Map<unknown, unknown>
  available(agent: unknown): boolean
  get(agent: unknown, signal?: AbortSignal): Promise<unknown>
  run(agent: unknown, signal: AbortSignal, operation: (value: unknown, signal: AbortSignal) => Promise<unknown>): Promise<unknown>
  dispose(): Promise<void>
  entry(agent: unknown): unknown
}

export interface SessionResourcesOptions {
  label: string
  exclusive: boolean
  open: (agent: unknown, signal: AbortSignal) => Promise<{ value: unknown; close: () => unknown }>
}

export interface SessionResourcesModule {
  awaitOperation: <T>(operation: Promise<T>, signal: AbortSignal) => Promise<T>
  SessionResources: new (
    ctx: { get(name: string): unknown; logger: { warn(message: string): void } },
    options: SessionResourcesOptions,
  ) => SessionResourcesInstance
}

export interface ConfigModule {
  Config: (input: unknown) => BrowserControlConfig
}

export interface ErrorsModule {
  BrowseError: BrowseFailureConstructor
}

export interface PolicyModule {
  inputs: OperationInputs
  operation: (method: string, input: unknown, origins: readonly string[]) => string
  resolveConnection: (config: ConnectionConfig) => ConnectionConfig
}

export interface RelayModule {
  boundedJson: (response: Response, maxBytes: number) => Promise<unknown>
  isRelayVersion: (value: unknown) => boolean
  openBrowse: (input: ConnectionConfig, signal: AbortSignal) => Promise<BrowseClient>
  probeBrowse: (input: ConnectionConfig, signal: AbortSignal) => Promise<ProbeObservation>
  token: (file: string) => Promise<string>
}

export interface LifecycleModule {
  BrowserLifecycle: BrowserLifecycleConstructor
}

export interface InstallModule {
  CHROME_WEB_STORE_URL: string
  EXTENSION_ID: string
  EXTENSION_WAKE_URL: string
  openExtensionWake: (signal: AbortSignal, exec?: OpenerExec, url?: unknown) => Promise<void>
  openRoute: (url: unknown, signal: AbortSignal, exec?: OpenerExec) => Promise<void>
  storeListingUrl: (candidate?: unknown) => string | undefined
}

export interface RpcContractModule {
  CHANNEL: string
  ENDPOINTS: readonly string[]
  createSetupRpcClient: (transport: RpcTransport) => SetupRpcClient
  unwrap: (response: unknown) => unknown
}

export interface TransportModule {
  registerSetupTransport: (connection: SetupConnection, setup: SetupDispatcher) => () => Promise<void>
}

export interface ConnectStateModule {
  applyDiscoveredDraft: <T>(draft: T, state: { endpoint?: unknown; key?: string } | null | undefined) => T
  connectStateOf: (outcome: unknown, configuredBrowser: string) => ConnectView
  installStateOf: (outcome: unknown) => InstallView
  pairedBrowserId: (outcome: unknown, configured: string) => string
}

export interface ControllerStateModule {
  canReview: (view: ReviewView) => boolean
  canSave: (view: ReviewView & { confirming: boolean }) => boolean
  saveFailurePatch: <S extends { revision: string | null }>(status: S | null) => {
    status: (Omit<S, 'revision'> & { revision: null }) | null
    busy: boolean
    confirming: boolean
    error: string
    saved: boolean
  }
}

export interface DictionariesModule {
  NS: string
  dictionaries: Record<'de' | 'en' | 'es' | 'fr' | 'ja' | 'pt' | 'ru' | 'zh', Record<string, string>>
}

export interface ControllerModule {
  createSetupController: (rpc: { call: (endpoint: string, payload?: unknown, signal?: AbortSignal) => Promise<unknown> }) => SetupController
}

// @ts-expect-error -- browser-control ships untyped JavaScript sources
const configModule = await import('../src/config.js') as ConfigModule
// @ts-expect-error -- browser-control ships untyped JavaScript sources
const errorsModule = await import('../src/errors.js') as ErrorsModule
// @ts-expect-error -- browser-control ships untyped JavaScript sources
const policyModule = await import('../src/policy.js') as PolicyModule
// @ts-expect-error -- browser-control ships untyped JavaScript sources
const relayModule = await import('../src/relay.js') as RelayModule
// @ts-expect-error -- browser-control ships untyped JavaScript sources
const lifecycleModule = await import('../src/lifecycle.js') as LifecycleModule
// @ts-expect-error -- browser-control ships untyped JavaScript sources
const discoveryModule = await import('../src/discovery.js') as DiscoveryModule
// @ts-expect-error -- browser-control ships untyped JavaScript sources
const installModule = await import('../src/install.js') as InstallModule
// @ts-expect-error -- browser-control ships untyped JavaScript sources
const rpcContractModule = await import('../src/rpc-contract.js') as RpcContractModule
// @ts-expect-error -- browser-control ships untyped JavaScript sources
const transportModule = await import('../src/transport.js') as TransportModule
// @ts-expect-error -- browser-control ships untyped JavaScript sources
const connectStateModule = await import('../src/connect-state.js') as ConnectStateModule
// @ts-expect-error -- browser-control ships untyped JavaScript sources
const controllerStateModule = await import('../src/controller-state.js') as ControllerStateModule
// @ts-expect-error -- browser-control ships untyped JavaScript sources
const dictionariesModule = await import('../src/client-dictionaries.js') as DictionariesModule
// @ts-expect-error -- browser-control ships untyped JavaScript sources
const controllerModule = await import('../src/controller.js') as ControllerModule
// @ts-expect-error -- browser-control ships untyped JavaScript sources
const sessionResourcesModule = await import('../src/session-resources.js') as SessionResourcesModule

export const { Config } = configModule
export const { BrowseError } = errorsModule
export const { inputs, operation, resolveConnection } = policyModule
export const { boundedJson, isRelayVersion, openBrowse, probeBrowse, token } = relayModule
export const { BrowserLifecycle } = lifecycleModule
export const { discoverRelays, listCandidatePorts, probeVersion, proveOwnership } = discoveryModule
export const {
  CHROME_WEB_STORE_URL, EXTENSION_ID, EXTENSION_WAKE_URL, openExtensionWake, openRoute, storeListingUrl,
} = installModule
export const { CHANNEL, ENDPOINTS, createSetupRpcClient, unwrap } = rpcContractModule
export const { registerSetupTransport } = transportModule
export const { applyDiscoveredDraft, connectStateOf, installStateOf, pairedBrowserId } = connectStateModule
export const { canReview, canSave, saveFailurePatch } = controllerStateModule
export const { NS, dictionaries } = dictionariesModule
export const { createSetupController } = controllerModule
export const { awaitOperation, SessionResources } = sessionResourcesModule

const setupSpecifier: string = '../src/setup.js'
export const setupModule = await import(setupSpecifier) as SetupModule
export const { defaultRoots } = setupModule
export const BrowserSetup = setupModule.default
const registrationSpecifier: string = '../src/registration.ts'
export const registrationModule = await import(registrationSpecifier) as SetupPluginModule
const entrySpecifier: string = '../src/index.ts'
export const entryModule = await import(entrySpecifier) as EntryModule
