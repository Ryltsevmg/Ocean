/** Model-facing discovery of the agent presets a delegation tool's `agent_preset` accepts. */

import type { Context } from '@deepseek-ai/cordis'
import type AgentPresetRegistry from '@ocean/ocean-agent-preset-registry'
import { defineTool, ToolContextUnavailableError } from '@ocean/ocean-tools'
import type { ToolDefinition } from '@ocean/ocean-tools'
import { teamProject } from './project-team.ts'
import { SubagentToolError } from './error.ts'

/** Declared preset metadata the registry publishes without an activation audit. */
type AgentPresetDocument = Awaited<ReturnType<AgentPresetRegistry['readDocument']>>

/** Code points of a configured tool name or preset id kept in model-facing diagnostics. */
const DIAGNOSTIC_CODE_POINTS = 64

/** What one delegation instance lets the model discover about its `agent_preset` choices. */
export interface PresetDiscoverySource {
  /** Delegation tool whose `agent_preset` the rows describe. */
  readonly toolName: string
  /** Limit discovery to the active project roster. */
  readonly projectTeam?: boolean
  /** Allowlist whose order the result follows. */
  readonly allowedAgentPresets: readonly string[]
  /**
   * Configured `agentPreset` the delegation uses when the model omits `agent_preset`; undefined marks
   * no row, because omission then inherits the calling agent's preset.
   */
  readonly agentPreset: string | undefined
  /**
   * Maximum UTF-8 bytes of the successful list content, line breaks included. Failures, the tool
   * schema, and pipeline wrappers are outside this bound.
   */
  readonly maxBytes: number
  /** The delegation definition this instance currently registers, or undefined while its provider is absent. */
  readonly ownerDefinition: () => ToolDefinition | undefined
}

/**
 * Render one allowlisted id from its declaration, or its absence.
 * @param id - Allowlisted preset id the model may pass as `agent_preset`.
 * @param document - Declared name and description, or undefined when the registry does not declare the id.
 * @param isDefault - Whether omitting `agent_preset` selects this id.
 * @returns the model-facing line.
 */
function presetLine(id: string, document: AgentPresetDocument | undefined, isDefault: boolean): string {
  const label = `${id}${isDefault ? ' (default)' : ''}`
  if (document === undefined) return `${label} — not declared`
  const summary = document.description === undefined
    ? (document.name ?? '(no description)')
    : `${document.name ?? id}: ${document.description}`
  return `${label} — ${summary}`
}

/**
 * Prefix of a configured tool name or preset id bounded to {@link DIAGNOSTIC_CODE_POINTS} code points,
 * iterating code points so a long input is never materialized as a whole.
 * @param text - Configured value echoed in a diagnostic.
 * @returns the whole text when short enough, otherwise the prefix plus an ellipsis.
 */
function diagnosticLabel(text: string): string {
  let kept = ''
  let count = 0
  for (const point of text) {
    if (count === DIAGNOSTIC_CODE_POINTS) return `${kept}…`
    kept += point
    count++
  }
  return text
}

/** Whether the registry rejected a read because it declares no such preset; every other failure is converted. */
function isNotDeclared(error: unknown): boolean {
  try {
    // Structural, as the registry's own contract states: a RemoteError copy from another realm fails
    // `instanceof Error`, so the literal marker and this exact code are the test, never the marker's presence.
    return typeof error === 'object' && error !== null
      && 'isOCEANRemoteError' in error && error.isOCEANRemoteError === true
      && 'code' in error && error.code === 'agent-preset/not-found'
  } catch {
    // A hostile getter must not turn the classification into the failure the caller sees.
    return false
  }
}

/**
 * Register discovery of the presets one delegation tool's `agent_preset` accepts.
 * @param ctx - Context carrying the tool registry and the optional `agentPresets` service.
 * @param source - Owning tool name, allowlist, omission default, byte limit, and live owner definition.
 */
