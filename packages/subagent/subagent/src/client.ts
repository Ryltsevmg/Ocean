/**
 * Browser-safe subagent projection and control vocabulary, including the
 * canonical resource address of an embedded specialist chat.
 *
 * @module @ocean/ocean-subagent/client
 */

import type { SubagentAddress } from './control-types.ts'

export type * from './control-types.ts'
export type { SubagentCatalogEntry, SubagentIdentityProjection, SubagentTimingProjection } from './projection-types.ts'

/** Resource-address prefix of an embedded specialist Session chat. */
export const SUBAGENT_CHAT_ADDRESS = 'dsh-resource://subagentchat/session/'

/**
 * Build the canonical Sidebar chat resource address for one subagent Session.
 * @param address - durable direct-parent subagent address.
 * @returns the address string that `ui-subagent`'s chat resource provider opens.
 */
export function subagentChatAddress(address: SubagentAddress): string {
  const query = new URLSearchParams({
    parent: address.parentSessionId,
    mode: address.mode,
  })
  return `${SUBAGENT_CHAT_ADDRESS}${encodeURIComponent(address.childSessionId)}?${query}`
}
