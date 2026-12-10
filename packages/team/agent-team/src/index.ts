/** Shared task boards owned by subagent tree roots. */

import { randomUUID } from 'node:crypto'
import { Context, Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { Remote, TypertRemoteService } from '@ocean/ocean-typert-protocol'
import type { ProjectionHandle } from '@ocean/ocean-session-projection'
import type { Agent } from '@ocean/ocean-agent'
import type { SessionId } from '@ocean/ocean-session'
import type {} from '@ocean/ocean-session-persistence'
import type { SubagentDelivery } from '@ocean/ocean-subagent'
import { SubagentError } from '@ocean/ocean-subagent'
import { TeamError } from './error.ts'
import { TeamDraftBoard } from './draft-board.ts'
import { TeamJournal } from './journal.ts'
import type { TeamEffectReceipt } from './journal.ts'
import { teamProjectionDefinition, type TeamProjectionState } from './projection.ts'
import { installIntentReconstruction } from './relay.ts'
import { TeamTaskBoard } from './task-board.ts'
import { TeamOperationId, TeamTaskId } from './types.ts'
import { requiredText } from './validation.ts'
import type {
  AcceptTeamDraftRequest,
  AssignTeamDraftReviewerRequest,
  Config,
  CreateTeamTaskRequest,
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
  TeamTaskView,
  TeamUserMessageDelivery,
  TeamUserMessageResult,
  UpdateTeamTaskRequest,
} from './types.ts'

export type * from './types.ts'
export { TeamId, TeamMessageId, TeamOperationId, TeamTaskId } from './types.ts'
export { TeamError } from './error.ts'
declare module '@deepseek-ai/cordis' {
  interface Context {
    agentTeams: TeamService
  }
}

const DEFAULT_MAX_TASKS = 256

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
  })

  private projection!: ProjectionHandle<TeamProjectionState>
  private readonly maxTasks: number
  private readonly defaultEnabled: boolean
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
  }

  protected async [Service.init](): Promise<void> {
    const ctx = this.ctx
    this.projection = await ctx.sessionProjections.register(teamProjectionDefinition)
    this.journal = new TeamJournal(ctx, this.projection)
    this.tasks = new TeamTaskBoard(ctx, this.journal, this.maxTasks)
    this.drafts = new TeamDraftBoard(ctx, this.journal)
    ctx.effect(() => installIntentReconstruction(ctx, this.projection), 'agentTeams.intentReconstruction()')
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
   * Read the Team selection shared by the caller's subagent tree.
   * @param caller - exact live root or descendant.
   * @returns whether Team tools and guidance are enabled.
   */
  isEnabled(caller: Agent): boolean {
    const root = this.ctx.subagents.rootOf(caller)
    return this.projection.stateOf(root.session).enabled === true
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
   * Return one task, including a deleted tombstone.
   * @param caller - exact live Team member reading the task.
   * @param id - Team-local task identity.
   * @returns the latest task value and derived readiness diagnostics.
   */
  getTask(caller: Agent, id: TeamTaskId): TeamTaskView {
    return this.tasks.get(this.ctx.subagents.rootOf(caller), id)
  }

  /**
   * List current non-deleted tasks in numeric creation order.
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
        return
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
