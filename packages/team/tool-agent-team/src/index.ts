/** Conditionally available task-board tools and guidance for Agent Teams. */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { Agent } from '@ocean/ocean-agent'
import { SubagentError } from '@ocean/ocean-subagent'
import { TeamTaskId } from '@ocean/ocean-agent-team'
import type {
  TeamDraftAcceptance,
  TeamDraftAssignment,
  TeamDraftReview,
  TeamDraftSnapshot,
  TeamTaskView,
} from '@ocean/ocean-agent-team'
import { defineTool } from '@ocean/ocean-tools'
import { defineEffectTool } from '@ocean/ocean-tools/pipeline'
import type { InferValue, ValueSchemaSpec } from '@ocean/ocean-tools'

/** Cordis plugin name. */
export const name = 'tool-agent-team'
/** Services required by the Team tool plugin. */
export const inject = ['agentTeams', 'subagents', 'tools', 'systemPrompt']

/** The Team tool plugin takes no configuration. */
export type Config = Record<never, never>

/** Loader schema for the opt-in Team tool plugin. */
export const Config: z<Config> = z.object({})

/** Configuration keys removed when Team reused subagent creation and messaging. */
const REMOVED_CONFIG_KEYS = ['interrupt', 'freshProvider', 'forkProvider'] as const

/** Model-facing collaboration guidance shared by Lead and teammates. */
const TEAM_POLICY = `Agent Teams is available in this session.

Check your working directory before starting. Members in separate checkouts see different files. For commit review use the task headSha and verify HEAD in the assigned checkout. Split write work into disjoint scopes, record expected write scopes on shared tasks, and use task dependencies when work must be ordered. Write-scope overlap is advisory, not a lock.

Use the names returned by subagent, subagent_fork, or list_agents as owner when assigning or filtering shared tasks. The root can reassign tasks to itself or any continuable descendant; other agents claim ready tasks themselves. Shared-task workflow is list, get, claim with the current revision, perform the work, then complete. Task readiness never starts an owner. The root agent must wait for required teammates before giving the final answer.

Task changes do not end wait_agent calls, add inbox messages, or start idle agents. Use send_message when another agent needs to act on a task.`

/** Shared task fields visible to the model. Host checkout paths stay on the board. */
const TASK_VIEW_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: { type: 'string', required: true },
    revision: { type: 'integer', required: true },
    subject: { type: 'string', required: true },
    description: { type: 'string', required: true },
    priority: { type: 'string', enum: ['high', 'normal', 'low'] },
    planId: { type: 'string', description: 'Plan that published this task; absent outside a plan.' },
    status: { type: 'string', required: true, enum: ['pending', 'in_progress', 'completed', 'deleted'] },
    owner: { type: 'string' },
    headSha: { type: 'string' },
    commitPendingSha: { type: 'string' },
    blockedBy: { type: 'array', required: true, items: { type: 'string' } },
    writeScopes: { type: 'array', required: true, items: { type: 'string' } },
    ready: { type: 'boolean', required: true },
    writeScopeWarnings: { type: 'array', required: true, items: { type: 'string' } },
  },
} as const

/** One published plan as the model sees it: request, goal, criteria, and its tasks. */
const PLAN_VIEW_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: { type: 'string', required: true },
    request: { type: 'string', required: true },
    goal: { type: 'string', required: true },
    criteria: { type: 'string', required: true },
    completed: { type: 'integer', required: true },
    tasks: { type: 'array', required: true, items: TASK_VIEW_SCHEMA },
  },
} as const

const TASK_LIST_VALUE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    tasks: { type: 'array', required: true, items: TASK_VIEW_SCHEMA },
    nextCursor: { type: 'integer' },
  },
} as const

/** One immutable result-draft snapshot as the model sees it: the author is named. */
type NamedDraftSnapshot = {
  readonly revision: number
  readonly taskId: string
  readonly taskRevision: number
  readonly author: string
  readonly snapshot: string
}

/** One reviewer assignment as the model sees it: the reviewer is named. */
type NamedDraftAssignment = {
  readonly revision: number
  readonly taskId: string
  readonly taskRevision: number
  readonly draftRevision: number
  readonly reviewer: string
}

