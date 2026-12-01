/** Typed failures owned by the delegation tool plugin. @module */

import { HarnessError } from '@ocean/ocean-llm'

/** Every machine-routable `tool-subagent` failure; each names the option class or result condition. */
const SUBAGENT_TOOL_ERROR_CODES = [
  /** Configuration rejected at load. */
  'SUBAGENT_TOOL_INVALID_CONFIG',
  /** A `list_agent_presets` result exceeded `presetDiscoveryMaxBytes`. */
  'SUBAGENT_TOOL_RESULT_TOO_LARGE',
  /** The preset registry failed to read one declared preset; the registry error stays only as the cause. */
  'SUBAGENT_TOOL_PRESET_READ_FAILED',
] as const

/** Load-time configuration failure or bounded-result refusal of the delegation tool. */
export class SubagentToolError extends HarnessError {
  override readonly code: (typeof SUBAGENT_TOOL_ERROR_CODES)[number]

  constructor(message: string, code: (typeof SUBAGENT_TOOL_ERROR_CODES)[number], options?: ErrorOptions) {
    super(message, code, options)
    this.name = 'SubagentToolError'
    this.code = code
  }
}
