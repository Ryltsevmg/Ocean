/**
 * Browser-safe failure vocabulary of the configuration surfaces this package
 * serves. The redacted views themselves live with their seam in
 * `@ocean/ocean-settings/types`, whose Cordis event declarations already
 * register that file for the Client compilation face.
 *
 * @module @ocean/ocean-api-settings-controller/types
 */

declare module '@ocean/ocean-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /**
     * Every seam refusal that is not a stale write: an unregistered or malformed
     * namespace, a read-only provider, schema validation, storage.
     */
    'settings/rejected': { readonly ns: string }
    /**
     * The stored revision moved after the caller read it. Its own outcome rather
     * than an invalid request: the caller must re-read and re-apply.
     */
    'settings/conflict': { readonly ns: string; readonly expected: number; readonly actual: number }
    /**
     * The provider refused a valid credential write, for example because the
     * stored document no longer parses. The details name only the reference,
     * never the value.
     */
    'credential/rejected': { readonly ref: string }
  }
}

/** Confirmation that the settings document was handed to the native editor. */
export interface SettingsDocumentOpenValue {
  readonly opened: true
}

/** An installed provider's primary sign-in, or one named OAuth slot. */
export type ModelOAuthTarget = string | { provider: string; account: string }

/** Whether a provider offers a managed browser sign-in and has a stored grant. */
export type ModelOAuthStatus = 'unavailable' | 'signed-in' | 'signed-out'

/** One event confined to the browser that opened the provider login stream. */
export type ModelOAuthFrame =
  | { kind: 'notice'; message: string; url?: string; code?: string }
  | { kind: 'text' | 'secret'; id: number; message: string; placeholder?: string }
  | { kind: 'select'; id: number; message: string; options: { id: string; label: string }[] }
  | { kind: 'withdraw'; id: number }
  | { kind: 'authorized' | 'cancelled' | 'failed' }

/** A reply belongs to a single prompt on one stream. */
export interface ModelOAuthAnswer {
  id: number
  value: string
}
