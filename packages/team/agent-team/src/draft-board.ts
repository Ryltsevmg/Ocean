/** Team result draft commands: owner submissions, Lead assignments, preliminary reviews, and Lead version decisions. */

import type { Agent } from '@ocean/ocean-agent'
import type { Context } from '@deepseek-ai/cordis'
import type { SessionId } from '@ocean/ocean-session'
import type {} from '@ocean/ocean-subagent'
import { TeamError } from './error.ts'
import type { TeamEffectReceipt, TeamJournal } from './journal.ts'
import type { TeamState } from './projection.ts'
import { TeamTaskId } from './types.ts'
import type {
  AcceptTeamDraftRequest,
  AssignTeamDraftReviewerRequest,
  ReviewTeamDraftRequest,
  SubmitTeamDraftRequest,
  TeamDraftAcceptResult,
  TeamDraftAcceptance,
  TeamDraftAssignResult,
  TeamDraftAssignment,
  TeamDraftFact,
  TeamDraftFacts,
  TeamDraftReview,
  TeamDraftReviewResult,
  TeamDraftSnapshot,
  TeamDraftSubmitResult,
  TeamDraftView,
  TeamTaskSnapshot,
} from './types.ts'
import { requiredText } from './validation.ts'

/**
 * Require the assigned reviewer to have started on this exact writer commit.
 * @param state - current Lead projection within the task transaction.
 * @param taskId - task whose submission is under review.
 * @param reviewerId - assigned reviewer Session.
 * @throws TeamError if a checkout lacks a confirmed commit, current draft or matching review launch.
 */
export function assertReviewCheckout(state: TeamState, taskId: TeamTaskId, reviewerId: SessionId): void {
  const failure = checkoutFailure(state, taskId, reviewerId)
  if (failure) throw failure
}

function checkoutFailure(state: TeamState, taskId: TeamTaskId, reviewerId: SessionId): TeamError | undefined {
  const checkout = state.worktrees?.find(record => record.taskId === taskId)
  if (!checkout) return
  if (checkout.commitPendingSha !== undefined || checkout.headSha === checkout.baseSha) {
    return new TeamError('confirm the writer commit before assigning a review', 'TEAM_REVIEW_COMMIT_REQUIRED')
  }
  const draft = state.drafts.find(entry => entry.taskId === taskId)?.draft
  if (!draft || draft.authorId !== checkout.ownerId || draft.taskRevision < checkout.taskRevision) {
    return new TeamError('have the writer submit a new draft for the current commit', 'TEAM_DRAFT_STALE_REVISION')
  }
  if (reviewerId === checkout.ownerId) return new TeamError('the writer cannot review their own commit', 'TEAM_DRAFT_SELF_REVIEW')
  if (!state.reviewCheckouts?.some(item => item.reviewerId === reviewerId && item.taskId === taskId && item.headSha === checkout.headSha)) {
    return new TeamError('start a reviewer on this task and commit, then assign that reviewer', 'TEAM_REVIEW_STALE')
  }
  return undefined
}

/** Owns draft chain authorization, CAS revisions, and committed draft facts. */
export class TeamDraftBoard {
  /**
   * @param ctx - subagent discovery for draft reviewers.
   * @param journal - authoritative Lead-log transaction owner.
   */
  constructor(
    private readonly ctx: Context,
    private readonly journal: TeamJournal,
  ) {}

  private state(root: Agent) {
    const state = this.journal.state(root)
    if (state.enabled !== true) throw new TeamError('enable Agent Teams for this Session before using the task board', 'TEAM_DISABLED')
    return state
  }