/** One preliminary review as the model sees it: the reviewer is named. */
type NamedDraftReview = {
  readonly taskId: string
  readonly taskRevision: number
  readonly draftRevision: number
  readonly assignmentRevision: number
  readonly reviewer: string
  readonly verdict: string
  readonly blocking?: string[]
}

/** One Lead version decision as the model sees it: the Lead is named. */
type NamedDraftAcceptance = {
  readonly taskId: string
  readonly taskRevision: number
  readonly draftRevision: number
  readonly assignmentRevision: number
  readonly decision: 'accept' | 'rework'
  readonly acceptedBy: string
  readonly summary: string
  readonly limitations?: string
  readonly userDecisions?: string
}

/** One named draft snapshot in the tool output schema. */
const DRAFT_SNAPSHOT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    revision: { type: 'integer', required: true },
    taskId: { type: 'string', required: true },
    taskRevision: { type: 'integer', required: true },
    author: { type: 'string', required: true },
    snapshot: { type: 'string', required: true },
  },
} as const

/** One named reviewer assignment in the tool output schema. */
const DRAFT_ASSIGNMENT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    revision: { type: 'integer', required: true },
    taskId: { type: 'string', required: true },
    taskRevision: { type: 'integer', required: true },
    draftRevision: { type: 'integer', required: true },
    reviewer: { type: 'string', required: true },
  },
} as const

/** Revision binding shared by every draft-fact output schema. */
const DRAFT_FACT_REVISIONS = {
  taskId: { type: 'string', required: true },
  taskRevision: { type: 'integer', required: true },
  draftRevision: { type: 'integer', required: true },
  assignmentRevision: { type: 'integer', required: true },
} as const

/** One named preliminary review in the tool output schema. */
const DRAFT_REVIEW_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    ...DRAFT_FACT_REVISIONS,
    reviewer: { type: 'string', required: true },
    verdict: { type: 'string', required: true },
    blocking: { type: 'array', items: { type: 'string' } },
  },
} as const

/** One named Lead version decision in the tool output schema. */
const DRAFT_ACCEPTANCE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    ...DRAFT_FACT_REVISIONS,
    decision: { type: 'string', required: true, enum: ['accept', 'rework'] },
    acceptedBy: { type: 'string', required: true },
    summary: { type: 'string', required: true },
    limitations: { type: 'string' },
    userDecisions: { type: 'string' },
  },
} as const

/** Result of one draft mutation: its committed fact plus its own strict receipt. */
const DRAFT_MUTATION_VALUE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    confirmed: { type: 'boolean', required: true },
    draft: { ...DRAFT_SNAPSHOT_SCHEMA },
    assignment: { ...DRAFT_ASSIGNMENT_SCHEMA },
    review: { ...DRAFT_REVIEW_SCHEMA },
    acceptance: { ...DRAFT_ACCEPTANCE_SCHEMA },
  },
} as const

/** Current team_draft_get facts: confirmed stays false, and stale marks name facts whose bound combination no longer matches. */
const DRAFT_FACTS_VALUE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    taskId: { type: 'string', required: true },
    taskRevision: { type: 'integer', required: true },
    draft: { ...DRAFT_SNAPSHOT_SCHEMA },
    assignment: {
      ...DRAFT_ASSIGNMENT_SCHEMA,
      properties: { ...DRAFT_ASSIGNMENT_SCHEMA.properties, stale: { type: 'boolean', required: true } },
    },
    review: {
      ...DRAFT_REVIEW_SCHEMA,
      properties: { ...DRAFT_REVIEW_SCHEMA.properties, stale: { type: 'boolean', required: true } },
    },
    acceptance: {
      ...DRAFT_ACCEPTANCE_SCHEMA,
      properties: { ...DRAFT_ACCEPTANCE_SCHEMA.properties, stale: { type: 'boolean', required: true } },
    },
    confirmed: { type: 'boolean', required: true },
  },
} as const

