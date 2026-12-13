/** Serialized Team transactions over the exact live Lead Session log. */

import type { Agent } from '@ocean/ocean-agent'
import type { ProjectionHandle } from '@ocean/ocean-session-projection'
import type { Context } from '@deepseek-ai/cordis'
import type { SessionEventMap, SessionId } from '@ocean/ocean-session'
import type { TeamProjectionState, TeamState } from './projection.ts'

import { TeamId } from './types.ts'
import { TeamError } from './error.ts'
import type { TeamHandoff, TeamPullRecord, TeamReviewCheckout, TeamWorktree, TeamCheckout, TeamDraftFact, TeamTaskSnapshot, TeamUserIntentSnapshot, TeamPlanRecord } from './types.ts'

/** Invocation-owned receipt for a tool mutation. */
export interface TeamEffectReceipt {
  /** Mark the operation immediately before the append. */
  begin(): void
  /** Record the exact error returned by a failed flush. */
  recordUnconfirmed(error: Error): boolean
}

// A restored Session already read its intents from storage. Only live appends
// can still lack a checkpoint, including across Team service recomposition.
const pendingEnqueues = new WeakMap<Agent['session'], Set<number>>()
const pendingIntents = new WeakMap<Agent['session'], Map<TeamUserIntentSnapshot['operationId'], number>>()

/** Owns per-Lead transaction order and committed Team event publication. */
export class TeamJournal {
  private readonly tails = new Map<SessionId, Promise<void>>()

  /**
   * @param ctx - Team service context with the injected Session service.
   * @param teamProjectionHandle - Team state registration owned by the Team service.
   */
  constructor(
    private readonly ctx: Context,
    private readonly teamProjectionHandle: ProjectionHandle<TeamProjectionState>,
  ) {}

  /**
   * Read authoritative Team state for one exact live Lead.
   * @param root - exact live Team Lead.
   * @returns current projected state selected by the Lead Team id.
   * @throws when the durable Team projection has failed.
   */
  state(root: Agent): TeamState {
    const projection = this.teamProjectionHandle.stateOf(root.session)
    if (projection.failure !== undefined) throw new Error(projection.failure)
    return projection
  }

  /**
   * Serialize one Lead's asynchronous mutation operation.
   * @param rootId - Lead Session identity selecting the transaction queue.
   * @param operation - complete read-check-append operation.
   * @returns the operation result.
   */
  async transact<T>(rootId: SessionId, operation: () => Promise<T>): Promise<T> {
    const prior = this.tails.get(rootId) ?? Promise.resolve()
    const run = prior.then(operation, operation)
    const tail = run.then(() => undefined, () => undefined)
    this.tails.set(rootId, tail)
    try {
      return await run
    } finally {
      if (this.tails.get(rootId) === tail) this.tails.delete(rootId)
    }
  }

  /**
   * Append and flush one task revision.
   * @param root - live tree root whose Session stores the task.
   * @param task - complete committed task revision.
   * @param receipt - invocation receipt for tool calls; omitted for direct service calls.
   * @param durability - assignment before initial delivery requires a strict writer checkpoint.
   * @param checkout - Git checkout verified on the execution Host for the assigned writer.
   * @throws TEAM_TASK_PERSISTENCE_UNCONFIRMED after append when flush fails or has no listener; read the task before retrying.
   */
  async appendAndFlush(
    root: Agent, task: TeamTaskSnapshot, receipt?: TeamEffectReceipt, durability: 'flush' | 'checkpoint' = 'flush',
    checkout?: TeamCheckout & { ownerId: SessionId },
  ): Promise<void> {
    receipt?.begin()
    const assigned = root.session.append('team/task', { version: 2, teamId: TeamId(root.id), task })
    if (task.intakeId && task.revision === 1) {
      const pending = pendingEnqueues.get(root.session) ?? new Set<number>()
      pendingEnqueues.set(root.session, pending)
      pending.add(assigned.seq)
      return this.confirmEnqueue(root, assigned.seq)
    }
    try {
      const event = checkout === undefined ? assigned : root.session.append('team/worktree', {
        version: 1, teamId: TeamId(root.id),
        worktree: { ...checkout, taskId: task.id, taskRevision: task.revision },
      })
      if (durability === 'checkpoint') {
        await this.confirmAppended(root, event, 'task assignment')
        return
      }
      const participated = await this.ctx.sessions.flush(root.session)
      if (!participated) throw new Error('No session durability listener participated')
    } catch (error: unknown) {
      const failure = new TeamError(
        `task "${task.id}" revision ${task.revision} is visible, but persistence was not confirmed; read the task before retrying`,
        'TEAM_TASK_PERSISTENCE_UNCONFIRMED',
        { cause: error },
      )
      receipt?.recordUnconfirmed(failure)
      throw failure
    }
  }

