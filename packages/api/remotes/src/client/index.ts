/** Platform-neutral assembly of generated Host Remote contributions. */

import type { Context } from '@deepseek-ai/cordis'
import productAnalyticsRemote from '@ocean/ocean-client-product-analytics/remote'
export type {} from '@ocean/ocean-client-product-analytics/remote'
import agentPresetsRemote from '@ocean/ocean-agent-preset-registry/remote'
import userQuestionsRemote from '@ocean/ocean-user-questions/remote'
import commandsRemote from '@ocean/ocean-commands/remote'
import agentTeamsRemote from '@ocean/ocean-agent-team/remote'
export type {} from '@ocean/ocean-agent-team/remote'
import accountRemote from '@ocean/ocean-deepseek-account/remote'
import settingsControllerRemote from '@ocean/ocean-api-settings-controller/remote'
import officeKitRemote from '@ocean/ocean-office-kit/remote'
import goalsRemote from '@ocean/ocean-goal/remote'
import scheduleRemote from '@ocean/ocean-schedule/remote'
import llmRemote from '@ocean/ocean-llm/remote'
import dynamicRemote from '@ocean/ocean-cordis-host-runner/remote'
import pluginManagerRemote from '@ocean/ocean-plugin-manager/remote'
import mcpManagerRemote from '@ocean/ocean-mcp-manager/remote'
import toolResultsRemote from '@ocean/ocean-client-ui-trajectory/remote'
import pluginRegistryProbeRemote from '@ocean/ocean-client-ui-plugin-manager/remote'
import pluginInventoryRemote from '@ocean/ocean-host-plugin-inventory/remote'
import messageFeedbackRemote from '@ocean/ocean-message-feedback/remote'
import permissionPresetsRemote from '@ocean/ocean-permission-presets/remote'
import sessionFeedbackRemote from '@ocean/ocean-command-feedback/remote'
import fileUploadsRemote from '@ocean/ocean-client-file-upload/remote'
import sessionReferencesRemote from '@ocean/ocean-session-reference/remote'
import subagentsRemote from '@ocean/ocean-subagent/remote'
import sessionRemote from '@ocean/ocean-api-session-controller/remote'
import jobRemote from '@ocean/ocean-api-job-controller/remote'
import deviceRemote from '@ocean/ocean-api-device-controller/remote'
import portForwardRemote from '@ocean/ocean-api-port-forward-controller/remote'
import workspaceRemote from '@ocean/ocean-api-workspace-controller/remote'
import terminalRemote from '@ocean/ocean-api-terminal-controller/remote'
import workspaceFilesRemote from '@ocean/ocean-api-workspace-files/remote'
import webRemote from '@ocean/ocean-web/remote'
import type { ClientRemote } from '@ocean/ocean-api-gateway/client'