/** Result of one draft mutation as the model sees it. */
type NamedDraftValue = {
  readonly confirmed: boolean
  readonly draft?: NamedDraftSnapshot
  readonly assignment?: NamedDraftAssignment
  readonly review?: NamedDraftReview
  readonly acceptance?: NamedDraftAcceptance
}

/** Committed Team pause value as the model sees it. */
const PAUSE_VALUE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    paused: { type: 'boolean', required: true },
    note: { type: 'string' },
  },
} as const

/** Full draft facts view of team_draft_get as the model sees it. */
type NamedDraftFactsValue = {
  readonly taskId: string
  readonly taskRevision: number
  readonly draft?: NamedDraftSnapshot
  readonly assignment?: NamedDraftAssignment & { readonly stale: boolean }
  readonly review?: NamedDraftReview & { readonly stale: boolean }
  readonly acceptance?: NamedDraftAcceptance & { readonly stale: boolean }
  readonly confirmed: boolean
}

/**
 * Declare one canonical output schema with compact model-facing JSON. Every
 * Team result is a fixed record, so the declared schema is what makes the
 * compiler check `execute` against the value the model is promised.
 * @param schema - canonical value schema for one tool.
 * @returns the `output` declaration accepted by {@link defineTool}.
 */
function jsonOutput<const S extends ValueSchemaSpec>(schema: S): {
  schema: S
  render: (args: unknown, value: InferValue<S>) => [{ type: 'text'; text: string }]
} {
  return {
    schema,
    render: (_args: unknown, value: InferValue<S>) => [{ type: 'text', text: JSON.stringify(value) }],
  }
}

/** One task as the model sees it: the owner's Session id is replaced by its agent name. */
type NamedTaskView = Omit<TeamTaskView, 'ownerId' | 'ownerName' | 'worktree' | 'pull' | 'handoff'> & {
  readonly owner?: string
  readonly headSha?: string
  readonly commitPendingSha?: string
}

/** Recover the exact caller guaranteed by conditional Team-tool discovery. */
function callingAgent(agent: Agent | undefined, toolName: string): Agent {
  /* v8 ignore next 2 -- The Team condition rejects callers without an Agent before execution. */
  if (agent === undefined) throw new Error(`${toolName} requires a calling Agent`)
  return agent
}

/** Replace the draft author's Session id with its agent name. */
function namedDraft({ authorId, authorName, ...draft }: TeamDraftSnapshot): NamedDraftSnapshot {
  return { ...draft, author: authorName ?? authorId }
}

/** Replace the assignment reviewer's Session id with its agent name. */
function namedAssignment(
  { reviewerId, reviewerName, stale: _stale, ...assignment }: TeamDraftAssignment & { stale?: boolean },
): NamedDraftAssignment {
  return { ...assignment, reviewer: reviewerName ?? reviewerId }
}

/** Replace the review reviewer's Session id with its agent name. */
function namedReview({ reviewerId, reviewerName, stale: _stale, ...review }: TeamDraftReview & { stale?: boolean }): NamedDraftReview {
  return { ...review, reviewer: reviewerName ?? reviewerId }
}

/** Replace the decision Lead's Session id with its agent name. */
function namedAcceptance(
  { acceptedBy, acceptedByName, stale: _stale, ...acceptance }: TeamDraftAcceptance & { stale?: boolean },
): NamedDraftAcceptance {
  return { ...acceptance, acceptedBy: acceptedByName ?? acceptedBy }
}

/** Report one draft mutation value with named participants. */
function namedDraftValue(value: {
  confirmed: boolean
  draft?: TeamDraftSnapshot
  assignment?: TeamDraftAssignment
  review?: TeamDraftReview
  acceptance?: TeamDraftAcceptance
}): NamedDraftValue {
  return {
    confirmed: value.confirmed,
    ...value.draft === undefined ? {} : { draft: namedDraft(value.draft) },
    ...value.assignment === undefined ? {} : { assignment: namedAssignment(value.assignment) },
    ...value.review === undefined ? {} : { review: namedReview(value.review) },
    ...value.acceptance === undefined ? {} : { acceptance: namedAcceptance(value.acceptance) },
  }
}

