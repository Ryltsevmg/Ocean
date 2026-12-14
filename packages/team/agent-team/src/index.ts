/** Shared task boards owned by subagent tree roots. */

import { randomUUID } from 'node:crypto'
import { Context, Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { Remote, TypertRemoteService } from '@ocean/ocean-typert-protocol'
import type { ProjectionHandle } from '@ocean/ocean-session-projection'
import type { Agent } from '@ocean/ocean-agent'
import type { MessageId } from '@ocean/ocean-llm/brand'
import type { SessionId } from '@ocean/ocean-session'
import type {} from '@ocean/ocean-goal'
import type {} from '@ocean/ocean-session-persistence'
import type {} from '@ocean/ocean-session-query'
import type { SubagentActivation, SubagentActivationSpec, SubagentDelivery } from '@ocean/ocean-subagent'
import { SubagentError } from '@ocean/ocean-subagent'
import { TeamError } from './error.ts'
import { TeamDraftBoard } from './draft-board.ts'
import { evaluateTeamGoal } from './team-goal.ts'
import { TeamJournal } from './journal.ts'
import type { TeamEffectReceipt } from './journal.ts'
import { teamProjectionDefinition, type TeamProjectionState } from './projection.ts'
import { installIntentReconstruction } from './relay.ts'
import { runTeamPull } from './team-pull.ts'
import { projectTaskList } from './task-view.ts'
import { observeJobs, recoveryTask, teamJobsDefinition, type TeamJobsState } from './team-recovery.ts'
import { inspectTeamWorktree, prepareTeamReviewWorktree } from './team-worktree.ts'
import { summarizeTeamUsage, teamUsageDefinition } from './team-usage.ts'
import type { TeamUsageMember, TeamUsageState } from './team-usage.ts'
import { TeamTaskBoard } from './task-board.ts'
import { taskHistory } from './task-history.ts'
import { TeamId, TeamOperationId, TeamTaskId } from './types.ts'
import { planRequestText, requiredText } from './validation.ts'
import type {
  AcceptTeamDraftRequest,
  AssignTeamDraftReviewerRequest,
  Config,
  CommitTeamTaskRequest,
  CreateTeamTaskRequest,
  EnqueueTeamTaskRequest,
  ReviewTeamDraftRequest,
  SendTeamUserMessageRequest,
  SetTeamPauseRequest,
  SubmitTeamDraftRequest,
  TeamDraftAcceptResult,
  TeamDraftAssignResult,
  TeamDraftReviewResult,
  TeamDraftSubmitResult,
  TeamDraftView,
  TeamPauseResult,
  TeamPlanView,
  TeamPullRecord,
  TeamPullRequest,
  TeamTaskView,
  TeamRunBudget,
  TeamGoalReport,
  TeamRecovery,
  TeamTaskHistory,
  TeamSpecialistRequest,
  PublishTeamPlanRequest,
  TeamUsageSummary,
  TeamUserMessageDelivery,
  TeamUserMessageResult,
  UpdateTeamTaskRequest,
} from './types.ts'

export type * from './types.ts'
export { TeamId, TeamMessageId, TeamTaskId } from './types.ts'
export { TeamError } from './error.ts'
declare module '@deepseek-ai/cordis' {
  interface Events {
    /**
     * Read the supervising plugin’s live counters without reserving or charging usage.
     * @param root - exact live root of the inspected team.
     * @returns the owning supervisor’s snapshot, or undefined for unrelated sessions.
     * @mode bail
     */
    'agent-team/budget'(root: Agent): TeamRunBudget | undefined
    /**
     * Resolve the coordinator's project-scoped delegation policy before an owner action.
     * @param root - Exact coordinator requesting the specialist.
     * @param action - Role selected by the task card.
     * @returns An admission function from the active coordinator tool, if available.
     * @mode bail
     */
    'agent-team/specialist'(root: Agent, action: TeamSpecialistRequest['action']): ((
      signal: AbortSignal, replacing: SessionId | undefined, start: (spec: SubagentActivationSpec) => Promise<SubagentActivation>,
    ) => Promise<SubagentActivation>) | undefined
  }
  interface Context {
    agentTeams: TeamService
  }
}

const DEFAULT_MAX_TASKS = 256
const MAX_TIMER_MS = 2_147_483_647
const DEFAULT_GIT_TIMEOUT_MS = 120_000
const DEFAULT_GIT_GRACE_MS = 3_000

/** Configuration keys removed when Team reused subagent creation and messaging. */
const REMOVED_CONFIG_KEYS = ['maxMembers', 'maxMessageBytes', 'disposalTimeoutMs'] as const

/** Validate one positive safe-integer deployment limit. */
function positiveLimit(name: string, value: number): number {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new TeamError(`${name} must be a positive safe integer`, 'TEAM_INVALID_CONFIG')
  }
  return value
}

/** Agent Teams service backed by the exact live Lead Session log. */
export class TeamService extends TypertRemoteService {
  static inject = ['agents', 'sessions', 'sessionPersistence', 'sessionProjections', 'subagents']

  static Config: z<Config> = z.object({
    maxTasks: z.number().step(1).min(1).default(DEFAULT_MAX_TASKS),
    defaultEnabled: z.boolean().default(false),
    gitTimeoutMs: z.number().step(1).min(1).max(MAX_TIMER_MS).default(DEFAULT_GIT_TIMEOUT_MS),
    gitGraceMs: z.number().step(1).min(1).max(MAX_TIMER_MS).default(DEFAULT_GIT_GRACE_MS),
  })

  private readonly launching = new WeakMap<Agent, Set<TeamTaskId>>()
  private jobs!: ProjectionHandle<TeamJobsState>
  private usage!: ProjectionHandle<TeamUsageState>
  private projection!: ProjectionHandle<TeamProjectionState>
  private readonly maxTasks: number
  private readonly defaultEnabled: boolean
  private readonly gitLimits: { timeoutMs: number; graceMs: number }
  private readonly stopping = new WeakMap<Agent, Promise<void>>()
  private journal!: TeamJournal
  private tasks!: TeamTaskBoard
  private drafts!: TeamDraftBoard