  /** Submit one new draft version as the current task owner.
   * @param caller - exact live Agent submitting the draft.
   * @param root - live subagent tree root owning the board.
   * @param request - task identity, expected revisions, and the bounded snapshot text.
   * @param signal - cancellation before append; omitted means no cancellation.
   * @param receipt - tool invocation receipt.
   * @returns the committed snapshot with its own strict receipt.
   */
  async submit(
    caller: Agent,
    root: Agent,
    request: SubmitTeamDraftRequest,
    signal: AbortSignal | undefined,
    receipt: TeamEffectReceipt,
  ): Promise<TeamDraftSubmitResult> {
    return this.journal.transact(root.id, async () => {
      signal?.throwIfAborted()
      const state = this.state(root)
      const task = this.taskAtRevision(state, request.taskId, request.expectedTaskRevision)
      if (task.ownerId !== caller.id) {
        throw new TeamError('only the current task owner can submit a draft', 'TEAM_TASK_UNAUTHORIZED')
      }
      const facts = this.facts(state, request.taskId)
      if (request.expectedDraftRevision !== (facts?.draft?.revision ?? 0)) {
        throw new TeamError(
          `stale team draft "${task.id}" revision ${request.expectedDraftRevision}; current revision is ${facts?.draft?.revision ?? 0}`,
          'TEAM_DRAFT_STALE_REVISION',
        )
      }
      const authorName = this.ctx.subagents.namesOf(caller).self
      const draft = {
        revision: request.expectedDraftRevision + 1,
        taskId: task.id,
        taskRevision: task.revision,
        authorId: caller.id,
        ...authorName === caller.id ? {} : { authorName },
        snapshot: requiredText(request.snapshot, 'snapshot', 16_384),
      }
      if (facts?.draft?.snapshot === draft.snapshot && facts.draft.taskRevision === task.revision) {
        const { acceptance, review } = draftView(state, task)
        if (acceptance?.decision === 'rework' && !acceptance.stale) {
          const finding = review?.blocking?.[0] ?? acceptance.summary
          throw new TeamError(
            `Unchanged evidence for "${task.subject}". Try another allowed approach or ask the owner: `
            + `What evidence can resolve ${JSON.stringify(finding)}?`,
            'TEAM_DRAFT_NO_PROGRESS',
          )
        }
      }
      await this.appendFact(root, { kind: 'submit', draft }, receipt)
      return { confirmed: true, draft }
    })
  }

  /** Assign or replace the reviewer of one exact draft version.
   * @param caller - exact live Team Lead.
   * @param root - live subagent tree root owning the board.
   * @param request - task identity, expected revisions, and the reviewer identity.
   * @param signal - cancellation before append; omitted means no cancellation.
   * @param receipt - tool invocation receipt.
   * @param prepared - New reviewer before first delivery and catalog publication.
   * @returns the committed assignment with its own strict receipt.
   */
  async assign(
    caller: Agent,
    root: Agent,
    request: AssignTeamDraftReviewerRequest,
    signal: AbortSignal | undefined,
    receipt: TeamEffectReceipt | undefined,
    prepared?: Agent,
  ): Promise<TeamDraftAssignResult> {
    return this.journal.transact(root.id, async () => {
      signal?.throwIfAborted()
      const state = this.state(root)
      if (caller !== root) throw new TeamError('only the Team Lead can assign draft reviewers', 'TEAM_LEAD_REQUIRED')
      const task = this.taskAtRevision(state, request.taskId, request.expectedTaskRevision)
      const facts = this.facts(state, request.taskId)
      const draft = this.draftAtRevision(task, facts, request.expectedDraftRevision, 'assign')
      if (request.expectedAssignmentRevision !== (facts?.assignment?.revision ?? 0)) {
        throw new TeamError(
          `stale team draft assignment "${task.id}" revision ${request.expectedAssignmentRevision}; current revision is ${facts?.assignment?.revision ?? 0}`,
          'TEAM_DRAFT_STALE_REVISION',
        )
      }
      if (draft.authorId === root.id) {
        throw new TeamError('assign the task to another author and request a new draft before independent review', 'TEAM_DRAFT_SELF_ACCEPT')
      }
      const reviewer = prepared
        ? { id: prepared.id, name: this.ctx.subagents.namesOf(prepared).self }
        : await this.resolveReviewer(root, request.reviewer, signal)
      if (reviewer.id === draft.authorId) {
        throw new TeamError('the draft author cannot be assigned to review their own result', 'TEAM_DRAFT_SELF_REVIEW')
      }
      assertReviewCheckout(state, task.id, reviewer.id)
      const assignment: TeamDraftAssignment = {
        revision: request.expectedAssignmentRevision + 1,
        taskId: task.id,
        taskRevision: task.revision,
        draftRevision: draft.revision,
        reviewerId: reviewer.id,
        ...reviewer.name === undefined ? {} : { reviewerName: reviewer.name },
      }
      signal?.throwIfAborted()
      // Assignee discovery may outlive the caller.
      this.ctx.subagents.rootOf(caller)
      await this.appendFact(root, { kind: 'assign', assignment }, receipt)
      return { confirmed: true, assignment }
    })
  }