  /**
   * Append and flush one published plan with every task it creates.
   * @param root - live tree root whose Session stores the plan.
   * @param plan - plan identity, source request, goal, and criteria.
   * @param tasks - complete first revisions of every plan task.
   * @param receipt - invocation receipt for tool calls; omitted for direct service calls.
   * @throws TEAM_PLAN_PERSISTENCE_UNCONFIRMED after append when flush fails or has no listener; publish again to read the plan.
   */
  async appendPlanAndFlush(
    root: Agent, plan: Omit<TeamPlanRecord, 'taskIds'>, tasks: readonly TeamTaskSnapshot[], receipt?: TeamEffectReceipt,
  ): Promise<void> {
    receipt?.begin()
    root.session.append('team/plan', { version: 1, teamId: TeamId(root.id), plan, tasks })
    try {
      const participated = await this.ctx.sessions.flush(root.session)
      if (!participated) throw new Error('No session durability listener participated')
    } catch (error: unknown) {
      const failure = new TeamError(
        `plan "${plan.id}" is visible, but persistence was not confirmed; publish again to read the plan`,
        'TEAM_PLAN_PERSISTENCE_UNCONFIRMED',
        { cause: error },
      )
      receipt?.recordUnconfirmed(failure)
      throw failure
    }
  }

  /**
   * Re-confirm the durability of a plan that stayed visible after an unconfirmed append.
   * @param root - live tree root whose Session stores the plan.
   * @param receipt - invocation receipt for the repeat; omitted for direct service calls.
   * @throws TEAM_PLAN_PERSISTENCE_UNCONFIRMED when the flush fails again or has no listener.
   */
  async confirmPlan(root: Agent, receipt?: TeamEffectReceipt): Promise<void> {
    receipt?.begin()
    try {
      const participated = await this.ctx.sessions.flush(root.session)
      if (!participated) throw new Error('No session durability listener participated')
    } catch (error: unknown) {
      const failure = new TeamError('plan durability is not confirmed; publish again to retry', 'TEAM_PLAN_PERSISTENCE_UNCONFIRMED', { cause: error })
      receipt?.recordUnconfirmed(failure)
      throw failure
    }
  }

  /**
   * Confirm revocation before shutdown and shutdown before checkout reuse.
   * @param root - exact live Lead.
   * @param handoff - observed assignment and stop phase.
   */
  async recordHandoff(root: Agent, handoff: TeamHandoff): Promise<void> {
    const event = root.session.append('team/handoff', { version: 1, teamId: TeamId(root.id), handoff })
    try {
      await this.confirmAppended(root, event, 'writer stop')
    } catch (cause) {
      throw new TeamError('writer stop checkpoint failed. Retry replacement at the same revision', 'TEAM_HANDOFF_CHECKPOINT', { cause })
    }
  }