  constructor(ctx: Context, config: Config = {}) {
    super(ctx, 'agentTeams')
    for (const key of REMOVED_CONFIG_KEYS) {
      if (Object.hasOwn(config, key)) {
        throw new TeamError(
          `agent-team: ${key} is no longer supported; teammates are subagents, so subagent limits and inbox delivery apply`,
          'TEAM_INVALID_CONFIG',
        )
      }
    }
    this.maxTasks = positiveLimit('maxTasks', config.maxTasks ?? DEFAULT_MAX_TASKS)
    this.defaultEnabled = config.defaultEnabled ?? false
    this.gitLimits = {
      timeoutMs: positiveLimit('gitTimeoutMs', config.gitTimeoutMs ?? DEFAULT_GIT_TIMEOUT_MS),
      graceMs: positiveLimit('gitGraceMs', config.gitGraceMs ?? DEFAULT_GIT_GRACE_MS),
    }
    if (this.gitLimits.timeoutMs > MAX_TIMER_MS || this.gitLimits.graceMs > MAX_TIMER_MS) {
      throw new TeamError(`gitTimeoutMs and gitGraceMs cannot exceed ${MAX_TIMER_MS}`, 'TEAM_INVALID_CONFIG')
    }
  }

  protected async [Service.init](): Promise<void> {
    const ctx = this.ctx
    this.projection = await ctx.sessionProjections.register(teamProjectionDefinition)
    this.jobs = await ctx.sessionProjections.register(teamJobsDefinition)
    this.usage = await ctx.sessionProjections.register(teamUsageDefinition)
    this.journal = new TeamJournal(ctx, this.projection)
    this.tasks = new TeamTaskBoard(ctx, this.journal, this.maxTasks, this.gitLimits)
    this.drafts = new TeamDraftBoard(ctx, this.journal)
    ctx.effect(() => installIntentReconstruction(ctx, this.projection), 'agentTeams.intentReconstruction()')
    const checkWriter = (root: Agent, path: readonly SessionId[]) => {
      const state = this.projection.stateOf(root.session)
      if (state.stopPhase) return new SubagentError('Resume the stopped Team before sending input.', 'INPUT_CLOSED')
      if (state.failure || state.handoffs?.some(entry => path.includes(entry.ownerId))) {
        return new SubagentError('Writer access cannot be confirmed. Check the Team task history.', 'INPUT_CLOSED')
      }
      const closed = state.worktrees?.find(record => path.includes(record.ownerId)
        && state.tasks.find(task => task.id === record.taskId)?.status !== 'in_progress')
      if (closed) return new SubagentError(`Writer task "${closed.taskId}" is closed. Check its status before continuing.`, 'INPUT_CLOSED')
      return undefined
    }
    ctx.on('goal/before-complete', (agent, ref) => {
      const result = evaluateTeamGoal(ref.id, this.projection.stateOf(agent.session))
      return typeof result === 'string' ? result : undefined
    })
    ctx.on('subagent/before-start', (root, path) => this.isPaused(root)
      ? new SubagentError('The Team is paused. Resume it before assigning new work.', 'TEAM_PAUSED')
      : checkWriter(root, path))
    ctx.on('subagent/before-input', checkWriter)
    if (this.defaultEnabled) {
      ctx.on('agent/created', async ({ agent, source, signal }) => {
        // Child activation ownership is registered after agent/created settles.
        if (source !== 'startup' || agent.session.header.origin === 'subagent') return
        if (this.projection.stateOf(agent.session).enabled !== undefined) return
        await this.setEnabled(agent, true, signal)
      })
    }
  }

  /**
   * Read the latest accepted Team goal even after the board has been disabled.
   * @param agent - Lead owning the journal.
   * @returns completion evidence, absent before the first accepted Team goal.
   */
  @Remote
  getGoalReport(agent: Agent): TeamGoalReport | undefined {
    if (this.ctx.subagents.rootOf(agent) !== agent) throw new TeamError('open the Lead chat', 'TEAM_LEAD_REQUIRED')
    const state = this.projection.stateOf(agent.session)
    if (state.failure) throw new TeamError('check the Team journal before reading the result', 'TEAM_RECOVERY_UNAVAILABLE')
    return state.report && structuredClone(state.report)
  }

  /**
   * Inspect recorded work without waking descendants, moving Git refs or contacting GitHub.
   * @param agent - Live Lead of this board.
   * @param signal - Cancellation while reading sessions and checking worktrees.
   * @returns Owner and task observations for the selected team.
   */
  @Remote
  async getRecovery(agent: Agent, signal?: AbortSignal): Promise<TeamRecovery> {
    if (this.ctx.subagents.rootOf(agent) !== agent) throw new TeamError('open the Lead chat', 'TEAM_LEAD_REQUIRED')
    const query = this.ctx.get('sessionQuery')
    if (!query) throw new TeamError('Team recovery requires Session query', 'TEAM_RECOVERY_UNAVAILABLE')
    const abort = signal ?? new AbortController().signal
    const state = this.projection.stateOf(agent.session)
    if (state.failure) throw new TeamError('check the Team journal before recovery', 'TEAM_RECOVERY_UNAVAILABLE')
    const checkouts = new Map<TeamTaskId, TeamRecovery['tasks'][number]['checkout']>()
    for (const record of state.worktrees ?? []) {
      abort.throwIfAborted()
      try {
        checkouts.set(record.taskId, await inspectTeamWorktree(this.ctx, agent, abort, record, this.gitLimits))
      } catch (error) {
        abort.throwIfAborted()
        if (!(error instanceof TeamError)) throw error
        checkouts.set(record.taskId, 'unknown')
      }
    }
    const members: TeamRecovery['members'][number][] = []
    const observe = (id: SessionId, jobs?: TeamJobsState) => {
      const live = this.ctx.agents.get(id)
      const phase = !jobs || jobs.invalid || jobs.owner !== id ? 'unknown'
        : !live ? 'offline' : live.status === 'running' ? 'running' : 'idle'
      const counts = jobs ? observeJobs(id, jobs, this.ctx.get('jobs')?.list(id) ?? []) : { activeJobs: 0, uncertainJobs: 0 }
      return { id, phase, ...counts } satisfies TeamRecovery['members'][number]
    }
    for (const child of await this.ctx.subagents.listDescendants(agent.id, abort)) {
      let jobs: TeamJobsState | undefined
      if (child.kind !== 'diagnostic' && child.mode !== 'external') {
        try {
          jobs = await query.inspectSession(child.id, session => this.jobs.stateOf(session), abort)
        } catch (error) {
          abort.throwIfAborted()
          if (!(error instanceof Error && 'code' in error && ['SESSION_QUERY_SESSION_NOT_FOUND',
            'SESSION_QUERY_CORRUPT_SESSION', 'SESSION_QUERY_SOURCE_CONFLICT'].includes(String(error.code)))) throw error
        }
      }
      members.push(observe(child.id, jobs))
    }
    abort.throwIfAborted()
    members.unshift(observe(agent.id, this.jobs.stateOf(agent.session)))
    const current = this.projection.stateOf(agent.session)
    if (current.failure || current.tasks !== state.tasks || current.worktrees !== state.worktrees) {
      throw new TeamError('the board changed during verification. Refresh the report', 'TEAM_RECOVERY_CHANGED')
    }
    const paused = !!current.paused || current.enabled === false
    const tasks = projectTaskList(current).map(task => recoveryTask(
      task, members.find(member => member.id === task.ownerId), paused, checkouts.get(task.id) ?? 'none',
    ))
    return { paused, stopping: current.stopPhase === 'stopping', members, tasks }
  }

