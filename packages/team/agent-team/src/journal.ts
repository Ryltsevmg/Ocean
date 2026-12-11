/** Serialized Team transactions over the exact live Lead Session log. */

import type { Agent } from '@ocean/ocean-agent'
import type { ProjectionHandle } from '@ocean/ocean-session-projection'
import type { Context } from '@deepseek-ai/cordis'
import type { SessionEventMap, SessionId } from '@ocean/ocean-session'
import type { TeamProjectionState, TeamState } from './projection.ts'

import { TeamId } from './types.ts'
import { TeamError } from './error.ts'
import type { TeamDraftFact, TeamTaskSnapshot, TeamUserIntentSnapshot } from './types.ts'

/** Invocation-owned receipt for a tool mutation. */
export interface TeamEffectReceipt {
  /** Mark the operation immediately before the append. */
  begin(): void
  /** Record the exact error returned by a failed flush. */
  recordUnconfirmed(error: Error): boolean
}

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
   * @throws TEAM_TASK_PERSISTENCE_UNCONFIRMED after append when flush fails or has no listener; read the task before retrying.
   */
  async appendAndFlush(root: Agent, task: TeamTaskSnapshot, receipt?: TeamEffectReceipt): Promise<void> {
    receipt?.begin()
    root.session.append('team/task', { version: 2, teamId: TeamId(root.id), task })
    try {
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
  async appendDraftAndConfirm(root: Agent, fact: TeamDraftFact, receipt: TeamEffectReceipt): Promise<void> {
    receipt.begin()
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
      receipt.recordUnconfirmed(failure)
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
    try {
      await this.confirmAppended(root, event, 'relay event')
    } catch (error: unknown) {
      throw new TeamError(
        `relay intent "${intent.operationId}" is visible, but persistence was not confirmed; repeat the operation before re-driving delivery`,
        'TEAM_USER_INTENT_PERSISTENCE_UNCONFIRMED',
        { cause: error },
      )
    }
  }

  /**
   * Confirm one appended draft fact or relay intent through the strict writer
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