  /**
   * Checkpoint an owner action before transmission or its observed result after a read.
   * @param root - Lead storing the publication.
   * @param pull - task, destination and exact commit.
   */
  async recordPull(root: Agent, pull: TeamPullRecord): Promise<void> {
    const event = root.session.append('team/pull', { version: 1, teamId: TeamId(root.id), pull })
    try {
      await this.confirmAppended(root, event, 'pull request')
    } catch (cause) {
      throw new TeamError('publication record not confirmed. Check GitHub and the task history', 'TEAM_PULL_CHECKPOINT', { cause })
    }
  }

  /**
   * Confirm a reader's detached checkout before delivering its initial prompt.
   * @param root - live Lead.
   * @param checkout - verified reader and commit.
   */
  async recordReview(root: Agent, checkout: TeamReviewCheckout): Promise<void> {
    const event = root.session.append('team/review-checkout', { version: 1, teamId: TeamId(root.id), checkout })
    try {
      await this.confirmAppended(root, event, 'review checkout')
    } catch (cause) {
      throw new TeamError('review checkout persistence was not confirmed', 'TEAM_REVIEW_UNCONFIRMED', { cause })
    }
  }

  /**
   * Record a verified ref update after its intent reached the writer checkpoint.
   * @param root - live Lead.
   * @param worktree - confirmed writer checkout at the new commit.
   */
  async confirmCommit(root: Agent, worktree: TeamWorktree): Promise<void> {
    const event = root.session.append('team/worktree', { version: 1, teamId: TeamId(root.id), worktree })
    await this.confirmAppended(root, event, 'writer commit')
  }

  /**
   * Confirm a previous enqueue without appending another task.
   * @param root - Exact coordinator owning the task.
   * @param seq - Original creation event sequence.
   */
  async confirmEnqueue(root: Agent, seq: number): Promise<void> {
    const pending = pendingEnqueues.get(root.session)
    if (!pending?.has(seq)) return
    try {
      await this.confirmAppended(root, { seq }, 'task intake')
      pending.delete(seq)
    } catch (cause) {
      throw new TeamError('task intake is still unconfirmed', 'TEAM_TASK_PERSISTENCE_UNCONFIRMED', { cause })
    }
  }

  /**
   * Record a user shutdown before cancellation and its outcome after cleanup.
   * @param root - exact live Lead.
   * @param phase - shutdown requested or all managed releases confirmed.
   */
  async recordStop(root: Agent, phase: 'stopping' | 'stopped'): Promise<void> {
    const event = root.session.append('team/stop', { version: 1, phase })
    await this.confirmAppended(root, event, 'team shutdown')
  }

  /**
   * Append and flush one Team pause change.
   * @param root - live tree root whose Session stores the pause fact.
   * @param pause - complete committed pause fact.
   * @param receipt - invocation receipt for tool calls; omitted for direct service calls.
   * @throws TEAM_PAUSE_PERSISTENCE_UNCONFIRMED after append when flush fails or has no listener; read the pause state before retrying.
   */
  async appendPauseAndFlush(
    root: Agent,
    pause: SessionEventMap['team/pause'],
    receipt?: TeamEffectReceipt,
  ): Promise<void> {
    receipt?.begin()
    root.session.append('team/pause', pause)
    try {
      const participated = await this.ctx.sessions.flush(root.session)
      if (!participated) throw new Error('No session durability listener participated')
    } catch (error: unknown) {
      const failure = new TeamError(
        'the Team pause is visible, but persistence was not confirmed; read it before retrying',
        'TEAM_PAUSE_PERSISTENCE_UNCONFIRMED',
        { cause: error },
      )
      receipt?.recordUnconfirmed(failure)
      throw failure
    }
  }