export type { ClientRemote } from '@ocean/ocean-api-gateway/client'
export type {
  BundleDetail, BundleInfo, BundleRowInfo, ChangeResult, IncompatiblePlugin, InspectOptions, InstallBundleOptions, InstallSpecKind,
  ManagementError, PackageResult,
  PluginChange, PluginEntryId, PluginInfo, PluginInspectProblem, PluginInstallCancellation, PluginInstallFailureKind,
  PluginInstallLogChunk, PluginInstallProgress, PluginInstallRequestId, PluginRegistries, PluginSpecInspection,
  PluginUpdateProgress, PluginUpdateResult, PluginUpdateStep, PluginVersion, PluginVersionList, RegistryAttempt,
  PublishedCatalog, PublishedPluginInstallOptions, PublishedPluginOffer, PublishedPluginTarget, ReadOnlyReason, Registry, RestartReason,
} from '@ocean/ocean-plugin-manager/types'
export type { McpManagedServerStatus, McpManagedServerView } from '@ocean/ocean-mcp-manager/types'
export type {} from '@ocean/ocean-plugin-manager/remote'
export type {} from '@ocean/ocean-mcp-manager/remote'
export type {} from '@ocean/ocean-client-ui-plugin-manager/remote'
export type {} from '@ocean/ocean-client-ui-trajectory/remote'
export type { PluginInventorySnapshot } from '@ocean/ocean-host-plugin-inventory/types'
export type {} from '@ocean/ocean-agent-preset-registry/remote'
export type {} from '@ocean/ocean-user-questions/remote'
export type {} from '@ocean/ocean-commands/remote'
export type {} from '@ocean/ocean-web/remote'
export type {} from '@ocean/ocean-api-settings-controller/remote'
export type {} from '@ocean/ocean-deepseek-account/remote'
export type {} from '@ocean/ocean-goal/remote'
export type {} from '@ocean/ocean-schedule/remote'
export type {} from '@ocean/ocean-office-kit/remote'
export type {} from '@ocean/ocean-llm/remote'
export type {} from '@ocean/ocean-host-plugin-inventory/remote'
export type {} from '@ocean/ocean-message-feedback/remote'
export type {} from '@ocean/ocean-permission-presets/remote'
export type {} from '@ocean/ocean-command-feedback/remote'
export type {} from '@ocean/ocean-client-file-upload/remote'
export type {} from '@ocean/ocean-session-reference/remote'
export type {} from '@ocean/ocean-subagent/remote'
export type * from '@ocean/ocean-subagent/client'
export type {} from '@ocean/ocean-api-session-controller/remote'
export type * from '@ocean/ocean-api-session-controller/types'
export type {} from '@ocean/ocean-api-job-controller/remote'
export type * from '@ocean/ocean-api-job-controller/types'
export type {} from '@ocean/ocean-api-device-controller/remote'
export type * from '@ocean/ocean-api-device-controller/types'
export type {} from '@ocean/ocean-api-port-forward-controller/remote'
export type * from '@ocean/ocean-api-port-forward-controller/types'
export type {} from '@ocean/ocean-api-workspace-controller/remote'
export type * from '@ocean/ocean-api-workspace-controller/types'
export type {} from '@ocean/ocean-api-workspace-files/remote'
export type * from '@ocean/ocean-api-workspace-files/types'
export type {} from '@ocean/ocean-api-terminal-controller/remote'
export type * from '@ocean/ocean-api-terminal-controller/types'
// The forwarded-event allowlist's selection seat: without it in the consumer's
// compilation face `TypertRemoteEvent` is `never` and every `$on` call fails.
export type { ApiRemoteForwardedEvent } from '../types.ts'
// The owner packages' client-safe `./types` exports supply the `Events`
// signatures `$on` hands to a listener, so a consumer reads the very
// declaration the Host emits rather than a flattened restatement of it.
export type {} from '@ocean/ocean-commands/types'
export type {} from '@ocean/ocean-web/types'
export type {} from '@ocean/ocean-cordis-host-runner/types'
export type {} from '@ocean/ocean-credentials/types'
export type {} from '@ocean/ocean-llm/types'
export type {} from '@ocean/ocean-agent-preset-registry/types'
export type {} from '@ocean/ocean-permission-presets/types'
export type {} from '@ocean/ocean-settings/types'
export type {} from '@ocean/ocean-user-approval/types'
export type {} from '@ocean/ocean-user-questions/types'
export type {} from '@ocean/ocean-api-session-controller/types'

/**
 * The carrier's Client-facing types, re-exported so a business package names one
 * assembly package instead of both this facade and the Connection plugin. Type-only:
 * the carrier's runtime values stay behind their own module edge.
 */
export type {
  ConnectionHandle, ConnectionSinks, ContentBlock,
  MessageId,
  RpcId, RpcRequest, RpcResponse, RpcResult, SessionId,
  StreamChunk,
} from '@ocean/ocean-client-connection/client'
export type {} from '@ocean/ocean-api-gateway/client'
export type {} from '@ocean/ocean-cordis-host-runner/remote'