  /**
   * Read recorded work across the Lead and reachable nested agents without resuming them.
   * @param agent - live root authorizing this Team read.
   * @param signal - cancellation while enumerating and preparing member Sessions.
   * @returns totals and member rows, with gaps for unavailable or external histories.
   */
  @Remote
  async getUsage(agent: Agent, signal?: AbortSignal): Promise<TeamUsageSummary> {
    const root = this.ctx.subagents.rootOf(agent)
    if (root !== agent) throw new TeamError('read Team usage from the root Session', 'TEAM_LEAD_REQUIRED')
    const query = this.ctx.get('sessionQuery')
    if (!query) throw new TeamError('Team usage requires Session query', 'TEAM_USAGE_QUERY_UNAVAILABLE')
    const members: TeamUsageMember[] = []
    for (const child of await this.ctx.subagents.listDescendants(root.id, signal)) {
      if (child.kind === 'diagnostic' || child.mode === 'external') {
        members.push({ id: child.id, running: false })
        continue
      }
      try {
        members.push(await query.inspectSession(child.id, session => ({
          id: child.id, running: this.ctx.agents.get(child.id)?.status === 'running',
          usage: this.usage.stateOf(session).usage,
        }), signal))
      } catch (error) {
        signal?.throwIfAborted()
        if (!(error instanceof Error && 'code' in error && error.code === 'SESSION_QUERY_SESSION_NOT_FOUND')) throw error
        members.push({ id: child.id, running: false })
      }
    }
    signal?.throwIfAborted()
    members.unshift({ id: root.id, running: root.status === 'running', usage: this.usage.stateOf(root.session).usage })
    const budget = this.ctx.bail('agent-team/budget', root)
    return { ...summarizeTeamUsage(members, Date.now()), ...budget && { budget } }
  }

  /**
   * Read the Team selection shared by the caller's subagent tree.
   * @param caller - exact live root or descendant.
   * @returns whether Team tools and guidance are enabled.
   */
  isEnabled(caller: Agent): boolean {
    const root = this.ctx.subagents.rootOf(caller)
    return this.projection.stateOf(root.session).enabled === true
  }

  /**
   * Apply the coordinator preset's initial choice only to a fresh root.
   * @param agent - newly created or explicitly recomposed Agent.
   * @param signal - cancellation before appending the selection.
   * @returns fulfillment once the selection has a participating writer.
   */
  async initializeBoard(agent: Agent, signal?: AbortSignal): Promise<void> {
    const { header } = agent.session
    if (header.origin === 'subagent' || header.parentSession !== undefined || header.isSeeded) return
    const state = this.journal.state(agent)
    if (state.enabled === undefined) await this.setEnabled(agent, true, signal)
    if (!await this.ctx.sessions.flush(agent.session)) {
      throw new TeamError('no writer confirmed the initial Team selection', 'TEAM_MODE_PERSISTENCE_UNCONFIRMED')
    }
  }

  /**
   * Save a root Session's Team selection without stopping children or deleting tasks.
   * The selection takes effect before awaiting persistence. Tools resolve availability at
   * step preparation; prompt providers read the selection when evaluated. Task mutations
   * check the current mode when their queued operation starts; admitted operations finish.
   * @param agent - exact live root whose tree receives the selection.
   * @param enabled - selected Team mode.
   * @param signal - cancellation checked before changing the selection.
   * @returns fulfillment after the selection flushes.
   * @throws when called by a descendant or persistence fails. An appended selection remains active;
   * retrying the same selection flushes without a duplicate event.
   */
  @Remote
  async setEnabled(agent: Agent, enabled: boolean, signal?: AbortSignal): Promise<void> {
    const root = this.ctx.subagents.rootOf(agent)
    if (root !== agent) throw new TeamError('change Team mode from the root Session', 'TEAM_LEAD_REQUIRED')
    signal?.throwIfAborted()
    if (this.isEnabled(root) !== enabled) root.session.append('team/mode', { enabled })
    await this.ctx.sessions.flush(root.session)
  }

  /**
   * Read whether the caller's Team refuses new spawn assignments.
   * @param caller - exact live root or descendant.
   * @returns whether the Team-level pause is set; an area without a pause fact reads false.
   */
  isPaused(caller: Agent): boolean {
    const root = this.ctx.subagents.rootOf(caller)
    return this.projection.stateOf(root.session).paused === true
  }

  /**
   * Stop the active Lead and its managed descendants. Resume explicitly with setPaused.
   * @param agent - exact live Lead whose user requested shutdown.
   * @param signal - cancellation before accepting the stop.
   * @throws TEAM_STOP_UNCONFIRMED when shutdown or persistence could not be verified.
   */
  @Remote
  async stopTeam(agent: Agent, signal?: AbortSignal): Promise<void> {
    if (this.ctx.subagents.rootOf(agent) !== agent) throw new TeamError('open the Lead chat', 'TEAM_LEAD_REQUIRED')
    signal?.throwIfAborted()
    const prior = this.stopping.get(agent)
    if (prior) return prior
    const state = this.journal.state(agent)
    if (state.stopPhase === 'stopping') throw new TeamError('verify the previous shutdown', 'TEAM_STOP_UNCONFIRMED')
    if (state.stopPhase === 'stopped') return
    const completion = Promise.withResolvers<void>()
    this.stopping.set(agent, completion.promise)
    void this.shutdown(agent).then(() => {
      this.stopping.delete(agent)
      completion.resolve()
    }, (cause: unknown) => {
      completion.reject(new TeamError('Team stop unconfirmed. Inspect the active sessions before continuing.', 'TEAM_STOP_UNCONFIRMED', { cause }))
    })
    return completion.promise
  }

