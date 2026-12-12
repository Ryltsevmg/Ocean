/**
 * Model-facing delegation through one configured `ctx.subagents` provider.
 * Provider lifecycle controls tool registration and context-sensitive schema
 * wording. Every delegation starts a managed activation and returns its child
 * id; the subagent runtime owns result delivery and resource cleanup.
 * @module @ocean/ocean-tool-subagent
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type {} from '@ocean/ocean-agent-preset-registry'
import type { TeamTaskId } from '@ocean/ocean-agent-team'
import { defineTool, ToolArgsError, ToolContextUnavailableError } from '@ocean/ocean-tools'
import type { ToolDefinition } from '@ocean/ocean-tools'
import type { Agent, AgentOptions } from '@ocean/ocean-agent'
import { ReasoningEffortId } from '@ocean/ocean-llm'
import type { ContentBlock } from '@ocean/ocean-llm'
import {
  assertSubagentMaxDepth,
  delegationDepthOf,
  parentAgentOptionsForDelegation,
} from '@ocean/ocean-subagent'
import type { SubagentProvider } from '@ocean/ocean-subagent'
import {
  hasConfiguredLlmSelection,
  hasDelegationModelRequest,
  preflightChildLlmRoute,
  requestedAgentOptions,
} from './model-selection.ts'
import type { DelegationModelRequest } from './model-selection.ts'
import { assessmentTool } from './assess.ts'
import { specialistRoute, startInProject, teamProject } from './project-team.ts'
import { SubagentToolError } from './error.ts'
import { registerListAgentPresets } from './list-presets.ts'
import { registerListSubagentModels } from './list-models.ts'
import { SubagentPresetSelection, type PresetSelectionConfig, type PresetSelectionRequest } from './preset-selection.ts'
import {
  subagentModelSelectionProjectionDefinition,
  subagentModelSelectionPolicy,
} from './model-selection-state.ts'

export const name = 'tool-subagent'
export const inject = ['tools', 'subagents', 'systemPrompt', 'sessionProjections']

// Definition identity keeps shared guidance scoped to the actual visible tools,
// including scoped overrides and independently loaded tool registries.
const delegationTools = new Set<ToolDefinition>()

/** Validated preset-discovery options. */
interface PresetDiscoveryOptions {
  /** Allowlist whose order `list_agent_presets` follows. */
  readonly allowedAgentPresets: readonly string[]
  /** Maximum UTF-8 bytes of one `list_agent_presets` result. */
  readonly maxBytes: number
}

/**
 * Validate preset discovery, which lists the allowlist and is therefore bounded explicitly.
 * Direct `apply()` bypasses Schemastery, so the numeric constraint is repeated here.
 * @param config - delegation-tool configuration.
 * @returns the discovery options, or undefined when discovery is disabled.
 * @throws SubagentToolError when `presetDiscovery` lacks `allowedAgentPresets` or a positive safe
 *   integer `presetDiscoveryMaxBytes`, or when either option is set without `presetDiscovery`.
 */
function resolvePresetDiscovery(config: Config): PresetDiscoveryOptions | undefined {
  if (config.presetDiscovery !== true) {
    if (config.presetDiscoveryMaxBytes !== undefined) {
      throw new SubagentToolError(
        'tool-subagent: presetDiscoveryMaxBytes requires presetDiscovery',
        'SUBAGENT_TOOL_INVALID_CONFIG',
      )
    }
    return undefined
  }
  const { allowedAgentPresets, presetDiscoveryMaxBytes } = config
  if (allowedAgentPresets === undefined) {
    throw new SubagentToolError(
      'tool-subagent: presetDiscovery requires allowedAgentPresets, because list_agent_presets lists that allowlist',
      'SUBAGENT_TOOL_INVALID_CONFIG',
    )
  }
  if (presetDiscoveryMaxBytes === undefined || !Number.isSafeInteger(presetDiscoveryMaxBytes) || presetDiscoveryMaxBytes < 1) {
    throw new SubagentToolError(
      'tool-subagent: presetDiscovery requires presetDiscoveryMaxBytes as a positive safe integer (the UTF-8 byte limit of one list_agent_presets result)',
      'SUBAGENT_TOOL_INVALID_CONFIG',
    )
  }
  return { allowedAgentPresets, maxBytes: presetDiscoveryMaxBytes }
}