  /** Record one preliminary review as the assigned reviewer of one exact draft version.
   * @param caller - exact live assigned reviewer.
   * @param root - live subagent tree root owning the board.
   * @param request - task identity, expected revisions, and the bounded verdict text.
   * @param signal - cancellation before append; omitted means no cancellation.
   * @param receipt - tool invocation receipt.
   * @returns the committed review with its own strict receipt.
   */
  async review(
    caller: Agent,
    root: Agent,
    request: ReviewTeamDraftRequest,
    signal: AbortSignal | undefined,
    receipt: TeamEffectReceipt,
  ): Promise<TeamDraftReviewResult> {
    return this.journal.transact(root.id, async () => {
      signal?.throwIfAborted()
      const state = this.state(root)
      const task = this.taskAtRevision(state, request.taskId, request.expectedTaskRevision)
      const facts = this.facts(state, request.taskId)
      const assignment = facts?.assignment
      if (assignment === undefined || assignment.reviewerId !== caller.id) {
        throw new TeamError('only the assigned reviewer can review this draft', 'TEAM_DRAFT_UNAUTHORIZED')
      }
      const draft = facts?.draft
      /* v8 ignore next -- the projection stores an assignment only under an existing draft, and assignment refuses the author. */
      if (draft === undefined || draft.authorId === caller.id) {
        throw new TeamError('the draft author cannot review their own result', 'TEAM_DRAFT_SELF_REVIEW')
      }
      // The assignment authorizes only the exact combination the Lead bound it to; a newer
      // draft or task revision needs a fresh assignment even when both CAS values still match.
      if (assignment.taskRevision !== task.revision || assignment.draftRevision !== draft.revision) {
        throw new TeamError(
          `stale team draft assignment "${task.id}": it binds task revision ${assignment.taskRevision} and draft revision ${assignment.draftRevision}; the Lead must assign again for the current combination`,
          'TEAM_DRAFT_STALE_REVISION',
        )
      }
      if (request.expectedDraftRevision !== draft.revision) {
        throw new TeamError(
          `stale team draft "${task.id}" revision ${request.expectedDraftRevision}; current revision is ${draft.revision}`,
          'TEAM_DRAFT_STALE_REVISION',
        )
      }
      if (request.expectedAssignmentRevision !== assignment.revision) {
        throw new TeamError(
          `stale team draft assignment "${task.id}" revision ${request.expectedAssignmentRevision}; current revision is ${assignment.revision}`,
          'TEAM_DRAFT_STALE_REVISION',
        )
      }
      assertReviewCheckout(state, task.id, caller.id)
      const reviewerName = this.ctx.subagents.namesOf(caller).self
      const review: TeamDraftReview = {
        taskId: task.id,
        taskRevision: task.revision,
        draftRevision: draft.revision,
        assignmentRevision: assignment.revision,
        reviewerId: caller.id,
        ...reviewerName === caller.id ? {} : { reviewerName },
        verdict: requiredText(request.verdict, 'verdict', 16_384),
        ...request.blocking === undefined ? {} : { blocking: request.blocking.map(finding => requiredText(finding, 'blocking', 16_384)) },
      }
      await this.appendFact(root, { kind: 'review', review }, receipt)
      return { confirmed: true, review }
    })
  }