  private async shutdown(root: Agent): Promise<void> {
    const intent = this.journal.recordStop(root, 'stopping')
    const descendants = this.ctx.subagents.stopDescendants(root)
    const goals = this.ctx.get('goals')
    const goalPaused = new Promise<void>((resolve) => {
      const goal = goals?.get(root)
      if (goals && goal?.phase === 'active') {
        goals.disarm(root)
        goals.pause(root, goal)
      }
      resolve()
    })
    root.cancel({ kind: 'user' }, { keepInbox: true })
    const results = await Promise.allSettled([intent, descendants, goalPaused, root.whenIdle()])
    for (const result of results) if (result.status === 'rejected') throw result.reason
    if (this.ctx.agents.get(root.id) !== root || root.status !== 'idle' || goals?.get(root)?.phase === 'active'
      || this.ctx.agents.cleanupFailure(root)) throw new TeamError('check the Lead session', 'TEAM_STOP_UNCONFIRMED')
    await this.journal.recordStop(root, 'stopped')
  }

  /**
   * Set or clear the Team-level pause without touching the Team on/off selection,
   * running children, or the task queue. Only the root sets it; the change works
   * whether the board is enabled or disabled. A repeat of the exact current value
   * flushes without a duplicate event. The pause takes effect before awaiting
   * persistence: spawn guards read it from the projection. Task mutations never
   * check the pause; admitted spawn assignments and admitted board operations
   * finish after the append.
   * @param agent - exact live root whose area receives the pause.
   * @param request - the pause selection and an optional bounded intention note.
   * @param signal - cancellation checked before appending; omitted means no cancellation.
   * @returns the committed pause value and its latest note.
   * @throws TEAM_PAUSE_PERSISTENCE_UNCONFIRMED when the appended pause is visible but durability is unknown; read it before retrying.
   */
  @Remote
  async setPaused(agent: Agent, request: SetTeamPauseRequest, signal?: AbortSignal): Promise<TeamPauseResult> {
    return await this.applyPause(agent, request, signal)
  }

  /** Set or clear the Team-level pause on behalf of a protected tool invocation.
   * @param agent - exact live Team member.
   * @param request - the pause selection and an optional bounded intention note.
   * @param signal - invocation cancellation.
   * @param receipt - invocation-owned effect receipt.
   * @returns the committed pause value and its latest note.
   */
  // oxlint-disable-next-line @stylistic/max-len -- The generated Cordis catalog reproduces this signature verbatim.
  async setPausedForTool(agent: Agent, request: SetTeamPauseRequest, signal: AbortSignal, receipt: TeamEffectReceipt): Promise<TeamPauseResult> {
    return await this.applyPause(agent, request, signal, receipt)
  }

  /** Root-only, queue-independent pause change: append only on a value change, then flush. */
  private async applyPause(
    agent: Agent,
    request: SetTeamPauseRequest,
    signal: AbortSignal | undefined,
    receipt?: TeamEffectReceipt,
  ): Promise<TeamPauseResult> {
    const root = this.ctx.subagents.rootOf(agent)
    if (root !== agent) throw new TeamError('change the Team pause from the root Session', 'TEAM_LEAD_REQUIRED')
    signal?.throwIfAborted()
    const note = request.note === undefined ? undefined : requiredText(request.note, 'note', 16_384)
    const state = this.projection.stateOf(root.session)
    if (!request.paused && state.stopPhase) {
      if (state.stopPhase === 'stopping' || this.stopping.has(root)) {
        throw new TeamError('verify Team shutdown before resuming', 'TEAM_STOP_UNCONFIRMED')
      }
      if (receipt) throw new TeamError('only the user can resume a stopped Team', 'TEAM_USER_REQUIRED')
    }
    if ((state.paused === true) !== request.paused || note !== state.note) {
      await this.journal.appendPauseAndFlush(root, { version: 1, paused: request.paused, ...note === undefined ? {} : { note } }, receipt)
    } else {
      await this.ctx.sessions.flush(root.session)
    }
    return { paused: request.paused, ...note === undefined ? {} : { note } }
  }

  /**
   * Create one unowned pending task in the Team Lead log.
   * @param caller - exact live Team member creating the task.
   * @param request - task text, blockers, and advisory write scopes.
   * @param signal - cancellation before the task event is appended; omitted means no cancellation.
   * @returns the revision-one task view.
   * @throws TEAM_TASK_PERSISTENCE_UNCONFIRMED when the task is visible but durability is unknown; read it before retrying.
   */
  async createTask(caller: Agent, request: CreateTeamTaskRequest, signal?: AbortSignal): Promise<TeamTaskView> {
    return await this.tasks.create(caller, this.ctx.subagents.rootOf(caller), request, signal)
  }

  /**
   * Queue one user instruction without starting a turn or assigning an owner.
   * @param agent - Live coordinator.
   * @param request - Goal, criterion, priority and retry identity.
   * @param signal - Cancellation before the task is recorded.
   * @returns Latest task view after confirming the original creation.
   */
  @Remote
  async enqueueTask(agent: Agent, request: EnqueueTeamTaskRequest, signal?: AbortSignal): Promise<TeamTaskView> {
    if (this.ctx.subagents.rootOf(agent) !== agent) throw new TeamError('open the Lead chat', 'TEAM_LEAD_REQUIRED')
    return this.tasks.create(agent, agent, request, signal)
  }

  /**
   * Publish one complete plan for the Lead's own user request.
   * @param agent - Live coordinator.
   * @param request - Verbatim request text, goal, criteria, and steps.
   * @param signal - Cancellation before the plan event is appended.
   * @returns The published plan, or the plan a repeat resolves to.
   */
  async publishPlan(agent: Agent, request: PublishTeamPlanRequest, signal?: AbortSignal): Promise<TeamPlanView> {
    if (this.ctx.subagents.rootOf(agent) !== agent) throw new TeamError('open the Lead chat', 'TEAM_LEAD_REQUIRED')
    return await this.tasks.publishPlan(agent, agent, request, await this.planSource(agent, request.request, signal), signal)
  }

  /**
   * Publish a plan on behalf of a protected tool invocation.
   * @param caller - exact live Lead.
   * @param request - Verbatim request text, goal, criteria, and steps.
   * @param signal - Invocation cancellation.
   * @param receipt - Invocation-owned effect receipt.
   * @returns The published plan, or the plan a repeat resolves to.
   */
  async publishPlanForTool(
    caller: Agent, request: PublishTeamPlanRequest, signal: AbortSignal, receipt: TeamEffectReceipt,
  ): Promise<TeamPlanView> {
    if (this.ctx.subagents.rootOf(caller) !== caller) throw new TeamError('only the Team Lead publishes plans', 'TEAM_LEAD_REQUIRED')
    return await this.tasks.publishPlan(caller, caller, request, await this.planSource(caller, request.request, signal), signal, receipt)
  }