/** Config: which registered provider this tool delegates to, plus child defaults. */
export interface Config extends PresetSelectionConfig {
  /** The `ctx.subagents` provider name to start runs on (e.g. `spawn`, `acp`). */
  provider: string
  /**
   * Model-facing tool name (default `subagent`). Each loaded instance must use
   * a distinct name.
   */
  toolName?: string
  /** Expose optional task_id and expected_revision together for local Team owner assignments. Defaults to false. */
  teamTask?: boolean
  /** Enforce workspace role, route and concurrency settings for this coordinator. */
  projectTeam?: boolean
  /** Presets requiring a Team task with explicit write scopes. Each must be an allowed preset on this instance. */
  writerPresets?: string[] | undefined
  /** Presets whose local sandbox may only read files. Readers and writers must be disjoint. */
  readerPresets?: string[] | undefined
  /**
   * Expose optional child `provider`, `model`, and `reasoning_effort` fields.
   * Requires provider `agentOptions` support. Execution enforces the Session
   * policy, or restricts explicit selection to the current parent route.
   */
  modelSelection?: boolean
  /**
   * Register the shared `list_subagent_models` tool for this scope.
   * Enable on only one instance per scope; defaults to false and does not
   * enable model selection. Discovery is removed when this instance unloads.
   */
  modelDiscovery?: boolean
  /**
   * Register the shared `list_agent_presets` tool for this scope. It names
   * this tool and lists `allowedAgentPresets` with each preset's declared name
   * and description, so that allowlist and `presetDiscoveryMaxBytes` are
   * required. Enable on only one instance per scope; defaults to false and is
   * removed when this instance unloads.
   */
  presetDiscovery?: boolean
  /**
   * Maximum UTF-8 bytes of one successful `list_agent_presets` result, line
   * breaks included; a larger list is refused with `SUBAGENT_TOOL_RESULT_TOO_LARGE`,
   * never truncated. Failures, the tool schema, and pipeline wrappers are outside
   * this bound. A positive safe integer required together with `presetDiscovery`.
   */
  presetDiscoveryMaxBytes?: number
  /**
   * Agent options applied to every child; omitted fields use child-loop defaults.
   */
  agentOptions?: AgentOptions
  /**
   * Maximum child depth: a non-negative safe integer (`0` forbids delegation),
   * or `'provider-managed'` to send no cap. A numeric cap
   * requires the provider's `depthLimit` capability (mount fails loud
   * otherwise). The provider checks the calling agent's current depth at every
   * start; the tool remains model-visible so runtime policy owns rejection.
   * `'provider-managed'` is for an out-of-process provider whose recursion
   * budget belongs to the child runtime or its own deployment. Omission reads
   * the current Host subagent depth setting (default `1`) at each delegation.
   */
  maxDepth?: number | 'provider-managed'
}

export const Config: z<Config> = z.object({
  provider: z.string().required(),
  toolName: z.string().default('subagent'),
  projectTeam: z.boolean().default(false),
  teamTask: z.boolean().default(false),
  writerPresets: (z.array(z.string().min(1)).min(1) as z<string[] | undefined>).default(undefined),
  readerPresets: (z.array(z.string().min(1)).min(1) as z<string[] | undefined>).default(undefined),
  modelSelection: z.boolean().default(false),
  modelDiscovery: z.boolean().default(false),
  presetDiscovery: z.boolean().default(false),
  presetDiscoveryMaxBytes: z.number().step(1).min(1).max(Number.MAX_SAFE_INTEGER),
  // Prevent Schemastery from materializing omitted agentOptions as `{}`.
  agentOptions: z.object({
    provider: z.string(),
    model: z.string(),
    reasoningEffort: z.string().min(1) as z<ReturnType<typeof ReasoningEffortId> | undefined>,
    maxTokens: z.number().step(1).min(1).max(Number.MAX_SAFE_INTEGER),
  }).default(undefined as unknown as {
    provider: string
    model: string
    reasoningEffort: ReturnType<typeof ReasoningEffortId>
    maxTokens: number
  }),
  agentPreset: z.string().min(1),
  allowedAgentPresets: (z.array(z.string().min(1)).min(1) as z<string[] | undefined>).default(undefined),
  maxDepth: z.union([z.natural().max(Number.MAX_SAFE_INTEGER), z.const('provider-managed' as const)]),
})

