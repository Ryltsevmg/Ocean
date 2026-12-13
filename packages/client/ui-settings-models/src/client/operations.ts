/**
 * The Host reads and writes the Models cards perform, as callbacks built in the
 * plugin body. Cards receive these instead of a context: the outcomes name what
 * a card renders — a stored view, a stale revision, a refusal message — so the
 * failure codes and Remote namespaces stay in the apply world.
 */

import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type {
  LlmDiscoveredModel,
  LlmKeyLimit, LlmModelDiscoveryRequest, RemoteFailure,
  SettingsNamespaceView, SettingsPathOpView,
} from '@ocean/ocean-api-remotes/client'
import { accessRefusal, accessRefusalText } from '@ocean/ocean-client-ui-primitives'
import type { TranslateNS } from '@ocean/ocean-client-ui-slots'
// Type-only: the `remote-access/denied` entry of RemoteErrorDetailsMap.
import type {} from '@ocean/ocean-api-remote-access/types'

/** What one namespace write answered. */
export type SettingsWriteOutcome =
  /** Committed; the view carries the stored user subtree and the new revision. */
  | { readonly kind: 'written'; readonly view: SettingsNamespaceView }
  /**
   * The stored revision moved after the card read it, so the draft is stale.
   * The message stays for callers that report the Host diagnostic as it is.
   */
  | { readonly kind: 'conflict'; readonly message: string }
  /** Any other refusal, with the Host's own diagnostic. */
  | { readonly kind: 'refused'; readonly message: string }

/** What one endpoint interrogation answered. */
export type ModelDiscoveryOutcome =
  /** The candidates the provider disclosed, in its own order. */
  | { readonly kind: 'found'; readonly models: readonly LlmDiscoveredModel[] }
  /**
   * The interrogation was refused: with the Host's own diagnostic, or with the
   * common explanation when the Host refused the device the call came from.
   */
  | { readonly kind: 'refused'; readonly message: string; readonly checkFailure?: 'accessDenied' | 'listingUnavailable' | 'signInRequired' }

/** The Host operations the Models page and its cards invoke. */
export interface ModelsOperations {
  /**
   * @param provider - saved provider route.
   * @returns the active account’s reported quota or balance, or undefined on failure.
   */
  readonly readKeyLimit?: (provider: string) => Promise<LlmKeyLimit | undefined>
  /** Browser sign-in for catalog providers that offer it. */
  readonly oauth?: Pick<ClientContext['remote']['modelOAuth'], 'status' | 'login' | 'signOut'>
  /**
   * Store one credential literal under its reference.
   * @param ref - credential reference name.
   * @param value - the literal to store.
   * @returns the refusal message, or undefined once stored.
   */
  storeCredential(ref: string, value: string): Promise<string | undefined>
  /**
   * Remove one credential reference (idempotent).
   * @param ref - credential reference name.
   * @returns the refusal message, or undefined once removed.
   */
  removeCredential(ref: string): Promise<string | undefined>
  /**
   * Apply path operations to one settings namespace.
   * @param ns - settings namespace identity.
   * @param ops - ordered path operations against the stored section, as the
   * wire takes them (the Remote signature owns the array).
   * @param expectedRevision - revision the draft was opened at, or undefined to write unfenced.
   * @returns the write outcome the card renders from.
   */
  writeSettings(
    ns: string,
    ops: SettingsPathOpView[],
    expectedRevision: number | undefined,
  ): Promise<SettingsWriteOutcome>
  /**
   * Ask a provider endpoint what models it serves.
   * @param settingsNs - namespace whose adapter family answers.
   * @param request - endpoint facts as the form currently shows them.
   * @returns the candidates, or the refusal.
   */
  discoverModels(settingsNs: string, request: LlmModelDiscoveryRequest): Promise<ModelDiscoveryOutcome>
}

/**
 * Say why an interrogation was refused. A device call the Host refused is
 * explained in the common vocabulary, naming the right the device lacks or the
 * Host owner; any other failure keeps the Host's own diagnostic.
 * @param failure - the settled Remote failure.
 * @param t - common-vocabulary translate.
 * @returns the message the cards report.
 */
function discoveryFailureText(failure: RemoteFailure, t: TranslateNS<'common'>): string {
  const refusal = accessRefusal(failure)
  return refusal === undefined ? failure.message : accessRefusalText(refusal, t)
}

/**
 * Bind the page's Host operations to the plugin's own Remote namespaces.
 * @param ctx - the page plugin's context, which declares `remote.credentials`,
 * `remote.llm`, and `remote.settings` in its own `inject`.
 * @param t - common-vocabulary translate, for a refused device call.
 * @returns the callbacks the section and its cards are injected with.
 */
export function createModelsOperations(ctx: ClientContext, t: TranslateNS<'common'>): ModelsOperations {
  return {
    readKeyLimit: async (provider) => {
      const response = await ctx.remote.modelLimits.remaining(provider)
      return response.ok ? response.value : undefined
    },
    oauth: {
      status: provider => ctx.remote.modelOAuth.status(provider),
      login: (provider, signal) => ctx.remote.modelOAuth.login(provider, signal),
      signOut: provider => ctx.remote.modelOAuth.signOut(provider),
    },
    storeCredential: async (ref, value) => {
      const response = await ctx.remote.credentials.set(ref, value)
      return response.ok ? undefined : response.error.message
    },
    removeCredential: async (ref) => {
      const response = await ctx.remote.credentials.unset(ref)
      return response.ok ? undefined : response.error.message
    },
    writeSettings: async (ns, ops, expectedRevision) => {
      const response = await ctx.remote.settings.mutate(ns, ops, expectedRevision)
      if (response.ok) return { kind: 'written', view: response.value }
      const { code, message } = response.error
      return code === 'settings/conflict' ? { kind: 'conflict', message } : { kind: 'refused', message }
    },
    discoverModels: async (settingsNs, request) => {
      const response = await ctx.remote.llm.discoverModels(settingsNs, request)
      if (response.ok) return { kind: 'found', models: response.value }
      const { error } = response
      const details = error.code === 'llm/model-discovery-rejected' ? error.details : undefined
      const message = discoveryFailureText(error, t)
      if (details?.status === 401 || details?.status === 403) return { kind: 'refused', message, checkFailure: 'accessDenied' }
      if (details?.reason === 'MISSING_CREDENTIAL') return { kind: 'refused', message, checkFailure: 'signInRequired' }
      if (details?.reason === 'DISCOVERY_UNSUPPORTED' || details?.status === 404) {
        return { kind: 'refused', message, checkFailure: 'listingUnavailable' }
      }
      return { kind: 'refused', message }
    },
  }
}