  /**
   * Resolve the human message that a verbatim request quotes.
   * @param agent - Live coordinator whose Session holds the message.
   * @param request - Request text as the user wrote it.
   * @param signal - Cancellation during observation.
   * @returns Identity of the latest own human message with the same normalized text.
   * @throws TEAM_PLAN_REQUEST_UNMATCHED when the Session holds no such human message.
   */
  private async planSource(agent: Agent, request: string, signal?: AbortSignal): Promise<MessageId> {
    const query = this.ctx.get('sessionQuery')
    if (!query) throw new TeamError('plan publication requires Session query', 'TEAM_RECOVERY_UNAVAILABLE')
    using cut = await query.observeSession(agent.id, signal ? { signal } : {})
    const text = planRequestText(request)
    for (let index = cut.events.length - 1; index >= 0; index--) {
      const event = cut.events[index]
      if (event === undefined || event.seq < cut.inheritedEventCount) continue
      if (event.type !== 'user/message' || event.data.source.kind !== 'user') continue
      const quoted = event.data.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n')
      if (planRequestText(quoted) === text) return event.data.id
    }
    throw new TeamError('quote the user request text verbatim to publish its plan', 'TEAM_PLAN_REQUEST_UNMATCHED')
  }
  /** Create a task on behalf of a protected tool invocation.
   * @param caller - exact live Team member.
   * @param request - task fields.
   * @param signal - invocation cancellation.
   * @param receipt - invocation-owned effect receipt.
   * @returns the revision-one task view.
   */
  // oxlint-disable-next-line @stylistic/max-len -- The generated Cordis catalog reproduces this signature verbatim.
  async createTaskForTool(caller: Agent, request: CreateTeamTaskRequest, signal: AbortSignal, receipt: TeamEffectReceipt): Promise<TeamTaskView> {
    return await this.tasks.create(caller, this.ctx.subagents.rootOf(caller), request, signal, receipt)
  }

  /**
   * Start one task owner from the Lead. Before the first prompt, confirm the
   * assignment through the strict Lead checkpoint. On failure read the task.
   * A recorded owner blocks another start even when delivery is uncertain.
   * @param spec - local activation with the Lead as parent.
   * @param taskId - ready, unclaimed task.
   * @param expectedRevision - observed pending revision.
   * @param writer - require a scoped write assignment and a separate worktree. Omission keeps the supplied activation policy.
   * @param replaceWriter - explicitly stop the current writer and reuse its checkout.
   * @returns activation of the assigned child.
   */
  async startTask(
    spec: SubagentActivationSpec, taskId: TeamTaskId, expectedRevision: number, writer?: boolean, replaceWriter?: boolean,
  ): Promise<SubagentActivation> {
    if (this.ctx.subagents.rootOf(spec.parent) !== spec.parent) {
      throw new TeamError('only the Team Lead can start task owners', 'TEAM_LEAD_REQUIRED')
    }
    return this.tasks.start(spec, taskId, expectedRevision, writer === true, replaceWriter === true)
  }

  /**
   * Verify an unconfirmed writer commit without retrying any Git mutation.
   * @param agent - Live Lead of the selected task.
   * @param taskId - Task whose pending commit is visible to the owner.
   * @param expectedRevision - Revision shown in the board.
   * @param signal - Cancellation before recording verification.
   */
  @Remote
  async reconcileCommit(agent: Agent, taskId: TeamTaskId, expectedRevision: number, signal?: AbortSignal): Promise<void> {
    if (this.ctx.subagents.rootOf(agent) !== agent) throw new TeamError('open the Lead chat', 'TEAM_LEAD_REQUIRED')
    await this.tasks.reconcileCommit(agent, taskId, expectedRevision, signal ?? new AbortController().signal)
  }

  /**
   * Stop the current writer and descendants while retaining the task and checkout.
   * @param agent - live Lead whose user confirmed shutdown.
   * @param taskId - task selected in the board.
   * @param expectedRevision - revision shown at confirmation.
   * @param signal - cancellation before recording intent.
   */
  @Remote
  async stopWriter(agent: Agent, taskId: TeamTaskId, expectedRevision: number, signal?: AbortSignal): Promise<void> {
    if (this.ctx.subagents.rootOf(agent) !== agent) throw new TeamError('open the Lead chat', 'TEAM_LEAD_REQUIRED')
    await this.tasks.stop(agent, taskId, expectedRevision, signal)
  }

  /**
   * Apply an owner-only GitHub command. No device scope or model tool grants this operation.
   * @param agent - live Lead of the completed task.
   * @param request - selected action, destination and exact reviewed commit.
   * @param signal - cancellation before or during the external action.
   * @returns the recorded intent or a fresh GitHub observation.
   */
  @Remote
  async pullRequest(agent: Agent, request: TeamPullRequest, signal?: AbortSignal): Promise<TeamPullRecord> {
    if (this.ctx.subagents.rootOf(agent) !== agent) throw new TeamError('open the Lead chat', 'TEAM_LEAD_REQUIRED')
    return this.journal.transact(agent.id, async () => {
      signal?.throwIfAborted()
      const task = this.getTask(agent, request.taskId)
      const draft = this.getDraft(agent, request.taskId)
      if (task.status !== 'completed' || task.revision !== request.expectedRevision || !task.worktree
        || task.worktree.headSha !== request.expectedSha || task.worktree.commitPendingSha
        || draft.acceptance?.decision !== 'accept' || draft.acceptance.stale || !draft.review || draft.review.blocking?.length) {
        throw new TeamError('refresh the completed task and verify the accepted commit', 'TEAM_PULL_STALE')
      }
      return runTeamPull(this.ctx, agent, this.journal, task.worktree, request, signal ?? new AbortController().signal, this.gitLimits)
    })
  }

  /**
   * Commit selected files for the current writer at its observed revision.
   * @param caller - exact live writer Session.
   * @param request - task, expected commit, paths and message.
   * @param signal - cancellation during Git preparation.
   * @param receipt - invocation receipt when called by the writer tool.
   * @returns the next task revision with its verified commit.
   */
  async commitTask(
    caller: Agent, request: CommitTeamTaskRequest, signal: AbortSignal, receipt?: TeamEffectReceipt,
  ): Promise<TeamTaskView> {
    return this.tasks.commit(caller, this.ctx.subagents.rootOf(caller), request, signal, receipt)
  }