/**
 * Model-facing wording from the provider's conversation-history descriptor
 * ({@link SubagentProvider.inheritsParentContext}).
 * A fresh child needs a standalone prompt; a forked child already sees the
 * conversation's completed turns — telling the model to restate everything
 * (or, worse, that the child "does not see this conversation") would be false
 * for a fork.
 * @param inheritsConversation - whether the child's conversation is seeded
 *   with the parent's completed turns; this says nothing about tool, service,
 *   scope, or authority inheritance.
 * @returns the tool `description` and the `prompt` parameter description.
 */
function providerWording(inheritsConversation: boolean): { description: string; promptDescription: string } {
  if (inheritsConversation) {
    return {
      description:
        'Delegate a task to a subagent that inherits this conversation: a child agent seeded with all '
        + 'completed turns so far (it does not see the current in-flight turn). Use this when the subtask '
        + 'builds on this conversation\'s context — a follow-up analysis, '
        + 'a review, a continuation — without consuming this conversation\'s context for the work itself. '
        + 'You receive its result, not its intermediate steps.',
      promptDescription:
        'The task for the subagent. It already sees this conversation\'s completed turns, so build on them '
        + 'freely and state only what is new.',
    }
  }
  return {
    description:
      'Delegate a self-contained task to a subagent (a separate agent that works in its own context) '
      + 'to offload focused, independent work — research, a scoped '
      + 'implementation, an analysis — so it does not consume this conversation\'s context. The subagent '
      + 'returns its result, not its intermediate steps.',
    promptDescription:
      'The complete, self-contained task for the subagent. It does not share this '
      + 'conversation\'s context, so include everything it needs.',
  }
}

function resolveAssignment(config: Config, args: object, writer: boolean) {
  const { task_id: id, expected_revision: revision } = args as { task_id?: unknown; expected_revision?: unknown }
  if (!writer && id === undefined && revision === undefined) return
  if (!config.teamTask || typeof id !== 'string' || !id.trim()
    || typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 1) {
    throw new ToolArgsError(['supply a non-empty task_id and positive expected_revision together on a Team delegation tool'])
  }
  return { id: id as TeamTaskId, revision }
}