// The payload vocabulary of the selected namespaces, re-exported so a Client
// contribution can name what it sends and receives without importing a Host
// package: this assembly is the one place both planes legitimately meet.
export type {
  ApprovalRequestId,
  CordisHalfState,
  CordisDynamicPackageId,
  CordisDynamicPluginId,
  CordisDynamicPluginRunId,
  CordisDynamicRunMode,
  CordisInspectMethodManifest,
  CordisInspectPlatform,
  CordisInspectProviderManifest,
  CordisInspectProviderView,
  CordisInspectQueryRequest,
  CordisInspectQueryResolution,
  CordisInspectQueryResolved,
  CordisInspectRequestId,
  CordisInspectResolveAck,
  CordisRunDiagnostic,
  CordisRunStatus,
  DynamicCordisClientSource,
  DynamicCordisHostHalfResult,
  DynamicCordisInventoryRow,
  DynamicCordisInvokeResult,
  DynamicCordisPackage,
  DynamicCordisRequestResolved,
  DynamicCordisResolveAck,
  DynamicCordisRetracted,
  DynamicCordisRunRequest,
  DynamicCordisRunResolution,
  DynamicCordisRunAttempt,
  DynamicCordisRunResponse,
  DynamicCordisStopResponse,
  DynamicCordisUndefineReceipt,
  RequestRunOutcome,
} from '@ocean/ocean-cordis-host-runner/types'
// Credential state vocabulary for the credentials namespace (values never ride it).
export type { CredentialInfo } from '@ocean/ocean-credentials/types'
// Redacted namespace vocabulary for the settings namespace (secrets never ride
// it). It travels with its seam, whose `./types` the Client face already reads.
export type {
  SettingsDescribeValue, SettingsNamespaceView, SettingsPathOpView, SettingsSecretView,
} from '@ocean/ocean-settings/types'
// Provider registry and discovery vocabulary for the llm namespace.
export type {
  LlmConfigurableProvider, LlmDiscoveredModel, LlmKeyLimit,
  LlmModelDiscoveryRequest, LlmNativeAuth, LlmProviderInfo,
} from '@ocean/ocean-llm/types'
// Reference-discovery result vocabulary for the fileReferences and
// sessionReferenceResolver namespaces.
export type { FileReferenceCandidate } from '@ocean/ocean-file-reference/types'
export type { SessionReferenceMentionCandidate } from '@ocean/ocean-session-reference/types'

// The Remote failure vocabulary, re-exported so business packages keep naming
// this assembly alone. Types only: a value export would make spec imports load
// this module's owner /remote artifacts; specs take RemoteError from
// ocean-client-test-runtime instead.
export type {
  RemoteErrorCode, RemoteErrorDetailsMap, RemoteFailure, RemoteResult,
} from '@ocean/ocean-typert-protocol'
export type { RemoteHostFacts } from '@ocean/ocean-api-gateway/client'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Generated Remote namespaces selected by this Client assembly. */
    remote: ClientRemote
  }
}

/** Required service: the typed Client Remote contribution mount. */
export const inject = ['remote']

/**
 * Mount the Host capabilities explicitly selected for this Client assembly.
 * @param ctx - Client Cordis root carrying the typed API service.
 * @returns disposer after every selected Remote namespace is ready.
 */
export async function apply(ctx: Context): Promise<() => Promise<void>> {
  const disposers: Array<() => Promise<void>> = []
  try {
    for (const contribution of [
      productAnalyticsRemote, agentPresetsRemote, commandsRemote, agentTeamsRemote, settingsControllerRemote, accountRemote,
      goalsRemote, llmRemote, dynamicRemote, scheduleRemote,
      pluginInventoryRemote, pluginManagerRemote, mcpManagerRemote, pluginRegistryProbeRemote,
      toolResultsRemote,
      messageFeedbackRemote, sessionFeedbackRemote,
      fileUploadsRemote, sessionReferencesRemote,
      permissionPresetsRemote, subagentsRemote, sessionRemote, jobRemote, deviceRemote, workspaceRemote,
      workspaceFilesRemote, terminalRemote, portForwardRemote,
      officeKitRemote, userQuestionsRemote, webRemote,
    ]) {
      disposers.push(await ctx.remote.$mount(contribution))
    }
  } catch (error) {
    for (const dispose of disposers.reverse()) await dispose()
    throw error
  }
  // Unwound in reverse mount order, so a namespace never outlives one mounted
  // after it.
  return async () => {
    for (const dispose of disposers.reverse()) await dispose()
  }
}