  /**
   * Replace a writer or assign a fresh independent reviewer from the owner's task card.
   * @param agent - live coordinator.
   * @param request - task and observed checkout, draft and assignment revisions.
   * @param signal - cancellation before specialist publication.
   * @returns the specialist Session after initial inbox admission.
   */
  @Remote
  async launchSpecialist(agent: Agent, request: TeamSpecialistRequest, signal?: AbortSignal): Promise<SessionId> {
    if (this.ctx.subagents.rootOf(agent) !== agent) throw new TeamError('open the Lead chat', 'TEAM_LEAD_REQUIRED')
    const { taskId, action, expectedRevision, expectedSha, draftRevision, assignmentRevision } = request
    const pending = this.launching.get(agent) ?? new Set<TeamTaskId>()
    if (pending.has(taskId)) throw new TeamError('wait for the current launch', 'TEAM_TASK_START_PENDING')
    const abort = signal ?? new AbortController().signal
    const validate = () => {
      abort.throwIfAborted()
      const task = this.getTask(agent, taskId)
      const view = this.getDraft(agent, taskId)
      if (this.isPaused(agent)) throw new TeamError('resume the Team before assigning work', 'TEAM_PAUSED')
      if (task.status !== 'in_progress' || task.revision !== expectedRevision || !task.worktree || task.worktree.commitPendingSha
        || task.worktree.headSha !== expectedSha || (view.draft?.revision ?? 0) !== draftRevision
        || (view.assignment?.revision ?? 0) !== assignmentRevision || task.handoff?.phase === 'stopping'
        || (action === 'review' && (task.handoff || task.worktree.baseSha === expectedSha || view.draft?.taskRevision !== expectedRevision
          || view.draft.authorId !== task.ownerId))) {
        throw new TeamError('refresh the task and check its owner, result and commit', 'TEAM_TASK_STALE_REVISION')
      }
      return task
    }
    const task = validate()
    const launch = agent.ctx.bail('agent-team/specialist', agent, action)
    if (!launch) throw new TeamError('open the project coordinator with this specialist enabled', 'TEAM_MEMBER_NOT_FOUND')
    pending.add(taskId)
    this.launching.set(agent, pending)
    try {
      const activation = await launch(abort, action === 'handoff' ? task.ownerId : undefined, (spec) => {
        validate()
        if (action === 'handoff') return this.startTask(spec, taskId, expectedRevision, true, true)
        return this.prepareReview(spec, taskId, expectedSha, request)
      })
      return activation.childId
    } finally {
      pending.delete(taskId)
    }
  }

  /**
   * Inspect a detached checkout without claiming the author's task.
   * @param spec - local activation requested by the Lead.
   * @param taskId - task with the recorded writer checkout.
   * @param expectedSha - complete commit ID selected for review.
   * @returns a read-only activation pinned to the requested commit.
   */
  async startReview(spec: SubagentActivationSpec, taskId: TeamTaskId, expectedSha: string): Promise<SubagentActivation> {
    return this.prepareReview(spec, taskId, expectedSha)
  }

  private async prepareReview(
    spec: SubagentActivationSpec, taskId: TeamTaskId, expectedSha: string, assignment?: TeamSpecialistRequest,
  ): Promise<SubagentActivation> {
    const lead = spec.parent
    if (this.ctx.subagents.rootOf(lead) !== lead) {
      throw new TeamError('only the Team Lead can start a review', 'TEAM_LEAD_REQUIRED')
    }
    const task = this.getTask(lead, taskId)
    if (this.isPaused(lead)) throw new TeamError('resume the Team before starting a review', 'TEAM_PAUSED')
    if (!task.worktree || task.worktree.commitPendingSha || task.worktree.headSha !== expectedSha) {
      throw new TeamError('read the latest task checkout and commit before review', 'TEAM_REVIEW_STALE')
    }
    const cwd = await prepareTeamReviewWorktree(this.ctx, spec, task.worktree, expectedSha, this.gitLimits)
    return this.ctx.subagents.startActivation({
      ...spec, cwd, localSandbox: { mode: 'read-only' },
      prompt: [{ type: 'text', text: `Review Team task ${taskId} at detached commit ${expectedSha}.\n` }, ...spec.prompt],
      prepareInitialPrompt: async (child, signal) => {
        const check = await spec.prepareInitialPrompt?.(child, signal)
        const checkRevision = (): void => {
          const current = this.getTask(lead, taskId)
          if (current.revision !== task.revision || current.worktree?.headSha !== expectedSha || current.worktree.commitPendingSha
            || (assignment && (current.handoff || this.isPaused(lead)))) {
            throw new TeamError('task changed during checkout. Read it again before review', 'TEAM_REVIEW_STALE')
          }
        }
        await this.journal.transact(lead.id, async () => {
          signal.throwIfAborted()
          checkRevision()
          await this.journal.recordReview(lead, { taskId, headSha: expectedSha, reviewerId: child.id })
        })
        if (assignment) {
          checkRevision()
          await this.drafts.assign(lead, lead, {
            taskId, expectedTaskRevision: task.revision, expectedDraftRevision: assignment.draftRevision,
            expectedAssignmentRevision: assignment.assignmentRevision, reviewer: child.id,
          }, signal, undefined, child)
        }
        return () => {
          check?.()
          checkRevision()
          if (assignment) {
            const current = this.getDraft(lead, taskId).assignment
            if (current?.reviewerId !== child.id || current.stale) {
              throw new TeamError('check the current reviewer before retrying', 'TEAM_REVIEW_STALE')
            }
          }
        }
      },
    })
  }

  /**
   * Return one task, including a deleted tombstone.
   * @param caller - exact live Team member reading the task.
   * @param id - Team-local task identity.
   * @returns the latest task value and derived readiness diagnostics.
   */
  getTask(caller: Agent, id: TeamTaskId): TeamTaskView {
    return this.tasks.get(this.ctx.subagents.rootOf(caller), id)
  }

  /**
   * List current non-deleted tasks with waiting tasks in stable priority order.
   * @param caller - exact live Team member reading the board.
   * @returns detached current task views.
   */
  listTasks(caller: Agent): TeamTaskView[] {
    return this.tasks.list(this.ctx.subagents.rootOf(caller))
  }

  /**
   * Compare-and-set one authorized task transition.
   * @param agent - exact live Team member authorizing the mutation.
   * @param request - task identity, expected revision, action, and action fields.
   * @param signal - cancellation before the task event is appended; omitted means no cancellation.
   * @returns the committed next task revision.
   * @throws TEAM_TASK_PERSISTENCE_UNCONFIRMED when the task is visible but durability is unknown; read it before retrying.
   */
  @Remote
  async updateTask(agent: Agent, request: UpdateTeamTaskRequest, signal?: AbortSignal): Promise<TeamTaskView> {
    return await this.tasks.update(agent, this.ctx.subagents.rootOf(agent), request, signal)
  }