/**
 * Install one delegation-tool composition.
 * The owning composition shares its registrations across Agents; child startup resolves the selected preset.
 * @param ctx - Context that owns the registrations.
 * @param config - delegation-tool configuration.
 * @returns when the plugin is ready.
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  for (const field of ['persona', 'toolFilter']) {
    if (Object.hasOwn(config, field)) {
      throw new Error(`tool-subagent: ${field} is no longer supported; configure persona and tool plugins in an Agent Preset and select it with agentPreset (spawn only)`)
    }
  }
  if (config.teamTask && ctx.get('agentTeams') === undefined) {
    throw new SubagentToolError('tool-subagent: teamTask requires agentTeams', 'SUBAGENT_TOOL_INVALID_CONFIG')
  }
  if (config.writerPresets && (!config.teamTask || config.writerPresets.some(id => !config.allowedAgentPresets?.includes(id)))) {
    throw new SubagentToolError('tool-subagent: writerPresets requires teamTask and allowedAgentPresets containing every writer',
      'SUBAGENT_TOOL_INVALID_CONFIG')
  }
  if (config.readerPresets?.some(id => !config.allowedAgentPresets?.includes(id) || config.writerPresets?.includes(id))) {
    throw new SubagentToolError('tool-subagent: readerPresets must be allowed non-writer presets', 'SUBAGENT_TOOL_INVALID_CONFIG')
  }
  const presetDiscovery = resolvePresetDiscovery(config)
  const presets = new SubagentPresetSelection(config)
  if (presets.configured && ctx.get('agentPresets') === undefined) {
    throw new Error('tool-subagent: agent preset selection requires the agent-presets service')
  }
  // Direct apply() bypasses Schemastery's numeric constraints. A direct-apply
  // omission stays capless (the schema default only runs through the loader).
  if (config.maxDepth !== 'provider-managed') assertSubagentMaxDepth(config.maxDepth)
  const toolName = config.toolName ?? 'subagent'

  const modelSelectionEnabled = config.modelSelection === true
  const subagentModelSelectionProjectionHandle = await ctx.sessionProjections.register(subagentModelSelectionProjectionDefinition)

  const assertSubagentProviderConfiguration = (subagentProvider: SubagentProvider): void => {
    presets.assertProvider(subagentProvider)
    if (config.teamTask && subagentProvider.prepareContinuable === undefined) {
      throw new SubagentToolError('tool-subagent: teamTask requires a local provider', 'SUBAGENT_TOOL_INVALID_CONFIG')
    }
    if (ctx.subagents.resolveMaxDepth(config.maxDepth) !== undefined && !subagentProvider.capabilities.depthLimit) {
      throw new Error(
        `tool-subagent: provider "${subagentProvider.name}" cannot enforce maxDepth (no depthLimit capability) — `
        + 'set maxDepth: \'provider-managed\' to leave the recursion budget to the provider',
      )
    }
    if (config.agentOptions !== undefined && !subagentProvider.capabilities.agentOptions) {
      throw new Error(
        `tool-subagent: provider "${subagentProvider.name}" does not support child agentOptions`,
      )
    }
    if (modelSelectionEnabled && !subagentProvider.capabilities.agentOptions) {
      throw new Error(
        `tool-subagent: provider "${subagentProvider.name}" does not support child model selection`,
      )
    }
  }

  // Validate provider-owned config outside the optional LLM binding so an
  // invalid provider always rejects its registration or this plugin's load.
  ctx.on('subagent/provider-added', (subagentProvider) => {
    if (subagentProvider.name === config.provider) assertSubagentProviderConfiguration(subagentProvider)
  })
  const initialProvider = ctx.subagents.getProvider(config.provider)
  if (initialProvider !== undefined) assertSubagentProviderConfiguration(initialProvider)

  if (config.modelDiscovery === true) registerListSubagentModels(ctx, subagentModelSelectionProjectionHandle)

  // Load order and HMR replacement can change provider availability while
  // this fiber remains active.
  let mounted: { subagentProvider: SubagentProvider; definition: ToolDefinition; disposeTool: () => void } | undefined
  if (presetDiscovery !== undefined) {
    registerListAgentPresets(ctx, {
      toolName,
      allowedAgentPresets: presetDiscovery.allowedAgentPresets,
      projectTeam: config.projectTeam === true,
      agentPreset: config.agentPreset,
      maxBytes: presetDiscovery.maxBytes,
      ownerDefinition: () => mounted?.definition,
    })
  }
  const mount = (subagentProvider: SubagentProvider): void => {
    assertSubagentProviderConfiguration(subagentProvider)
    const wording = providerWording(subagentProvider.inheritsParentContext)
    const providerRouteDefaults = subagentProvider.agentRouteDefaults
    const route = async (parent: Agent, modelRequest: DelegationModelRequest, signal: AbortSignal) => {
      const routes = subagentModelSelectionPolicy(subagentModelSelectionProjectionHandle, parent.session)
      const modelSelectionPolicy = routes === undefined ? undefined : { routes }
      const parentOptions = parentAgentOptionsForDelegation(parent)
      const requiresRoutePreflight = hasDelegationModelRequest(modelRequest)
        || hasConfiguredLlmSelection(config.agentOptions)
      const configuredChildAgentOptions = requiresRoutePreflight && providerRouteDefaults !== undefined
        ? { ...providerRouteDefaults, ...config.agentOptions }
        : config.agentOptions
      const requestedChildAgentOptions = requestedAgentOptions(
        configuredChildAgentOptions,
        modelRequest,
        modelSelectionEnabled,
        modelSelectionPolicy,
        parentOptions,
      )
      if (requiresRoutePreflight) {
        const llm = ctx.get('llm')
        if (llm === undefined) {
          throw new Error('cannot resolve the selected child LLM route because the `llm` service is unavailable')
        }
        const inheritParentReasoningEffort = providerRouteDefaults === undefined && !hasDelegationModelRequest(modelRequest)
        await preflightChildLlmRoute(
          llm,
          parentOptions,
          requestedChildAgentOptions,
          signal,
          inheritParentReasoningEffort,
        )
        if (ctx.subagents.getProvider(config.provider) !== subagentProvider) {
          throw new Error(`subagent provider "${config.provider}" changed while resolving the child LLM route; retry the delegation`)
        }
      }
      signal.throwIfAborted()
      return requestedChildAgentOptions
    }
    const selectionDescription = providerRouteDefaults !== undefined
      ? ' Omit `provider`, `model`, and `reasoning_effort` to use child defaults, falling back to this backend\'s route defaults.'
      : ' Omit `provider`, `model`, and `reasoning_effort` to use child defaults, falling back to compatible parent values.'
    const definition = defineTool({
      name: toolName,
      description: wording.description
        + ' This tool starts an independently managed subagent and immediately returns its name. If you are still online when it finishes, the runtime automatically delivers its completion notice. The notice includes the final answer unless the child sent you a message just before finishing.'
        + (subagentProvider.prepareContinuable !== undefined
          ? ' Use `send_message` to steer it while running or continue its conversation after it finishes.'
          : ' This backend does not accept follow-up messages.')
        + (modelSelectionEnabled ? selectionDescription : '')
        + (modelSelectionEnabled && subagentProvider.inheritsParentContext
          ? ' Changing the route can prevent provider-side reuse of the inherited conversation prefix.'
          : ''),
      parameters: {
        cwd: {
          type: 'string',
          description: 'Initial child working directory. Relative paths use your current directory; omitted inherits it. Later directory changes in either agent are independent.',
        },
        description: {
          type: 'string',
          required: true,
          description: 'A short (3-5 word) description of the delegated task, for display. '
            + "Use the language of the user's current request.",
        },
        name: {
          type: 'string',
          description: 'Optional short name for the subagent, unique among the subagents you create: lower-case letters, '
            + 'digits, and hyphens, starting with a letter, at most 32 characters; lead is reserved for the root agent. Omitted names default to agent-1, agent-2, and so on.',
        },
        prompt: {
          type: 'string',
          required: true,
          description: wording.promptDescription,
        },
        ...config.teamTask ? {
          ...config.writerPresets ? {
            replace_writer: {
              type: 'boolean' as const,
              description: 'Only for explicit replacement. Stop the assigned writer and descendants and reuse their checkout at expected_revision.',
            },
          } : {},
          task_id: {
            type: 'string' as const,
            description: 'Assign a ready Team task to this new owner before delivery. Supply expected_revision. Omit both for a one-off delegation.'
              + (config.writerPresets ? ` Required with explicit write scopes for: ${config.writerPresets.join(', ')}.` : ''),
          },
          expected_revision: {
            type: 'integer' as const,
            description: 'Current revision from team_task_get. Requires task_id.',
          },
        } : {},
        ...config.teamTask && config.readerPresets ? {
          review_task_id: { type: 'string' as const, description: 'Inspect the writer task in a detached read-only checkout. Supply review_sha and omit task_id and cwd.' },
          review_sha: { type: 'string' as const, description: 'Full headSha from the writer task. Requires review_task_id.' },
        } : {},
        ...presets.choices === undefined ? {} : {
          agent_preset: {
            type: 'string' as const,
            enum: [...presets.choices],
            description: presets.description,
          },
        },
        ...modelSelectionEnabled ? {
          provider: {
            type: 'string' as const,
            description: 'Child LLM provider id; requires `model`.',
          },
          model: {
            type: 'string' as const,
            description: 'Model id within that provider; requires `provider`.',
          },
          reasoning_effort: {
            type: 'string' as const,
            description: 'Reasoning effort id; requires `provider` and `model`. Omit to use the selected model\'s default, even when it matches the parent or configured route.',
          },
        } : {},
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            kind: { type: 'string', required: true, const: 'activation' },
            name: { type: 'string', required: true },
          },
        },
        render: (_args, value) => [{ type: 'text', text: `started subagent ${value.name}` }],
        presentationMeta: (_args, value) => ({ kind: value.kind, name: value.name }),
      },
      isConcurrencySafe: () => true,
      async execute(args, exec) {
        const parent = exec.agent
        if (!parent) {
          // Non-agent callers provide no parent for delegation ownership.
          throw new Error('subagent tool requires a calling agent (exec.agent was undefined)')
        }

        const agentPreset = presets.resolve(args as PresetSelectionRequest)
        const writer = agentPreset !== undefined && config.writerPresets?.includes(agentPreset) === true
        const reader = agentPreset !== undefined && config.readerPresets?.includes(agentPreset) === true
        const assignment = resolveAssignment(config, args, writer)
        const replace = (args as { replace_writer?: unknown }).replace_writer
        if (replace !== undefined && (!writer || typeof replace !== 'boolean')) throw new ToolArgsError(['replace_writer requires a writer preset and boolean'])
        const { review_task_id: reviewId, review_sha: sha } = args as { review_task_id?: unknown; review_sha?: unknown }
        const reviewing = reviewId !== undefined || sha !== undefined
        if (reviewing && (!reader || !config.teamTask || assignment || args.cwd !== undefined
          || typeof reviewId !== 'string' || !reviewId.trim() || typeof sha !== 'string' || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u.test(sha))) {
          throw new ToolArgsError(['use review_task_id and full review_sha together with a reader preset, without task_id or cwd'])
        }
        if (writer && args.cwd !== undefined) throw new ToolArgsError(['omit cwd for a writer; the Team prepares an isolated worktree'])
        const project = config.projectTeam ? teamProject(ctx, parent) : undefined
        const modelRequest = specialistRoute(project?.settings, agentPreset, args as DelegationModelRequest)
        const requestedChildAgentOptions = await route(parent, modelRequest, exec.signal)
        const maxDepth = ctx.subagents.resolveMaxDepth(config.maxDepth)
        const request = {
          ...args.cwd === undefined ? {} : { cwd: args.cwd },
          prompt: [{ type: 'text', text: args.prompt }] as ContentBlock[],
          parent,
          ...agentPreset === undefined ? {} : { agentPreset },
          ...requestedChildAgentOptions !== undefined ? { agentOptions: requestedChildAgentOptions } : {},
          ...maxDepth !== undefined ? { maxDepth } : {},
        }

        const activation = {
          provider: config.provider,
          ...reader ? { localSandbox: { mode: 'read-only' as const } } : {},
          label: args.description,
          ...args.name === undefined ? {} : { name: args.name },
          ...request,
          signal: exec.signal,
          delivery: 'parent' as const,
        }
        const start = () => {
          if (!assignment && !reviewing) return ctx.subagents.startActivation(activation)
          const team = ctx.get('agentTeams')
          if (team === undefined) throw new ToolContextUnavailableError('the Team service is unavailable; check the task before retrying')
          if (!assignment) return team.startReview(activation, reviewId as TeamTaskId, sha as string)
          return team.startTask(activation, assignment.id, assignment.revision, writer, replace === true)
        }
        const replacing = config.projectTeam && replace && assignment
          ? ctx.get('agentTeams')?.getTask(parent, assignment.id).ownerId
          : undefined
        const started = config.projectTeam
          ? await startInProject(ctx.root, project, teamProject(ctx, parent), start, replacing)
          : await start()
        return { kind: 'activation' as const, name: started.name }
      },
    })
    const disposeTool = ctx.effect(() => {
      const unregister = ctx.tools.register(definition)
      const choices = config.allowedAgentPresets?.filter(id => !config.readerPresets?.includes(id) && !config.writerPresets?.includes(id))
      const unregisterAssessment = config.projectTeam && config.teamTask && choices?.length
        ? ctx.tools.register(assessmentTool(ctx, {
          delegation: definition, provider: config.provider, maxDepth: config.maxDepth, choices, route,
        }))
        : undefined
      const unregisterSpecialist = config.projectTeam && config.teamTask
        ? ctx.on('agent-team/specialist', (parent, action) => {
          const agentPreset = (action === 'handoff' ? config.writerPresets : config.readerPresets)?.[0]
          if (!agentPreset || ctx.tools.executable(toolName, parent) !== definition) return
          return async (signal, replacing, start) => {
            const project = teamProject(ctx, parent)
            const agentOptions = await route(parent, specialistRoute(project?.settings, agentPreset, {}), signal)
            if (ctx.tools.executable(toolName, parent) !== definition) {
              throw new ToolContextUnavailableError('The coordinator changed. Refresh the task before retrying.')
            }
            const maxDepth = ctx.subagents.resolveMaxDepth(config.maxDepth)
            const text = action === 'handoff'
              ? 'Continue the assigned task. Check the latest review, preserve local edits and submit the revised result.'
              : 'Read the task and assigned draft. Verify the exact commit independently and record findings with team_draft_review.'
            return startInProject(ctx.root, project, teamProject(ctx, parent), () => start({
              parent, signal, agentPreset, provider: config.provider, label: agentPreset, delivery: 'parent',
              ...agentOptions && { agentOptions }, ...maxDepth !== undefined && { maxDepth },
              prompt: [{ type: 'text', text }],
            }), replacing)
          }
        })
        : undefined
      delegationTools.add(definition)
      return () => {
        unregisterSpecialist?.()
        unregisterAssessment?.()
        delegationTools.delete(definition)
        unregister()
      }
    })
    // oxlint-disable-next-line typescript/no-misused-promises -- Tool and guidance disposal are synchronous.
    mounted = { subagentProvider, definition, disposeTool }
  }

  // Register listeners before checking presence so no synchronous change is missed.
  ctx.on('subagent/provider-added', (subagentProvider) => {
    if (subagentProvider.name === config.provider && mounted === undefined) mount(subagentProvider)
  })
  ctx.on('subagent/provider-removed', (name) => {
    if (name !== config.provider || mounted === undefined) return
    mounted.disposeTool()
    mounted = undefined
  })
  const present = ctx.subagents.getProvider(config.provider)
  if (present !== undefined) {
    mount(present)
  } else {
    // A backend fiber may activate later; a misspelled provider remains visible in this log.
    ctx.logger.info(`subagent provider "${config.provider}" not registered yet; the "${config.toolName ?? 'subagent'}" tool will register when it appears`)
  }
  ctx.systemPrompt.section({
    name: `tool:${toolName}`,
    order: ctx.systemPrompt.getSectionOrder('TOOL_SUBAGENT'),
    text: (context) => {
      if (mounted === undefined) return ''
      const visible = [...delegationTools]
        .filter(tool => ctx.tools.get(tool.name, context.scope) === tool)
        .map(tool => tool.name)
        .sort()
      if (visible[0] !== toolName) return ''
      const names = visible.map(name => `\`${name}\``).join(' or ')
      return `Start independent delegations with ${names} together in one assistant message and continue useful work while they run. When only waiting for their results remains, end your turn instead of sleeping or polling; the next result starts a new turn. Collect the subagent results required to complete the task before giving the user a final answer.\n\nBash, formatters, code generators, and scripts can overwrite concurrent edits without conflict detection; coordinate their changes explicitly. The agent integrating the work must review the final diff and run relevant tests.`
    },
  })
  ctx.systemPrompt.context({
    name: `tool:${toolName}:depth`,
    order: ctx.systemPrompt.getContextOrder('SUBAGENT_DELEGATION'),
    text: (context) => {
      if (context.agent === undefined || mounted === undefined
        || ctx.tools.get(toolName, context.scope) !== mounted.definition) return ''
      const maxDepth = ctx.subagents.resolveMaxDepth(config.maxDepth)
      if (maxDepth === undefined) return ''
      const depth = delegationDepthOf(context.agent)
      if (depth < maxDepth) return ''
      return `Delegation depth for \`${toolName}\`: current ${depth}, maximum ${maxDepth}, remaining levels 0.`
        + ` Do not call \`${toolName}\` at this depth; carry out the work directly.`
    },
  })
}
