/** Independent assessments for a project coordinator, delivered together. */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent, AgentOptions } from '@ocean/ocean-agent'
import { SubagentError, type SubagentActivation } from '@ocean/ocean-subagent'
import { defineTool, ToolArgsError, ToolContextUnavailableError, type ToolDefinition } from '@ocean/ocean-tools'
import { specialistRoute, startInProject, teamProject, type TeamProject } from './project-team.ts'
import type { DelegationModelRequest } from './model-selection.ts'

interface AssessmentOptions {
  delegation: ToolDefinition
  provider: string
  maxDepth: number | 'provider-managed' | undefined
  choices: string[]
  route: (parent: Agent, request: DelegationModelRequest, signal: AbortSignal) => Promise<AgentOptions | undefined>
}

async function assess(
  ctx: Context, options: AssessmentOptions, parent: Agent, project: TeamProject | undefined,
  agentPreset: string, agentOptions: AgentOptions | undefined, prompt: string, signal: AbortSignal,
) {
  signal.throwIfAborted()
  const maxDepth = ctx.subagents.resolveMaxDepth(options.maxDepth)
  const activation = await startInProject(ctx.root, project, teamProject(ctx, parent), () => ctx.subagents.startActivation({
    provider: options.provider, parent, agentPreset, delivery: 'caller', signal, label: agentPreset,
    ...agentOptions && { agentOptions }, ...maxDepth !== undefined && { maxDepth },
    prompt: [{ type: 'text', text: prompt }],
    prepareInitialPrompt(child) {
      child.ctx.tools.restrict({ allow: [] })
      child.ctx.tools.guard(() => 'Independent assessment does not allow tool calls.')
      return Promise.resolve(() => {
        if (child.session.inheritedEventCount || child.ctx.tools.schemas(child).length) {
          throw new ToolContextUnavailableError('Independent assessment requires a fresh specialist with no tools.')
        }
      })
    },
  }))
  return collect(parent, activation, agentPreset, signal)
}

async function collect(parent: Agent, activation: SubagentActivation, preset: string, signal: AbortSignal) {
  const stopInput = parent.ctx.on('subagent/before-input', (_root, path) => path.includes(activation.childId)
    ? new SubagentError('Wait for the independent assessment to finish.', 'INPUT_CLOSED') : undefined)
  let stopping: Promise<void> | undefined
  const cancel = () => {
    stopping = activation.dispose()
    void stopping.catch(() => undefined)
  }
  signal.addEventListener('abort', cancel, { once: true })
  if (signal.aborted) cancel()
  try {
    const result = await activation.result
    signal.throwIfAborted()
    const text = result.output.map(block => block.type === 'text' ? block.text : '').join('\n').trim()
    if (result.stopReason !== 'completed' || !text) {
      throw new ToolContextUnavailableError(`No complete assessment from ${preset}. Check the specialist before retrying.`)
    }
    return { preset, name: activation.name, text }
  } finally {
    stopInput()
    signal.removeEventListener('abort', cancel)
    await (stopping ?? activation.dispose())
  }
}

/**
 * Build one tool that withholds both estimates until both specialists finish.
 * @param ctx - coordinator's tool context.
 * @param options - allowed non-shell roles and shared route policy.
 * @returns scoped tool definition.
 */
export function assessmentTool(ctx: Context, options: AssessmentOptions): ToolDefinition {
  const role = { type: 'string', enum: options.choices, required: true } as const
  return defineTool({
    name: 'teamwork_assess',
    description: 'Get two independent assessments of the same self-contained input. Both specialists work without tools or parent history. '
      + 'Compare their evidence before deciding. Do not include a prior answer or a preferred conclusion.',
    parameters: {
      first: { ...role, description: 'First enabled specialist preset.' },
      second: { ...role, description: 'Second enabled specialist preset.' },
      prompt: { type: 'string', required: true, description: 'Identical source materials, question and criteria for both specialists.' },
    },
    output: { schema: { type: 'string' }, render: (_args, result) => [{ type: 'text', text: result }] },
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      const parent = exec.agent
      if (!parent || ctx.tools.get(options.delegation.name, parent, exec.toolSet) !== options.delegation
        || !ctx.agentTeams.isEnabled(parent) || ctx.subagents.rootOf(parent) !== parent) {
        throw new ToolContextUnavailableError('Use independent assessment from the enabled Team coordinator.')
      }
      const project = teamProject(ctx, parent)
      const roles = [args.first, args.second]
      if (!args.prompt.trim() || roles.some(role => !options.choices.includes(role))) {
        throw new ToolArgsError(['Supply source material and two allowed specialist presets.'])
      }
      const requests = roles.map(role => specialistRoute(project?.settings, role, {}))
      const routes = await Promise.all(requests.map(request => options.route(parent, request, exec.signal)))
      const controller = new AbortController()
      const signal = AbortSignal.any([exec.signal, controller.signal])
      const run = (preset: string, index: number) => assess(ctx, options, parent, project, preset, routes[index], args.prompt, signal)
      if (project?.settings?.maxParallel === 1) return JSON.stringify([await run(args.first, 0), await run(args.second, 1)])
      const pending = roles.map(run)
      try {
        return JSON.stringify(await Promise.all(pending))
      } catch (error) {
        controller.abort()
        await Promise.allSettled(pending)
        throw error
      }
    },
  })
}