  /** Update a task on behalf of a protected tool invocation.
   * @param caller - exact live Team member.
   * @param request - task transition and expected revision.
   * @param signal - invocation cancellation.
   * @param receipt - invocation-owned effect receipt.
   * @returns the updated task view.
   */
  // oxlint-disable-next-line @stylistic/max-len -- The generated Cordis catalog reproduces this signature verbatim.
  async updateTaskForTool(caller: Agent, request: UpdateTeamTaskRequest, signal: AbortSignal, receipt: TeamEffectReceipt): Promise<TeamTaskView> {
    return await this.tasks.update(caller, this.ctx.subagents.rootOf(caller), request, signal, receipt)
  }

  /**
   * Submit one new draft version of the task result as the current task owner.
   * The submitted snapshot binds to the exact task revision and previous draft
   * revision. The result reports the strict receipt of its own event only;
   * reading never confirms the draft chain.
   * @param caller - exact live Team member submitting the draft.
   * @param request - task identity, expected revisions, and the bounded snapshot text.
   * @param signal - cancellation before the draft event is appended; omitted means no cancellation.
   * @returns the committed snapshot with its own receipt.
   * @throws TEAM_TASK_UNAUTHORIZED when the caller is not the current task owner.
   * @param receipt - invocation-owned effect receipt.
   * @throws TEAM_DRAFT_PERSISTENCE_UNCONFIRMED when the event is visible but its strict checkpoint
   * does not confirm it; read the draft before retrying.
   */
  // oxlint-disable-next-line @stylistic/max-len -- The generated Cordis catalog reproduces this signature verbatim.
  async submitDraftForTool(caller: Agent, request: SubmitTeamDraftRequest, signal: AbortSignal, receipt: TeamEffectReceipt): Promise<TeamDraftSubmitResult> {
    return await this.drafts.submit(caller, this.ctx.subagents.rootOf(caller), request, signal, receipt)
  }

  /**
   * Assign or replace the independent reviewer of one exact draft version.
   * Only the Lead assigns; the reviewer must be a live member of the same tree
   * and must differ from the draft author.
   * @throws TEAM_DRAFT_SELF_ACCEPT when the Lead authored the draft and cannot decide it.
   * @param caller - exact live Team member assigning the reviewer.
   * @param request - task identity, expected revisions, and the reviewer identity.
   * @param signal - cancellation before the assignment event is appended; omitted means no cancellation.
   * @returns the committed assignment with its own receipt.
   * @throws TEAM_LEAD_REQUIRED when the caller is not the Team Lead.
   * @param receipt - invocation-owned effect receipt.
   * @throws TEAM_DRAFT_PERSISTENCE_UNCONFIRMED when the event is visible but its strict checkpoint
   * does not confirm it; read the draft before retrying.
   */
  // oxlint-disable-next-line @stylistic/max-len -- The generated Cordis catalog reproduces this signature verbatim.
  async assignDraftReviewerForTool(caller: Agent, request: AssignTeamDraftReviewerRequest, signal: AbortSignal, receipt: TeamEffectReceipt): Promise<TeamDraftAssignResult> {
    return await this.drafts.assign(caller, this.ctx.subagents.rootOf(caller), request, signal, receipt)
  }

  /**
   * Record one preliminary review as the assigned reviewer of one exact draft
   * version. Any task revision or assignment change made after the assignment
   * makes the review request stale; the Lead assigns again for the new
   * combination.
   * @param caller - exact live Team member submitting the review.
   * @param request - task identity, expected revisions, and the bounded verdict text.
   * @param signal - cancellation before the review event is appended; omitted means no cancellation.
   * @returns the committed review with its own receipt.
   * @throws TEAM_DRAFT_UNAUTHORIZED when the caller is not the assigned reviewer.
   * @param receipt - invocation-owned effect receipt.
   * @throws TEAM_DRAFT_PERSISTENCE_UNCONFIRMED when the event is visible but its strict checkpoint
   * does not confirm it; read the draft before retrying.
   */
  // oxlint-disable-next-line @stylistic/max-len -- The generated Cordis catalog reproduces this signature verbatim.
  async reviewDraftForTool(caller: Agent, request: ReviewTeamDraftRequest, signal: AbortSignal, receipt: TeamEffectReceipt): Promise<TeamDraftReviewResult> {
    return await this.drafts.review(caller, this.ctx.subagents.rootOf(caller), request, signal, receipt)
  }

  /**
   * Record the Lead's version decision over one exact draft combination. Only
   * the Lead decides; the decision answers the review bound to the exact task
   * revision, draft revision, and assignment revision, `accept` requires that
   * review to carry no unresolved blocking findings, and any task or draft
   * revision change afterwards makes the decision historical. It never
   * completes the task and never performs external actions.
   * @param caller - exact live Team member recording the decision.
   * @param request - task identity, expected revisions, disposition, and the bounded summary text.
   * @param signal - cancellation before the decision event is appended; omitted means no cancellation.
   * @returns the committed decision with its own receipt.
   * @throws TEAM_LEAD_REQUIRED when the caller is not the Team Lead.
   * @throws TEAM_DRAFT_BLOCKING_FINDINGS when `accept` answers a review with unresolved blocking findings.
   * @throws TEAM_DRAFT_SELF_ACCEPT when the draft author records any decision over their own snapshot.
   * @param receipt - invocation-owned effect receipt.
   * @throws TEAM_DRAFT_PERSISTENCE_UNCONFIRMED when the event is visible but its strict checkpoint
   * does not confirm it; read the draft before retrying.
   */
  // oxlint-disable-next-line @stylistic/max-len -- The generated Cordis catalog reproduces this signature verbatim.
  async acceptDraftForTool(caller: Agent, request: AcceptTeamDraftRequest, signal: AbortSignal, receipt: TeamEffectReceipt): Promise<TeamDraftAcceptResult> {
    return await this.drafts.accept(caller, this.ctx.subagents.rootOf(caller), request, signal, receipt)
  }