  /**
   * Append one draft fact and confirm exactly that event through the strict
   * writer checkpoint of the exact live root Session. A confirmed checkpoint
   * covers only this fact's event, never the whole draft chain.
   * @param root - live tree root whose Session stores the fact.
   * @param fact - complete committed draft fact.
   * @param receipt - invocation receipt for the draft tool call.
   * @throws TEAM_DRAFT_PERSISTENCE_UNCONFIRMED after append when the flush or the
   * strict checkpoint does not confirm this event; the fact is already visible, so
   * read the draft before retrying.
   */
  async appendDraftAndConfirm(root: Agent, fact: TeamDraftFact, receipt?: TeamEffectReceipt): Promise<void> {
    receipt?.begin()
    const event = root.session.append('team/draft', { version: 1, teamId: TeamId(root.id), fact })
    const taskLabel = fact.kind === 'submit' ? fact.draft.taskId : fact.kind === 'assign' ? fact.assignment.taskId : fact.kind === 'review' ? fact.review.taskId : fact.acceptance.taskId
    try {
      await this.confirmAppended(root, event, 'draft event')
    } catch (error: unknown) {
      const failure = new TeamError(
        `draft fact for task "${taskLabel}" is visible, but persistence was not confirmed; read the draft before retrying`,
        'TEAM_DRAFT_PERSISTENCE_UNCONFIRMED',
        { cause: error },
      )
      receipt?.recordUnconfirmed(failure)
      throw failure
    }
  }

  /**
   * Append one user relay intent and confirm exactly that event through the
   * strict writer checkpoint of the exact live root Session. Delivery to the
   * member starts only after this confirmation, so the relay's durable origin
   * is never younger than the delivered message.
   * @param root - live tree root whose Session stores the intent.
   * @param intent - complete committed intent fact.
   * @throws TEAM_USER_INTENT_PERSISTENCE_UNCONFIRMED after append when the flush
   * or the strict checkpoint does not confirm this event; the intent is already
   * visible, so the repeat reuses its operation id before re-driving delivery.
   */
  async appendIntentAndConfirm(root: Agent, intent: TeamUserIntentSnapshot): Promise<void> {
    const event = root.session.append('team/user-intent', { version: 1, teamId: TeamId(root.id), intent })
    const pending = pendingIntents.get(root.session) ?? new Map<TeamUserIntentSnapshot['operationId'], number>()
    pendingIntents.set(root.session, pending)
    pending.set(intent.operationId, event.seq)
    await this.confirmIntent(root, intent)
  }

  /**
   * Retry a live intent's missing checkpoint before delivery.
   * @param root - exact Lead whose journal contains the intent.
   * @param intent - recorded operation with matching recipient and text.
   */
  async confirmIntent(root: Agent, intent: TeamUserIntentSnapshot): Promise<void> {
    const pending = pendingIntents.get(root.session)
    if (!pending) return
    const seq = pending.get(intent.operationId)
    if (seq === undefined) return
    try {
      await this.confirmAppended(root, { seq }, 'relay event')
      pending.delete(intent.operationId)
    } catch (error: unknown) {
      throw new TeamError(
        `relay intent "${intent.operationId}" is visible, but persistence was not confirmed; repeat the operation before re-driving delivery`,
        'TEAM_USER_INTENT_PERSISTENCE_UNCONFIRMED',
        { cause: error },
      )
    }
  }

  /**
   * Confirm one appended assignment, draft fact or relay intent through the strict writer
   * checkpoint of the exact live root Session.
   * @param root - live tree root whose Session holds the appended event.
   * @param event - the appended event that must reach the strict checkpoint.
   * @param label - event kind named in the confirmation-failure message.
   * @throws the raw confirmation failure when the flush or the strict checkpoint
   * does not confirm this event; each caller wraps it in its own visible-fact error.
   */
  private async confirmAppended(root: Agent, event: { readonly seq: number }, label: string): Promise<void> {
    const participated = await this.ctx.sessions.flush(root.session)
    if (!participated) throw new Error('No session durability listener participated')
    const persistence = this.ctx.get('sessionPersistence')
    if (persistence === undefined) throw new Error('no session persistence service participated')
    const checkpoint = await persistence.checkpointWriter(root.session)
    if (checkpoint.kind !== 'confirmed' || checkpoint.throughExclusive <= event.seq) {
      throw new Error(`strict writer checkpoint did not confirm ${label} ${event.seq} (${checkpoint.kind})`)
    }
  }
}