  /** Record the Lead's version decision over one exact draft combination.
   * @param caller - exact live Team Lead; the draft author never decides.
   * @param root - live subagent tree root owning the board.
   * @param request - task identity, expected revisions, disposition, and the bounded summary text.
   * @param signal - cancellation before append; omitted means no cancellation.
   * @param receipt - tool invocation receipt.
   * @returns the committed decision with its own strict receipt.
   */
  async accept(
    caller: Agent,
    root: Agent,
    request: AcceptTeamDraftRequest,
    signal: AbortSignal | undefined,
    receipt: TeamEffectReceipt,
  ): Promise<TeamDraftAcceptResult> {
    return this.journal.transact(root.id, async () => {
      signal?.throwIfAborted()
      const state = this.state(root)
      if (caller !== root) throw new TeamError('only the Team Lead can record a draft decision', 'TEAM_LEAD_REQUIRED')
      const task = this.taskAtRevision(state, request.taskId, request.expectedTaskRevision)
      const facts = this.facts(state, request.taskId)
      const draft = this.draftAtRevision(task, facts, request.expectedDraftRevision, 'decide')
      // The decision answers only the exact combination the Lead bound its
      // assignment to; a newer draft or task revision needs a fresh assignment
      // and a fresh review even when both CAS values still match.
      const assignment = facts?.assignment
      if (assignment === undefined || assignment.taskRevision !== task.revision || assignment.draftRevision !== draft.revision) {
        throw new TeamError(
          `stale team draft assignment "${task.id}": it binds task revision ${assignment?.taskRevision ?? 'none'} and draft revision ${assignment?.draftRevision ?? 'none'}; the Lead must assign again for the current combination`,
          'TEAM_DRAFT_STALE_REVISION',
        )
      }
      if (request.expectedAssignmentRevision !== assignment.revision) {
        throw new TeamError(
          `stale team draft assignment "${task.id}" revision ${request.expectedAssignmentRevision}; current revision is ${assignment.revision}`,
          'TEAM_DRAFT_STALE_REVISION',
        )
      }
      const review = facts?.review
      if (review === undefined || review.taskRevision !== task.revision || review.draftRevision !== draft.revision
        || review.assignmentRevision !== assignment.revision || review.reviewerId !== assignment.reviewerId) {
        throw new TeamError(
          `stale team draft review "${task.id}": ${review === undefined ? 'no review' : 'the latest review'} does not bind task revision ${task.revision}, draft revision ${draft.revision}, and assignment revision ${assignment.revision}; the Lead must assign again for the current combination`,
          'TEAM_DRAFT_STALE_REVISION',
        )
      }
      assertReviewCheckout(state, task.id, review.reviewerId)
      if (request.decision === 'accept' && (review.blocking ?? []).length > 0) {
        throw new TeamError(
          `team draft "${task.id}" carries unresolved blocking findings; record "rework" or resolve them first`,
          'TEAM_DRAFT_BLOCKING_FINDINGS',
        )
      }
      // The draft author never records any decision over their own snapshot,
      // including "rework"; another Lead owns the version decision.
      if (draft.authorId === caller.id) {
        throw new TeamError('the draft author cannot accept their own draft; another author must submit a new draft', 'TEAM_DRAFT_SELF_ACCEPT')
      }
      const acceptedByName = this.ctx.subagents.namesOf(caller).self
      const acceptance: TeamDraftAcceptance = {
        taskId: task.id,
        taskRevision: task.revision,
        draftRevision: draft.revision,
        assignmentRevision: assignment.revision,
        decision: request.decision,
        acceptedBy: root.id,
        ...acceptedByName === root.id ? {} : { acceptedByName },
        summary: requiredText(request.summary, 'summary', 16_384),
        ...request.limitations !== undefined && { limitations: requiredText(request.limitations, 'limitations', 16_384) },
        ...request.userDecisions !== undefined && { userDecisions: requiredText(request.userDecisions, 'userDecisions', 16_384) },
      }
      await this.appendFact(root, { kind: 'accept', acceptance }, receipt)
      return { confirmed: true, acceptance }
    })
  }

  /** Read the authoritative draft facts of one task without appending.
   * @param root - live subagent tree root owning the board.
   * @param taskId - Team-local task identity.
   * @returns the current facts with staleness marks; chain confirmation stays false.
   */
  get(root: Agent, taskId: TeamTaskId): TeamDraftView {
    const state = this.state(root)
    const task = this.task(state, taskId)
    return draftView(state, task)
  }

  /** Append one committed draft fact and confirm exactly its event. */
  private async appendFact(root: Agent, fact: TeamDraftFact, receipt?: TeamEffectReceipt): Promise<void> {
    await this.journal.appendDraftAndConfirm(root, fact, receipt)
  }

  /** Read one non-deleted task or report the shared not-found and deleted errors. */
  private task(state: TeamState, taskId: TeamTaskId): TeamTaskSnapshot {
    const task = state.tasks.find(candidate => candidate.id === taskId)
    if (task === undefined) throw new TeamError(`team task "${taskId}" not found`, 'TEAM_TASK_NOT_FOUND')
    if (task.status === 'deleted') throw new TeamError(`team task "${taskId}" is deleted`, 'TEAM_TASK_DELETED')
    return task
  }

  /** Build the shared stale-task-revision error. */
  private staleTask(task: TeamTaskSnapshot, expectedRevision: number): TeamError {
    return new TeamError(
      `stale team task "${task.id}" revision ${expectedRevision}; current revision is ${task.revision}`,
      'TEAM_TASK_STALE_REVISION',
    )
  }