  /**
   * Read the Lead's own task history, including superseded decisions after reopening.
   * @param agent - live Lead whose writer can confirm the journal offset.
   * @param taskId - task on this board.
   * @param signal - cancellation during observation.
   * @returns newest entries first and whether the writer confirms their journal prefix.
   */
  @Remote
  async getTaskHistory(agent: Agent, taskId: TeamTaskId, signal?: AbortSignal): Promise<TeamTaskHistory> {
    if (this.ctx.subagents.rootOf(agent) !== agent) throw new TeamError('open the Lead chat', 'TEAM_LEAD_REQUIRED')
    const query = this.ctx.get('sessionQuery')
    if (!query) throw new TeamError('task history requires Session query', 'TEAM_RECOVERY_UNAVAILABLE')
    using cut = await query.observeSession(agent.id, signal ? { signal } : {})
    const board = cut.projections?.values.agentTeam
    if (!board || board.failure !== undefined || cut.source !== 'live') {
      throw new TeamError('check the live Team journal before reading history', 'TEAM_RECOVERY_UNAVAILABLE')
    }
    if (!board.tasks.some(task => task.id === taskId)) throw new TeamError('select a task on this board', 'TEAM_TASK_NOT_FOUND')
    const rows = taskHistory(cut.events, cut.inheritedEventCount, TeamId(agent.id), taskId)
    const checkpoint = await this.ctx.sessionPersistence.checkpointWriter(agent.session)
    signal?.throwIfAborted()
    return { rows, confirmed: checkpoint.kind === 'confirmed' && checkpoint.throughExclusive > cut.cursor }
  }

  /**
   * Read the authoritative draft facts of one task. Reading never confirms the
   * draft chain: `confirmed` stays false even when earlier mutation responses
   * carried strict receipts. Staleness marks name facts whose bound task
   * revision, draft revision, or assignment no longer matches the current
   * combination.
   *
   * Non-mutating: the read appends no event, flushes nothing, and never marks
   * an effect receipt.
   * @param agent - exact live Team member reading the draft.
   * @param taskId - Team-local task identity.
   * @returns the current facts and their staleness marks.
   */
  @Remote
  getDraft(agent: Agent, taskId: TeamTaskId): TeamDraftView {
    return this.drafts.get(this.ctx.subagents.rootOf(agent), taskId)
  }

  /**
   * Relay one user message from the Lead's team context to a Team member. The
   * relayed text's durable origin is the `team/user-intent` fact in the Lead
   * journal; delivery to the member starts only after that fact's strict
   * checkpoint confirms it, so the origin is never younger than the delivered
   * message. The member accepts the text as its own user input carrying the
   * operation id, and a repeat of the same operation resolves to the message
   * the member already produced instead of a second copy. The coordinator sees
   * the text through the fact's reconstruction at its next step, including
   * after a restore. Images are not relayed in this slice; the addressed text
   * is bounded like a pause note.
   * @param agent - exact live root whose Team receives the relay.
   * @param request - addressed member, bounded text, inbox destination, and the optional operation id of an unknown-outcome attempt.
   * @param signal - cancellation checked before appending and before delivery; omitted means no cancellation.
   * @returns the operation identity and the delivery outcome; a refusal keeps the intent fact pending.
   * @throws TEAM_LEAD_REQUIRED when the caller is not the Team Lead.
   * @throws TEAM_DISABLED when the Team mode is off; ordinary sessions keep the direct prompt channel.
   * @throws TEAM_INVALID_ARGUMENT when the text is empty or over its bound, or the target is the Lead itself.
   * @throws TEAM_MEMBER_NOT_FOUND when the target is not a continuable descendant of the root.
   * @throws TEAM_OPERATION_MISMATCH when a repeat changes the member or the text of a recorded operation.
   * @throws TEAM_USER_INTENT_PERSISTENCE_UNCONFIRMED when the fact is visible but its strict checkpoint does not confirm it;
   * no delivery starts, and the repeat reuses the operation id.
   */
  @Remote
  async sendUserMessage(agent: Agent, request: SendTeamUserMessageRequest, signal?: AbortSignal): Promise<TeamUserMessageResult> {
    const root = this.ctx.subagents.rootOf(agent)
    if (root !== agent) throw new TeamError('relay a user message from the root Session', 'TEAM_LEAD_REQUIRED')
    if (!this.isEnabled(root)) {
      throw new TeamError('relay a user message only while Team mode is enabled; ordinary sessions use the direct prompt channel', 'TEAM_DISABLED')
    }
    signal?.throwIfAborted()
    const text = requiredText(request.text, 'text', 16_384)
    if (request.childId === root.id) {
      throw new TeamError('the Lead is not a relay target; prompt the root Session directly', 'TEAM_INVALID_ARGUMENT')
    }
    const childName = await this.resolveRelayTarget(root, request.childId, signal)
    const operationId = request.operationId ?? TeamOperationId(randomUUID())
    await this.journal.transact(root.id, async () => {
      const recorded = this.journal.state(root).intents.find(intent => intent.operationId === operationId)
      if (recorded !== undefined) {
        if (recorded.childId !== request.childId || recorded.text !== text) {
          throw new TeamError(`relay operation "${operationId}" recorded a different member or text`, 'TEAM_OPERATION_MISMATCH')
        }
        return this.journal.confirmIntent(root, recorded)
      }
      await this.journal.appendIntentAndConfirm(root, {
        operationId,
        childId: request.childId,
        ...childName === undefined ? {} : { childName },
        text,
      })
    })
    signal?.throwIfAborted()
    return {
      operationId,
      delivery: await this.deliverRelay(request.childId, text, operationId, request.delivery, signal),
    }
  }

  /** Resolve a relay target through the same durable tree used by task assignment. */
  private async resolveRelayTarget(root: Agent, target: SessionId, signal?: AbortSignal): Promise<string | undefined> {
    const descendants = await this.ctx.subagents.listDescendants(root.id, signal)
    const member = descendants.find(entry => entry.kind !== 'diagnostic' && entry.mode === 'continuable' && entry.id === target)
    if (member !== undefined) return member.path
    throw new TeamError(`agent "${target}" is not a continuable descendant of this Team's root`, 'TEAM_MEMBER_NOT_FOUND')
  }

  /** Drive the delivery step of one relayed message; the intent fact stays pending on a refusal. */
  private async deliverRelay(
    childId: SessionId,
    text: string,
    operationId: TeamOperationId,
    delivery: SubagentDelivery,
    signal: AbortSignal | undefined,
  ): Promise<TeamUserMessageDelivery> {
    try {
      const { messageId } = await this.ctx.subagents.relayPrompt(
        childId,
        [{ type: 'text', text }],
        operationId,
        delivery,
        signal ?? new AbortController().signal,
      )
      return { kind: 'accepted', messageId }
    } catch (error: unknown) {
      if (error instanceof SubagentError && error.code !== 'CANCELLED') {
        return error.code === 'UNAUTHORIZED'
          ? { kind: 'refused', reason: 'unauthorized' }
          : { kind: 'refused', reason: 'unavailable' }
      }
      throw error
    }
  }

}

export default TeamService
