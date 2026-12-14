/** Host entry for opted-in Chrome tools. */
import type { Context } from '@deepseek-ai/cordis'
import { apply as register } from './runtime.js'
export { Config } from './config.js'

/** Loader plugin name. */
export const name = 'browser-use-browse'
/** Services owning browser admission, live agents and ordinary tool execution. */
export const inject = ['browserUse', 'agents', 'tools', 'systemPrompt', 'browserSetup']

/** Profile settings validated by the browser relay schema. */
export interface BrowserControlConfig {
  /** Enable browser tools for this profile. */
  enabled?: boolean
  /** Local relay URL. */
  endpoint?: string
  /** Path to the relay authentication token. */
  tokenFile?: string
  /** Browser selection for the relay. */
  browser?: string
  /** HTTPS origins available to the session. */
  allowedOrigins?: string[]
  /** Maximum time to wait for a human handoff, in milliseconds. */
  handoffTimeoutMs?: number
  /** Relay request timeout in milliseconds. */
  timeoutMs?: number
  /** Maximum relay response size in bytes. */
  maxResponseBytes?: number
}

/**
 * Register browser tools only when the profile enables them.
 * @param ctx - Host services and registration lifetime.
 * @param input - Profile settings for the local relay.
 */
export function apply(ctx: Context, input: BrowserControlConfig = {}): void {
  register(ctx, input)
}