/**
 * Register Team tools and guidance selected by each caller's root Session mode.
 * @param ctx - context carrying Team, subagent, tool, and system prompt services.
 * @param config - the empty plugin configuration; removed keys fail at load.
 */
export function apply(ctx: Context, config: Config = {}): void {
  for (const key of REMOVED_CONFIG_KEYS) {
    if (Object.hasOwn(config, key)) {
      throw new Error(`tool-agent-team: ${key} is no longer supported; create teammates with a subagent tool`)
    }
  }
  const withOwnerName = ({ ownerId, ownerName, worktree, pull: _pull, handoff: _handoff, ...task }: TeamTaskView): NamedTaskView => ({
    ...task,
    ...ownerId === undefined ? {} : { owner: ownerName ?? ownerId },
    ...worktree ? { headSha: worktree.headSha } : {},
    ...worktree?.commitPendingSha ? { commitPendingSha: worktree.commitPendingSha } : {},
  })
  const enabled = (agent: Agent | undefined): boolean => {
    if (agent === undefined) return false
    try {
      return ctx.agentTeams.isEnabled(agent)
    } catch (error: unknown) {
      if (!(error instanceof SubagentError) || error.code !== 'UNAUTHORIZED') throw error
      // An independently resumed child has no active root to supply Team mode.
      return false
    }
  }
  ctx.systemPrompt.section({
    name: 'team:policy',
    order: ctx.systemPrompt.getSectionOrder('TEAM_POLICY'),
    text: ({ agent }) => enabled(agent) ? TEAM_POLICY : '',
  })
  ctx.tools.register(defineEffectTool(ctx, {
    name: 'team_task_create',
    description: 'Create one unowned pending task on the shared Team task board.',
    parameters: {
      subject: { type: 'string', required: true, description: 'Concise task title.' },
      description: { type: 'string', required: true, description: 'Complete task details and acceptance criteria.' },
      blocked_by: { type: 'array', items: { type: 'string' }, description: 'Task ids that must complete first.' },
      write_scopes: {
        type: 'array',
        items: { type: 'string' },
        description: 'Advisory workspace-relative file or directory prefixes this task expects to modify.',
      },
    },
    output: jsonOutput(TASK_VIEW_SCHEMA),
    async execute(args, exec, receipt) {
      const caller = callingAgent(exec.agent, 'team_task_create')
      const task = await ctx.agentTeams.createTaskForTool(caller, {
        subject: args.subject,
        description: args.description,
        ...args.blocked_by === undefined ? {} : { blockedBy: args.blocked_by.map(TeamTaskId) },
        ...args.write_scopes === undefined ? {} : { writeScopes: args.write_scopes },
      }, exec.signal, receipt)
      return withOwnerName(task)
    },
  }), { when: ({ agent }) => enabled(agent) })

  ctx.tools.register(defineEffectTool(ctx, {
    name: 'team_plan_publish',
    description: 'Publish the complete plan for one user request as a single change; every step becomes a shared Team task. '
      + 'Pass the user request text verbatim. A repeated request returns its existing plan instead of creating duplicate tasks. '
      + 'Only the Team Lead publishes plans.',
    parameters: {
      request: { type: 'string', required: true, description: 'Verbatim text of the user request this plan answers.' },
      goal: { type: 'string', required: true, description: 'Overall goal of the plan.' },
      criteria: { type: 'string', required: true, description: 'Completion criteria of the whole plan.' },
      steps: {
        type: 'array', required: true, description: 'Plan steps in execution order; each step needs a goal and an acceptance criterion.',
        items: {
          type: 'object', additionalProperties: false,
          properties: {
            key: { type: 'string', required: true, description: 'Step key that other steps depend on.' },
            subject: { type: 'string', required: true, description: 'Step goal: concise task title.' },
            description: { type: 'string', required: true, description: 'Step acceptance criterion.' },
            depends_on: { type: 'array', items: { type: 'string' }, description: 'Keys of the steps that must complete first.' },
            write_scopes: {
              type: 'array', items: { type: 'string' },
              description: 'Advisory workspace-relative file or directory prefixes this step expects to modify.',
            },
          },
        },
      },
      repeat: {
        type: 'string', enum: ['existing', 'new'],
        description: 'Only when the request text already has an unfinished plan: return that plan or publish another one.',
      },
    },
    output: jsonOutput(PLAN_VIEW_SCHEMA),
    async execute(args, exec, receipt) {
      const caller = callingAgent(exec.agent, 'team_plan_publish')
      const plan = await ctx.agentTeams.publishPlanForTool(caller, {
        request: args.request,
        goal: args.goal,
        criteria: args.criteria,
        steps: args.steps.map(step => ({
          key: step.key,
          subject: step.subject,
          description: step.description,
          blockedBy: step.depends_on ?? [],
          writeScopes: step.write_scopes ?? [],
        })),
        ...args.repeat === undefined ? {} : { repeat: args.repeat },
      }, exec.signal, receipt)
      const { sourceMessageId: _sourceMessageId, ...view } = plan
      return { ...view, tasks: view.tasks.map(withOwnerName) }
    },
  }), { when: ({ agent }) => enabled(agent) })

  ctx.tools.register(defineTool({
    name: 'team_task_list',
    description: 'List shared tasks, including readiness, owner, revision, blockers, and write-scope warnings.',
    parameters: {
      status: {
        type: 'string',
        enum: ['pending', 'in_progress', 'completed'],
        description: 'Optional exact status filter.',
      },
      owner: { type: 'string', description: 'Optional owner agent name filter; cannot be combined with unowned.' },
      unowned: { type: 'boolean', description: 'Filter tasks by whether they have no owner; cannot be combined with owner.' },
      ready: { type: 'boolean', description: 'Optional readiness filter.' },
      cursor: { type: 'integer', description: 'Zero-based result offset. Defaults to 0.' },
      limit: { type: 'integer', description: 'Number of rows, 1 through 100. Defaults to 50.' },
    },
    output: jsonOutput(TASK_LIST_VALUE_SCHEMA),
    // Board reads project the Team Lead journal without appending to it.
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      const cursor = args.cursor ?? 0
      const limit = args.limit ?? 50
      if (!Number.isSafeInteger(cursor) || cursor < 0) throw new Error('cursor must be a non-negative safe integer')
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new Error('limit must be an integer from 1 through 100')
      const caller = callingAgent(exec.agent, 'team_task_list')
      if (args.owner !== undefined && args.unowned !== undefined) throw new Error('owner and unowned filters cannot be combined')
      const owner = args.owner === undefined
        ? undefined
        : await ctx.subagents.resolveName(caller, args.owner, exec.signal)
      const filtered = ctx.agentTeams.listTasks(caller).filter(task =>
        (args.status === undefined || task.status === args.status)
        && (owner === undefined || task.ownerId === owner)
        && (args.unowned === undefined || (task.ownerId === undefined) === args.unowned)
        && (args.ready === undefined || task.ready === args.ready))
      const page = filtered.slice(cursor, cursor + limit)
      return {
        tasks: page.map(withOwnerName),
        ...(cursor + limit < filtered.length ? { nextCursor: cursor + limit } : {}),
      }
    },
  }), { when: ({ agent }) => enabled(agent) })

  ctx.tools.register(defineTool({
    name: 'team_task_get',
    description: 'Read the complete latest value of one shared task before changing or executing it.',
    parameters: {
      task_id: { type: 'string', required: true, description: 'Shared task id.' },
    },
    output: jsonOutput(TASK_VIEW_SCHEMA),
    // Board reads project the Team Lead journal without appending to it.
    isConcurrencySafe: () => true,
    execute(args, exec) {
      const caller = callingAgent(exec.agent, 'team_task_get')
      const task = ctx.agentTeams.getTask(caller, TeamTaskId(args.task_id))
      return Promise.resolve(withOwnerName(task))
    },
  }), { when: ({ agent }) => enabled(agent) })

  ctx.tools.register(defineEffectTool(ctx, {
    name: 'team_task_update',
    description: 'Compare-and-set a shared task action using the latest revision from team_task_get or team_task_list.',
    parameters: {
      task_id: { type: 'string', required: true, description: 'Shared task id.' },
      expected_revision: { type: 'integer', required: true, description: 'Current task revision used as the CAS precondition.' },
      action: {
        type: 'string',
        required: true,
        enum: ['claim', 'release', 'edit', 'set_dependencies', 'complete', 'reopen', 'reassign', 'delete'],
        description: 'Task transition to apply.',
      },
      subject: { type: 'string', description: 'Replacement title for edit.' },
      description: { type: 'string', description: 'Replacement details for edit.' },
      blocked_by: { type: 'array', items: { type: 'string' }, description: 'Complete blocker list for set_dependencies.' },
      write_scopes: { type: 'array', items: { type: 'string' }, description: 'Replacement advisory write scopes for edit.' },
      owner: { type: 'string', description: 'Agent name of the root or any continuable descendant for root-only reassign; omit to unassign.' },
    },
    output: jsonOutput(TASK_VIEW_SCHEMA),
    async execute(args, exec, receipt) {
      const caller = callingAgent(exec.agent, 'team_task_update')
      const taskId = TeamTaskId(args.task_id)
      const task = await ctx.agentTeams.updateTaskForTool(caller, {
        taskId,
        expectedRevision: args.expected_revision,
        action: args.action,
        ...args.subject === undefined ? {} : { subject: args.subject },
        ...args.description === undefined ? {} : { description: args.description },
        ...args.blocked_by === undefined ? {} : { blockedBy: args.blocked_by.map(TeamTaskId) },
        ...args.write_scopes === undefined ? {} : { writeScopes: args.write_scopes },
        ...args.owner === undefined ? {} : { owner: await ctx.subagents.resolveName(caller, args.owner, exec.signal) },
      }, exec.signal, receipt)
      return withOwnerName(task)
    },
  }), { when: ({ agent }) => enabled(agent) })

  ctx.tools.register(defineEffectTool(ctx, {
    name: 'team_task_commit',
    description: 'Commit only the listed files locally in your assigned checkout. No push. '
      + 'Use the returned task revision and headSha for a fresh submission and review. '
      + 'If the outcome is unknown, read team_task_get and check Git before retrying.',
    parameters: {
      task_id: { type: 'string', required: true, description: 'Your active writing task.' },
      expected_revision: { type: 'integer', required: true, description: 'Latest task revision from team_task_get.' },
      expected_sha: { type: 'string', required: true, description: 'Full current headSha from team_task_get, verified against HEAD.' },
      files: { type: 'array', required: true, items: { type: 'string' }, description: 'Exact repository-relative paths in your scope.' },
      message: { type: 'string', required: true, description: 'Local commit message.' },
    },
    output: jsonOutput(TASK_VIEW_SCHEMA),
    async execute(args, exec, receipt) {
      const caller = callingAgent(exec.agent, 'team_task_commit')
      const task = await ctx.agentTeams.commitTask(caller, {
        taskId: TeamTaskId(args.task_id),
        expectedRevision: args.expected_revision,
        expectedSha: args.expected_sha,
        files: args.files,
        message: args.message,
      }, exec.signal, receipt)
      return withOwnerName(task)
    },
  }), {
    when: ({ agent }) => agent.session.header.agentPreset === 'teamwork-engineer' && enabled(agent)
      && ctx.agentTeams.listTasks(agent).some(task => task.status === 'in_progress' && task.ownerId === agent.id
        && task.worktree?.ownerId === agent.id && task.worktree.commitPendingSha === undefined),
  })

  ctx.tools.register(defineEffectTool(ctx, {
    name: 'team_draft_submit',
    description: 'Submit an immutable result for the exact task and draft revisions as the owner. '
      + 'After rework, provide new evidence or ask the coordinator to clarify the blocker. An unchanged snapshot is refused.',
    parameters: {
      task_id: { type: 'string', required: true, description: 'Shared task id.' },
      expected_task_revision: { type: 'integer', required: true, description: 'Current task revision from team_task_get or team_task_list; the snapshot binds to it.' },
      expected_draft_revision: {
        type: 'integer',
        required: true,
        description: 'Current draft revision this submission replaces; use 0 for the first version of the task result.',
      },
      snapshot: {
        type: 'string',
        required: true,
        description: 'Immutable bounded snapshot of at most 16384 characters with the exact inputs, result, and evidence.',
      },
    },
    output: jsonOutput(DRAFT_MUTATION_VALUE_SCHEMA),
    async execute(args, exec, receipt) {
      const caller = callingAgent(exec.agent, 'team_draft_submit')
      const result = await ctx.agentTeams.submitDraftForTool(caller, {
        taskId: TeamTaskId(args.task_id),
        expectedTaskRevision: args.expected_task_revision,
        expectedDraftRevision: args.expected_draft_revision,
        snapshot: args.snapshot,
      }, exec.signal, receipt)
      return namedDraftValue(result)
    },
  }), { when: ({ agent }) => enabled(agent) })

  ctx.tools.register(defineEffectTool(ctx, {
    name: 'team_draft_assign_reviewer',
    description: 'Assign or replace the independent reviewer of one exact draft version; only the Team Lead calls it.',
    parameters: {
      task_id: { type: 'string', required: true, description: 'Shared task id.' },
      expected_task_revision: { type: 'integer', required: true, description: 'Current task revision the assignment binds to.' },
      expected_draft_revision: { type: 'integer', required: true, description: 'Draft revision to review.' },
      expected_assignment_revision: {
        type: 'integer',
        required: true,
        description: 'Current assignment revision this assignment replaces; use 0 for the first reviewer.',
      },
      reviewer: {
        type: 'string',
        required: true,
        description: 'Agent name of the root or any continuable descendant; must differ from the draft author.',
      },
    },
    output: jsonOutput(DRAFT_MUTATION_VALUE_SCHEMA),
    async execute(args, exec, receipt) {
      const caller = callingAgent(exec.agent, 'team_draft_assign_reviewer')
      const result = await ctx.agentTeams.assignDraftReviewerForTool(caller, {
        taskId: TeamTaskId(args.task_id),
        expectedTaskRevision: args.expected_task_revision,
        expectedDraftRevision: args.expected_draft_revision,
        expectedAssignmentRevision: args.expected_assignment_revision,
        reviewer: await ctx.subagents.resolveName(caller, args.reviewer, exec.signal),
      }, exec.signal, receipt)
      return namedDraftValue(result)
    },
  }), { when: ({ agent }) => enabled(agent) })

  ctx.tools.register(defineEffectTool(ctx, {
    name: 'team_draft_review',
    description: 'Record a preliminary review of one exact draft version as the assigned reviewer; a task or assignment change after the assignment invalidates it.',
    parameters: {
      task_id: { type: 'string', required: true, description: 'Shared task id.' },
      expected_task_revision: { type: 'integer', required: true, description: 'Current task revision the review binds to.' },
      expected_draft_revision: { type: 'integer', required: true, description: 'Reviewed draft revision.' },
      expected_assignment_revision: { type: 'integer', required: true, description: 'Assignment revision this review answers.' },
      verdict: {
        type: 'string',
        required: true,
        description: 'Bounded review conclusion of at most 16384 characters; not a final acceptance.',
      },
      blocking: {
        type: 'array',
        items: { type: 'string' },
        description: 'Unresolved blocking findings; while any remain, the Lead cannot decide accept for this combination.',
      },
    },
    output: jsonOutput(DRAFT_MUTATION_VALUE_SCHEMA),
    async execute(args, exec, receipt) {
      const caller = callingAgent(exec.agent, 'team_draft_review')
      const result = await ctx.agentTeams.reviewDraftForTool(caller, {
        taskId: TeamTaskId(args.task_id),
        expectedTaskRevision: args.expected_task_revision,
        expectedDraftRevision: args.expected_draft_revision,
        expectedAssignmentRevision: args.expected_assignment_revision,
        verdict: args.verdict,
        ...args.blocking === undefined ? {} : { blocking: args.blocking },
      }, exec.signal, receipt)
      return namedDraftValue(result)
    },
  }), { when: ({ agent }) => enabled(agent) })

  ctx.tools.register(defineEffectTool(ctx, {
    name: 'team_draft_accept',
    description: 'Record the version decision for one exact draft combination as the Team Lead; accept requires a review without unresolved blocking findings, and the decision never completes the task.',
    parameters: {
      task_id: { type: 'string', required: true, description: 'Shared task id.' },
      expected_task_revision: { type: 'integer', required: true, description: 'Current task revision the decision binds to.' },
      expected_draft_revision: { type: 'integer', required: true, description: 'Decided draft revision.' },
      expected_assignment_revision: { type: 'integer', required: true, description: 'Assignment revision whose review the decision answers.' },
      decision: {
        type: 'string',
        required: true,
        enum: ['accept', 'rework'],
        description: 'Recorded disposition for the bound combination.',
      },
      limitations: { type: 'string', description: 'Remaining limitations of this result. Omit if unknown.' },
      user_decisions: { type: 'string', description: 'Summarize explicit user decisions only. This note never grants permission.' },
      summary: {
        type: 'string',
        required: true,
        description: 'Bounded decision text of at most 16384 characters.',
      },
    },
    output: jsonOutput(DRAFT_MUTATION_VALUE_SCHEMA),
    async execute(args, exec, receipt) {
      const caller = callingAgent(exec.agent, 'team_draft_accept')
      const result = await ctx.agentTeams.acceptDraftForTool(caller, {
        taskId: TeamTaskId(args.task_id),
        expectedTaskRevision: args.expected_task_revision,
        expectedDraftRevision: args.expected_draft_revision,
        expectedAssignmentRevision: args.expected_assignment_revision,
        decision: args.decision,
        summary: args.summary,
        ...args.limitations !== undefined && { limitations: args.limitations },
        ...args.user_decisions !== undefined && { userDecisions: args.user_decisions },
      }, exec.signal, receipt)
      return namedDraftValue(result)
    },
  }), { when: ({ agent }) => enabled(agent) })

  ctx.tools.register(defineEffectTool(ctx, {
    name: 'team_pause',
    description: 'Pause or resume the Team as the root agent: while paused, new subagent assignments are refused; running children and task-board changes continue.',
    parameters: {
      paused: {
        type: 'boolean',
        required: true,
        description: 'Whether new subagent assignments are refused; resuming assignments needs an explicit call with false.',
      },
      note: {
        type: 'string',
        description: 'Optional bounded intention note of at most 16384 characters, stored with the pause fact.',
      },
    },
    output: jsonOutput(PAUSE_VALUE_SCHEMA),
    async execute(args, exec, receipt) {
      const caller = callingAgent(exec.agent, 'team_pause')
      return await ctx.agentTeams.setPausedForTool(caller, {
        paused: args.paused,
        ...args.note === undefined ? {} : { note: args.note },
      }, exec.signal, receipt)
    },
  }), { when: ({ agent }) => enabled(agent) })

  ctx.tools.register(defineTool({
    name: 'team_draft_get',
    description: 'Read the current draft facts of one task; reading never confirms the draft chain.',
    parameters: {
      task_id: { type: 'string', required: true, description: 'Shared task id.' },
    },
    output: jsonOutput(DRAFT_FACTS_VALUE_SCHEMA),
    // Draft reads project the Team Lead journal without appending to it.
    isConcurrencySafe: () => true,
    execute(args, exec) {
      const caller = callingAgent(exec.agent, 'team_draft_get')
      const view = ctx.agentTeams.getDraft(caller, TeamTaskId(args.task_id))
      return Promise.resolve({
        taskId: view.taskId,
        taskRevision: view.taskRevision,
        ...view.draft === undefined ? {} : { draft: namedDraft(view.draft) },
        ...view.assignment === undefined ? {} : { assignment: { ...namedAssignment(view.assignment), stale: view.assignment.stale } },
        ...view.review === undefined ? {} : { review: { ...namedReview(view.review), stale: view.review.stale } },
        ...view.acceptance === undefined ? {} : { acceptance: { ...namedAcceptance(view.acceptance), stale: view.acceptance.stale } },
        confirmed: view.confirmed,
      } satisfies NamedDraftFactsValue)
    },
  }), { when: ({ agent }) => enabled(agent) })
}