  /** Resolve one task on the board and reject a stale expected task revision. */
  private taskAtRevision(state: TeamState, taskId: TeamTaskId, expectedTaskRevision: number): TeamTaskSnapshot {
    const task = this.task(state, taskId)
    if (state.handoffs?.some(entry => entry.taskId === taskId && entry.ownerId === task.ownerId)) {
      throw new TeamError('finish the writer replacement before reviewing', 'TEAM_HANDOFF_PENDING')
    }
    if (task.revision !== expectedTaskRevision) {
      throw this.staleTask(task, expectedTaskRevision)
    }
    if (task.status === 'completed') {
      throw new TeamError('reopen the completed task before changing its result', 'TEAM_TASK_INVALID_TRANSITION')
    }
    return task
  }

  /**
   * Resolve one task's current draft and reject a stale expected draft revision.
   * @param action - the operation named in the missing-draft error, identical in
   * every message the original call sites produced.
   */
  private draftAtRevision(
    task: TeamTaskSnapshot, facts: TeamDraftFacts | undefined, expectedDraftRevision: number, action: string,
  ): TeamDraftSnapshot {
    const draft = facts?.draft
    if (draft === undefined) {
      throw new TeamError(`team task "${task.id}" has no draft revision to ${action}`, 'TEAM_DRAFT_NOT_FOUND')
    }
    if (expectedDraftRevision !== draft.revision) {
      throw new TeamError(
        `stale team draft "${task.id}" revision ${expectedDraftRevision}; current revision is ${draft.revision}`,
        'TEAM_DRAFT_STALE_REVISION',
      )
    }
    return draft
  }

  /** Read the current draft facts of one task. */
  private facts(state: TeamState, taskId: TeamTaskId): TeamState['drafts'][number] | undefined {
    return state.drafts.find(entry => entry.taskId === taskId)
  }

  /** Resolve one reviewer through the same durable tree used by task assignment. */
  private async resolveReviewer(root: Agent, target: SessionId, signal?: AbortSignal): Promise<{ id: SessionId; name?: string }> {
    if (target === root.id) return { id: target, name: this.ctx.subagents.namesOf(root).self }
    const descendants = await this.ctx.subagents.listDescendants(root.id, signal)
    const member = descendants.find(entry => entry.kind !== 'diagnostic' && entry.mode === 'continuable' && entry.id === target)
    if (member !== undefined) return { id: target, ...member.path === undefined ? {} : { name: member.path } }
    throw new TeamError(`agent "${target}" is not a continuable descendant of this task board's root`, 'TEAM_MEMBER_NOT_FOUND')
  }
}

/**
 * Evaluate the decision against the task and checkout at one journal position.
 * @param state - Team state at the selected event.
 * @param task - non-deleted task in that state.
 * @returns review and acceptance with version checks.
 */
export function draftView(state: TeamState, task: TeamTaskSnapshot): TeamDraftView {
  const taskId = task.id
  const facts = state.drafts.find(entry => entry.taskId === taskId)
  const draft = facts?.draft
  const assignment = facts?.assignment
  const review = facts?.review
  const acceptance = facts?.acceptance
  // Completion advances the task once without changing the reviewed result.
  const reviewedRevision = task.status === 'completed' ? task.revision - 1 : task.revision
  const assignmentStale = assignment !== undefined
    && (draft === undefined || assignment.draftRevision !== draft.revision || assignment.taskRevision !== reviewedRevision
      || checkoutFailure(state, taskId, assignment.reviewerId) !== undefined)
  const reviewStale = review !== undefined
    && (assignmentStale || review.taskRevision !== reviewedRevision || draft === undefined || review.draftRevision !== draft.revision
      || assignment === undefined || review.assignmentRevision !== assignment.revision || review.reviewerId !== assignment.reviewerId)
  const acceptanceStale = acceptance !== undefined
    && (assignmentStale || reviewStale || facts?.decisionSuperseded === true || acceptance.taskRevision !== reviewedRevision
      || draft === undefined || acceptance.draftRevision !== draft.revision
      || assignment === undefined || acceptance.assignmentRevision !== assignment.revision)
  return {
    taskId: task.id,
    taskRevision: task.revision,
    ...draft === undefined ? {} : { draft },
    ...assignment === undefined ? {} : { assignment: { ...assignment, stale: assignmentStale } },
    ...review === undefined ? {} : { review: { ...review, stale: reviewStale } },
    ...acceptance === undefined ? {} : { acceptance: { ...acceptance, stale: acceptanceStale } },
    confirmed: false,
  }
}