export function registerListAgentPresets(ctx: Context, source: PresetDiscoverySource): void {
  const { toolName, allowedAgentPresets, agentPreset, maxBytes, ownerDefinition } = source
  const label = diagnosticLabel(toolName)
  /** Read one declaration; an undeclared id resolves to undefined and any other failure is converted. */
  const readDeclaration = async (presets: AgentPresetRegistry, id: string): Promise<AgentPresetDocument | undefined> => {
    const shown = diagnosticLabel(id)
    try {
      // `readDocument` serializes synchronously before returning its Promise: the `await` inside the
      // `try` also contains a synchronous serialization failure.
      return await presets.readDocument(id)
    } catch (error) {
      if (isNotDeclared(error)) return undefined
      // No field of the foreign error is read here: its message, name, and code may carry declaration
      // content, hostile getters, or unbounded text. It stays only as the cause of the converted error,
      // which the tool result and the pipeline never serialize; the log names the code and id alone.
      ctx.logger.warn(`list_agent_presets: declaration read of preset "${shown}" failed (SUBAGENT_TOOL_PRESET_READ_FAILED)`)
      throw new SubagentToolError(
        `cannot read the declaration of agent preset "${shown}" for \`${label}\``,
        'SUBAGENT_TOOL_PRESET_READ_FAILED',
        { cause: error },
      )
    }
  }
  ctx.tools.register(defineTool({
    name: 'list_agent_presets',
    description:
      `List the agent presets \`${toolName}\` accepts as \`agent_preset\`, one per line with each preset's name and description. `
      + `Query it before choosing an \`agent_preset\` for \`${toolName}\`. `
      + 'A listed preset can still fail to start; availability is checked when the child starts.',
    parameters: {},
    output: {
      schema: { type: 'string' },
      render: (_args, result) => [{ type: 'text', text: result }],
    },
    // Registry reads do not mutate parent-agent state.
    isConcurrencySafe: () => true,
    async execute(_args, exec) {
      // An Agent is its own scope key (`createScope(loopCtx, this)`), so the caller's view resolves
      // exactly as the pipeline does. A scoped instance, a restriction, or an absent provider can make
      // the caller's `toolName` differ from the owner, whose allowlist alone this list may describe.
      const assertOwnerVisible = (): void => {
        const owner = ownerDefinition()
        if (owner === undefined || ctx.tools.get(toolName, exec.agent, exec.toolSet) !== owner) {
          throw new ToolContextUnavailableError(owner === undefined
            ? `cannot list agent presets because \`${label}\` is not registered for this caller`
            : `cannot list agent presets because the \`${label}\` this caller sees is not the delegation tool this list describes`)
        }
      }
      assertOwnerVisible()
      // `agentPresets` stays off `inject`: an instance without preset selection must load without the
      // registry, so the strict global-store read reports an unloaded registry instead of a missing injection.
      const presets = ctx.get('agentPresets')
      if (presets === undefined) {
        throw new ToolContextUnavailableError(`cannot list agent presets for \`${label}\` because the \`agentPresets\` service is unavailable`)
      }
      // Declarations only: `readDocument` runs no activation audit, so the result states no availability and
      // never waits for another preset's Loader tree. It serializes the whole plugin list before answering;
      // that transient document is proportional to the declaration and is never surfaced or logged here.
      const lines: string[] = []
      let bytes = 0
      const settings = source.projectTeam && exec.agent ? teamProject(ctx, exec.agent)?.settings : undefined
      for (const id of allowedAgentPresets) {
        const role = settings?.roles.find(item => item.preset === id)
        if (settings && !role) continue
        exec.signal.throwIfAborted()
        const document = await readDeclaration(presets, id)
        exec.signal.throwIfAborted()
        const line = presetLine(id, document, id === agentPreset)
          + (role?.primary ? ' ' + JSON.stringify({ primary: role.primary, fallback: role.fallback }) : '')
        bytes += Buffer.byteLength(line, 'utf8') + (lines.length === 0 ? 0 : 1)
        if (bytes > maxBytes) {
          // A cut description could invert its meaning, so an oversized list is refused rather than truncated.
          throw new SubagentToolError(
            `cannot list agent presets for \`${label}\`: the result exceeds the configured limit of ${maxBytes} UTF-8 bytes; `
            + 'raise presetDiscoveryMaxBytes or shorten the preset descriptions',
            'SUBAGENT_TOOL_RESULT_TOO_LARGE',
          )
        }
        lines.push(line)
      }
      // Reads were asynchronous: the caller's tool may have been replaced, restricted, or unmounted meanwhile.
      exec.signal.throwIfAborted()
      assertOwnerVisible()
      return lines.join('\n')
    },
  }))
}
