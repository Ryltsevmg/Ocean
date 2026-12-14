/** Shared Team task DAG commands and runtime-enriched views. */

import type { Agent } from '@ocean/ocean-agent'
import type { MessageId } from '@ocean/ocean-llm/brand'
import type { Context } from '@deepseek-ai/cordis'
import type { SessionId } from '@ocean/ocean-session'
import type { SubagentActivation, SubagentActivationSpec } from '@ocean/ocean-subagent'
import { TeamError } from './error.ts'
import { assertReviewCheckout } from './draft-board.ts'
import { commitTeamWorktree, prepareTeamWorktree, verifyPendingCommit, verifyTeamHandoffWorktree } from './team-worktree.ts'
import type { TeamEffectReceipt, TeamJournal } from './journal.ts'
import type { TeamState } from './projection.ts'
import { assertTaskGraphCandidate, TeamTaskGraphError } from './task-graph.ts'
import type { TeamTaskGraphViolation } from './task-graph.ts'
import { TeamPlanId, TeamTaskId } from './types.ts'
import type {
  CommitTeamTaskRequest,
  CreateTeamTaskRequest,
  EnqueueTeamTaskRequest,
  PublishTeamPlanRequest,
  TeamPlanRecord,
  TeamPlanView,
  TeamTaskSnapshot,
  TeamTaskView,
  UpdateTeamTaskRequest,
} from './types.ts'
import { projectPlanView, projectTaskList, projectTaskView, taskReady, writeScopesOverlap } from './task-view.ts'
import { planRequestText, requiredText, writeScope } from './validation.ts'

const TASK_GRAPH_ERROR_CODES: Record<TeamTaskGraphViolation, string> = {
  missing: 'TEAM_TASK_NOT_FOUND',
  duplicate: 'TEAM_INVALID_ARGUMENT',
  cycle: 'TEAM_TASK_DEPENDENCY_CYCLE',
}

/** Owns Team task limits, authorization, transitions, and derived views. */
export class TeamTaskBoard {
  private readonly starting = new WeakMap<Agent, Map<TeamTaskId, { task: TeamTaskSnapshot; managed: boolean }>>()

  /**
   * @param ctx - subagent discovery for task assignees.
   * @param journal - authoritative Lead-log transaction owner.
   * @param maxTasks - maximum non-deleted tasks retained by one Team.
   * @param gitLimits - deadline and process termination grace for provisioning a writer checkout.
   */
  constructor(
    private readonly ctx: Context,
    private readonly journal: TeamJournal,
    private readonly maxTasks: number,
    private readonly gitLimits: { timeoutMs: number; graceMs: number },
  ) {}

  private available(root: Agent, id: TeamTaskId) {
    const pending = this.starting.get(root) ?? new Map<TeamTaskId, { task: TeamTaskSnapshot; managed: boolean }>()
    if (pending.has(id)) throw new TeamError(`task "${id}" is already starting`, 'TEAM_TASK_START_PENDING')
    return pending
  }

  /**
   * Stop an observed writer without reserving a successor. Pausing assignments permits shutdown.
   * @param root - authorized Lead.
   * @param id - selected writer task.
   * @param revision - task revision shown at confirmation.
   * @param signal - cancellation before the stop intent.
   */
  async stop(root: Agent, id: TeamTaskId, revision: number, signal?: AbortSignal): Promise<void> {
    const pending = this.available(root, id)
    const task = this.snapshot(this.state(root), id)
    if (task.revision !== revision) throw new TeamError('read the current task before stopping', 'TEAM_TASK_STALE_REVISION')
    pending.set(id, { task, managed: true })
    this.starting.set(root, pending)
    try {
      await this.stopWriter(root, task, signal, false)
    } finally {
      pending.delete(id)
    }
  }

  private async stopWriter(root: Agent, task: TeamTaskSnapshot, signal: AbortSignal | undefined, replacing: boolean) {
    const ownerId = task.ownerId
    if (!ownerId) throw new TeamError('select an assigned writer task', 'TEAM_TASK_UNAUTHORIZED')
    const binding = { taskId: task.id, taskRevision: task.revision, ownerId }
    const inspect = () => {
      const state = this.state(root)
      const current = this.snapshot(state, task.id)
      const checkout = state.worktrees?.find(entry => entry.taskId === task.id)
      if (current.status !== 'in_progress' || current.revision !== task.revision || current.ownerId !== ownerId
        || checkout?.ownerId !== ownerId || checkout.commitPendingSha) {
        throw new TeamError('check the current assignment and commit before replacement', 'TEAM_HANDOFF_BLOCKED')
      }
      return { checkout, stopped: state.handoffs?.some(entry => entry.ownerId === ownerId && entry.phase === 'stopped') }
    }
    const stopped = await this.journal.transact(root.id, async () => {
      signal?.throwIfAborted()
      if (replacing && this.state(root).paused) throw new TeamError('resume the Team before replacement', 'TEAM_PAUSED')
      if (inspect().stopped) return true
      if (!this.ctx.agents.get(ownerId)) throw new TeamError('cannot confirm shutdown of an absent writer', 'TEAM_WRITER_STOP_UNCONFIRMED')
      await this.journal.recordHandoff(root, { ...binding, phase: 'stopping' })
      return false
    })
    if (!stopped) {
      try {
        await this.ctx.subagents.retireBranch(root, ownerId)
      } catch (cause) {
        throw new TeamError('writer shutdown unconfirmed. Keep the checkout isolated', 'TEAM_WRITER_STOP_UNCONFIRMED', { cause })
      }
    }
    return this.journal.transact(root.id, async () => {
      const { checkout } = inspect()
      await this.journal.recordHandoff(root, { ...binding, phase: 'stopped' })
      return checkout
    })
  }

  private state(root: Agent) {
    const state = this.journal.state(root)
    if (state.enabled !== true) throw new TeamError('enable Agent Teams for this Session before using the task board', 'TEAM_DISABLED')
    return state
  }

  /**
   * Create one unowned pending task in the Team Lead log.
   * @param caller - exact live Agent creating the task.
   * @param root - live subagent tree root owning the board.
   * @param request - task text, blockers, and advisory write scopes.
   * @param signal - cancellation before append; omitted means no cancellation.
   * @param receipt - tool invocation receipt; omitted for direct service calls.
   * @returns The task view, including subsequent edits on a retry.
   */
  async create(
    caller: Agent, root: Agent, request: CreateTeamTaskRequest | EnqueueTeamTaskRequest, signal?: AbortSignal, receipt?: TeamEffectReceipt,
  ): Promise<TeamTaskView> {
    return this.journal.transact(root.id, async () => {
      signal?.throwIfAborted()
      const state = this.state(root)
      const intake = 'operationId' in request ? request : undefined
      const subject = requiredText(request.subject, 'subject', 200)
      const description = requiredText(request.description, 'description', 16_384)
      if (intake) {
        if (requiredText(intake.operationId, 'operationId', 128) !== intake.operationId) {
          throw new TeamError('operationId must be trimmed', 'TEAM_INVALID_ARGUMENT')
        }
        const previous = state.tasks.find(item => item.intakeId === intake.operationId)
        if (previous) {
          const original = state.intakes?.find(item => item.task.intakeId === intake.operationId)
          if (!original || original.task.subject !== subject || original.task.description !== description
            || original.task.priority !== intake.priority) {
            throw new TeamError('this operation already recorded another task', 'TEAM_OPERATION_MISMATCH')
          }
          await this.journal.confirmEnqueue(root, original.seq)
          return projectTaskView(state, previous)
        }
      }
      const active = state.tasks.filter(task => task.status !== 'deleted').length
      if (active >= this.maxTasks) {
        throw new TeamError(`Team task limit ${this.maxTasks} reached`, 'TEAM_TASK_LIMIT')
      }
      const id = TeamTaskId(`task-${state.nextTaskNumber}`)
      if (state.tasks.some(task => task.id === id)) {
        throw new TeamError('Team task id space exhausted', 'TEAM_TASK_LIMIT')
      }
      const task: TeamTaskSnapshot = {
        id,
        revision: 1,
        subject,
        description,
        ...intake && { intakeId: intake.operationId, priority: intake.priority },
        status: 'pending',
        blockedBy: this.dependencies('blockedBy' in request ? request.blockedBy : [], state),
        writeScopes: this.writeScopes('writeScopes' in request ? request.writeScopes : []),
      }
      this.assertTaskGraph(state, task)
      // The transaction queue may outlive its caller.
      this.ctx.subagents.rootOf(caller)
      await this.journal.appendAndFlush(root, task, receipt)
      return projectTaskView(state, task)
    })
  }

  /**
   * Return one task, including a deleted tombstone.
   * @param root - live subagent tree root owning the board.
   * @param id - Team-local task identity.
   * @returns the latest task value and derived readiness diagnostics.
   */
  get(root: Agent, id: TeamTaskId): TeamTaskView {
    const state = this.state(root)
    return projectTaskView(state, this.snapshot(state, id))
  }

  private snapshot(state: TeamState, id: TeamTaskId): TeamTaskSnapshot {
    const task = state.tasks.find(candidate => candidate.id === id)
    if (task === undefined) throw new TeamError(`team task "${id}" not found`, 'TEAM_TASK_NOT_FOUND')
    return task
  }

  /**
   * List current non-deleted tasks with waiting tasks in stable priority order.
   * @param root - live subagent tree root owning the board.
   * @returns detached current task views.
   */
  list(root: Agent): TeamTaskView[] {
    return projectTaskList(this.state(root))
  }

  /**
   * Reserve one pending task during local child creation. Once the assignment
   * is visible, its owner remains the authority across restart or loss of a reply.
   * @param spec - activation requested by the Lead.
   * @param id - task on the Lead's board.
   * @param revision - expected pending revision.
   * @param writer - reserve write scopes for an isolated checkout.
   * @param replaceWriter - retire the observed writer before assigning its checkout.
   * @returns the activation after its first inbox admission.
   */
  async start(
    spec: SubagentActivationSpec, id: TeamTaskId, revision: number, writer: boolean, replaceWriter = false,
  ): Promise<SubagentActivation> {
    const root = spec.parent
    spec.signal.throwIfAborted()
    const pending = this.available(root, id)
    const task = this.snapshot(this.state(root), id)
    if (replaceWriter && !writer) throw new TeamError('choose a writer preset', 'TEAM_HANDOFF_BLOCKED')
    if (!replaceWriter && task.ownerId !== undefined) {
      const descendants = await this.ctx.subagents.listDescendants(root.id, spec.signal)
      const owner = descendants.find(member => member.kind !== 'diagnostic' && member.id === task.ownerId && member.mode === 'continuable')
      if (!owner && task.ownerId !== root.id) {
        throw new TeamError(
          `cannot confirm delivery to recorded owner "${task.ownerId}" of task "${id}"; check its session before releasing the task`,
          'TEAM_TASK_OWNER_UNCONFIRMED',
        )
      }
      throw new TeamError(`task "${id}" already belongs to "${task.ownerName ?? task.ownerId}"; inspect that session`, 'TEAM_TASK_ALREADY_CLAIMED')
    }
    const checkReady = (): void => {
      const state = this.state(root)
      if (state.paused) throw new TeamError('resume the Team before starting an owner', 'TEAM_PAUSED')
      const current = this.snapshot(state, id)
      if (current.revision !== revision) throw new TeamError(`task "${id}" changed; read it again`, 'TEAM_TASK_STALE_REVISION')
      if (current.status !== (replaceWriter ? 'in_progress' : 'pending') || !taskReady(state, current)) throw new TeamError(`task "${id}" is not ready`, 'TEAM_TASK_BLOCKED')
      if (writer && !current.writeScopes.length) throw new TeamError('set write_scopes on the task before starting a writer', 'TEAM_INVALID_WRITE_SCOPE')
      this.checkWriter(root, state, current, writer)
    }
    checkReady()
    pending.set(id, { task, managed: writer })
    this.starting.set(root, pending)
    try {
      const prior = replaceWriter ? await this.stopWriter(root, task, spec.signal, true) : undefined
      const worktree = prior
        ? await verifyTeamHandoffWorktree(this.ctx, spec, prior, this.gitLimits)
        : writer ? await prepareTeamWorktree(this.ctx, spec, task, this.gitLimits) : undefined
      if (worktree) checkReady()
      const guidance = prior ? ' Continue the existing checkout. Inspect git status and team_draft_get. Preserve pending edits.' : ''
      return await this.ctx.subagents.startActivation({
        ...spec,
        ...worktree ? { localSandbox: { mode: 'workspace-write' as const, checkout: worktree.path } } : {},
        prompt: [{ type: 'text', text: `Assigned Team task ${id}, revision ${revision + 1}. Read it with team_task_get.${guidance}\n` }, ...spec.prompt],
        prepareInitialPrompt: async (child, signal) => {
          const checkCaller = await spec.prepareInitialPrompt?.(child, signal)
          return this.journal.transact(root.id, async () => {
            signal.throwIfAborted()
            checkReady()
            const assigned: TeamTaskSnapshot = {
              ...task, revision: revision + 1, status: 'in_progress',
              ownerId: child.id, ownerName: this.ctx.subagents.namesOf(child).self,
            }
            const checkout = !prior && worktree ? { ...worktree, ownerId: child.id } : undefined
            await this.journal.appendAndFlush(root, assigned, undefined, 'checkpoint', checkout)
            return () => {
              checkCaller?.()
              const current = this.state(root)
              const owned = current.tasks.find(candidate => candidate.id === id)
              if (owned?.revision !== assigned.revision || !taskReady(current, owned)) {
                throw new TeamError(`task "${id}" changed before delivery; check the owner`, 'TEAM_TASK_STALE_REVISION')
              }
            }
          })
        },
      })
    } finally {
      pending.delete(id)
    }
  }

  /**
   * Reserve the next revision before updating the writer branch. An unconfirmed
   * update stays visible until the branch has been reconciled.
   * @param caller - live writer.
   * @param root - Lead holding the journal.
   * @param request - expected revisions, explicit paths and commit message.
   * @param signal - cancellation before the ref update.
   * @param receipt - tool mutation receipt.
   * @returns the durably acknowledged checkout.
   */
  async commit(
    caller: Agent, root: Agent, request: CommitTeamTaskRequest, signal: AbortSignal, receipt?: TeamEffectReceipt,
  ): Promise<TeamTaskView> {
    return this.journal.transact(root.id, async () => {
      signal.throwIfAborted()
      const state = this.state(root)
      const task = this.snapshot(state, request.taskId)
      const checkout = state.worktrees?.find(record => record.taskId === task.id)
      if (state.handoffs?.some(entry => entry.ownerId === caller.id)) throw new TeamError('writer retired', 'TEAM_HANDOFF_PENDING')
      if (!checkout || caller.id !== checkout.ownerId || task.ownerId !== caller.id || task.status !== 'in_progress') {
        throw new TeamError('only the assigned writer can commit an active task', 'TEAM_TASK_UNAUTHORIZED')
      }
      if (checkout.commitPendingSha) throw new TeamError('inspect the unconfirmed Git ref update first', 'TEAM_COMMIT_UNCONFIRMED')
      if (task.revision !== request.expectedRevision) throw new TeamError('read the current task revision', 'TEAM_TASK_STALE_REVISION')
      if (checkout.headSha !== request.expectedSha) throw new TeamError('read the current writer commit', 'TEAM_COMMIT_STALE')
      if (!taskReady(state, task)) throw new TeamError('resolve task dependencies before committing', 'TEAM_TASK_BLOCKED')
      const next = { ...task, revision: task.revision + 1 }
      const intent = { confirmed: false }
      try {
        const updated = await commitTeamWorktree(
          this.ctx, root, signal, checkout, request.expectedSha, task.writeScopes, request.files, request.message,
          this.gitLimits, async (commitPendingSha) => {
            signal.throwIfAborted()
            await this.journal.appendAndFlush(root, next, receipt, 'checkpoint', { ...checkout, commitPendingSha })
            intent.confirmed = true
          },
        )
        await this.journal.confirmCommit(root, { ...updated, taskId: task.id, taskRevision: next.revision, ownerId: caller.id })
        return this.get(root, task.id)
      } catch (cause) {
        if (!intent.confirmed) throw cause
        const failure = new TeamError('inspect the task and Git branch before retrying this commit', 'TEAM_COMMIT_UNCONFIRMED', { cause })
        receipt?.recordUnconfirmed(failure)
        throw failure
      }
    })
  }

  /**
   * Confirm a journaled commit by observation only. A mismatch keeps the intent pending.
   * @param root - Authorized Lead.
   * @param id - Selected task.
   * @param revision - Revision observed by the owner.
   * @param signal - Cancellation before recording the observation.
   */
  async reconcileCommit(root: Agent, id: TeamTaskId, revision: number, signal: AbortSignal): Promise<void> {
    await this.journal.transact(root.id, async () => {
      signal.throwIfAborted()
      const state = this.state(root)
      const task = this.snapshot(state, id)
      if (task.revision !== revision) throw new TeamError('read the current task revision', 'TEAM_TASK_STALE_REVISION')
      const checkout = state.worktrees?.find(entry => entry.taskId === id)
      if (task.status !== 'in_progress' || !checkout?.commitPendingSha || checkout.ownerId !== task.ownerId) {
        throw new TeamError('select an active task with an unconfirmed commit', 'TEAM_COMMIT_UNCONFIRMED')
      }
      const { commitPendingSha, ...record } = checkout
      await verifyPendingCommit(this.ctx, root, signal, checkout, commitPendingSha, this.gitLimits)
      signal.throwIfAborted()
      await this.journal.confirmCommit(root, { ...record, taskRevision: revision, headSha: commitPendingSha })
    })
  }

  /**
   * Compare-and-set one authorized task transition.
   * @param caller - exact live Team member authorizing the mutation.
   * @param root - live subagent tree root owning the board.
   * @param request - task identity, expected revision, action, and action fields.
   * @param signal - cancellation before append; omitted means no cancellation.
   * @param receipt - tool invocation receipt; omitted for direct service calls.
   * @returns the committed next task revision.
   */
  async update(
    caller: Agent,
    root: Agent,
    request: UpdateTeamTaskRequest,
    signal?: AbortSignal,
    receipt?: TeamEffectReceipt,
  ): Promise<TeamTaskView> {
    return this.journal.transact(root.id, async () => {
      signal?.throwIfAborted()
      const state = this.state(root)
      const current = state.tasks.find(task => task.id === request.taskId)
      if (current === undefined) throw new TeamError(`team task "${request.taskId}" not found`, 'TEAM_TASK_NOT_FOUND')
      if (state.handoffs?.some(entry => entry.taskId === current.id && entry.ownerId === current.ownerId)) {
        throw new TeamError('finish the writer replacement before editing', 'TEAM_HANDOFF_PENDING')
      }
      if (current.revision !== request.expectedRevision) {
        throw new TeamError(
          `stale team task "${current.id}" revision ${request.expectedRevision}; current revision is ${current.revision}`,
          'TEAM_TASK_STALE_REVISION',
        )
      }
      if (current.status === 'deleted') throw new TeamError(`team task "${current.id}" is deleted`, 'TEAM_TASK_DELETED')
      if (current.status === 'pending' && this.starting.get(root)?.get(current.id)?.managed) {
        throw new TeamError('wait for writer assignment before editing', 'TEAM_TASK_START_PENDING')
      }
      const checkout = state.worktrees?.find(item => item.taskId === current.id)
      if (checkout?.commitPendingSha) throw new TeamError('verify the pending writer commit first', 'TEAM_COMMIT_UNCONFIRMED')
      const pull = state.pulls?.find(record => record.taskId === current.id && record.taskRevision === current.revision)
      if (pull && pull.phase !== 'closed' && pull.phase !== 'merged') {
        throw new TeamError('resolve the active pull request before changing this task', 'TEAM_PULL_ACTIVE')
      }
      if (checkout && ((request.action === 'edit' && request.writeScopes !== undefined)
        || (current.status === 'in_progress' && (request.action === 'release' || request.action === 'reassign' || request.action === 'delete')))) {
        throw new TeamError('confirm writer shutdown and preserve the checkout before changing write ownership', 'TEAM_TASK_WRITER_BUSY')
      }
      const lead = caller === root
      const owner = current.ownerId === caller.id
      const authorizeOwner = (): void => {
        if (!lead && !owner) throw new TeamError('task mutation requires its owner or Team Lead', 'TEAM_TASK_UNAUTHORIZED')
      }
      if (request.priority !== undefined && (!lead || request.action !== 'edit' || current.status !== 'pending')) {
        throw new TeamError('only the Lead can reprioritize a pending task', 'TEAM_TASK_INVALID_TRANSITION')
      }
      let next: TeamTaskSnapshot
      switch (request.action) {
        case 'claim': {
          if (current.ownerId !== undefined && current.ownerId !== caller.id) {
            throw new TeamError(`team task "${current.id}" is owned by another member`, 'TEAM_TASK_ALREADY_CLAIMED')
          }
          if (current.status !== 'pending' || !taskReady(state, current)) {
            throw new TeamError(`team task "${current.id}" is not ready to claim`, 'TEAM_TASK_BLOCKED')
          }
          const name = this.ctx.subagents.namesOf(caller).self
          next = { ...this.withoutOwner(current), status: 'in_progress', ownerId: caller.id,
            ...name === caller.id ? {} : { ownerName: name } }
          break
        }
        case 'release':
          authorizeOwner()
          if (current.status !== 'in_progress') throw new TeamError('only an in-progress task can be released', 'TEAM_TASK_INVALID_TRANSITION')
          next = this.withoutOwner({ ...current, status: 'pending' })
          break
        case 'edit':
          authorizeOwner()
          if (request.subject === undefined && request.description === undefined && request.writeScopes === undefined
            && request.priority === undefined) {
            throw new TeamError('task edit requires subject, description, or write_scopes', 'TEAM_INVALID_ARGUMENT')
          }
          next = {
            ...current,
            ...request.priority && { priority: request.priority },
            ...request.subject === undefined ? {} : { subject: requiredText(request.subject, 'subject', 200) },
            ...request.description === undefined
              ? {}
              : { description: requiredText(request.description, 'description', 16_384) },
            ...request.writeScopes === undefined ? {} : { writeScopes: this.writeScopes(request.writeScopes) },
          }
          break
        case 'set_dependencies':
          authorizeOwner()
          if (request.blockedBy === undefined) throw new TeamError('set_dependencies requires blocked_by', 'TEAM_INVALID_ARGUMENT')
          next = { ...current, blockedBy: this.dependencies(request.blockedBy, state, current.id) }
          break
        case 'complete': {
          authorizeOwner()
          if (current.status !== 'in_progress') throw new TeamError('only an in-progress task can complete', 'TEAM_TASK_INVALID_TRANSITION')
          if (!taskReady(state, current)) throw new TeamError(`team task "${current.id}" is blocked`, 'TEAM_TASK_BLOCKED')
          const facts = state.drafts.find(entry => entry.taskId === current.id)
          if (checkout && (!facts?.assignment || !facts.review || facts.review.reviewerId !== facts.assignment.reviewerId)) {
            throw new TeamError('an assigned writer needs independent review before completion', 'TEAM_DRAFT_STALE_REVISION')
          }
          if (facts?.assignment !== undefined) {
            if (facts.review?.blocking?.length) {
              throw new TeamError('resolve blocking findings and review the result again', 'TEAM_DRAFT_BLOCKING_FINDINGS')
            }
            if (checkout) assertReviewCheckout(state, current.id, facts.assignment.reviewerId)
            const decision = facts.acceptance
            if (facts.decisionSuperseded || decision?.decision !== 'accept' || decision.taskRevision !== current.revision
              || decision.draftRevision !== facts.draft?.revision || decision.assignmentRevision !== facts.assignment.revision) {
              throw new TeamError('the Lead must accept the latest reviewed result before completion', 'TEAM_DRAFT_STALE_REVISION')
            }
          }
          next = { ...current, status: 'completed' }
          break
        }
        case 'reopen':
          authorizeOwner()
          if (current.status !== 'completed') throw new TeamError('only a completed task can reopen', 'TEAM_TASK_INVALID_TRANSITION')
          if (checkout) {
            if (state.paused) throw new TeamError('resume the Team before reopening a writer task', 'TEAM_PAUSED')
            next = { ...current, status: 'in_progress' }
          } else {
            next = this.withoutOwner({ ...current, status: 'pending' })
          }
          break
        case 'reassign': {
          if (!lead) throw new TeamError('only the Team Lead can reassign tasks', 'TEAM_LEAD_REQUIRED')
          if (current.status !== 'pending' && current.status !== 'in_progress') {
            throw new TeamError(
              'only a pending or in-progress task can be reassigned',
              'TEAM_TASK_INVALID_TRANSITION',
            )
          }
          if (request.owner === undefined) {
            next = this.withoutOwner({ ...current, status: 'pending' })
            break
          }
          if (!taskReady(state, current)) throw new TeamError(`team task "${current.id}" is blocked`, 'TEAM_TASK_BLOCKED')
          next = { ...this.withoutOwner(current), status: 'in_progress', ...await this.resolveAssignee(root, request.owner, signal) }
          break
        }
        case 'delete': {
          authorizeOwner()
          const dependent = state.tasks.find(task =>
            task.status !== 'deleted' && task.id !== current.id && task.blockedBy.includes(current.id))
          if (dependent !== undefined) {
            throw new TeamError(`team task "${current.id}" still blocks "${dependent.id}"`, 'TEAM_TASK_HAS_DEPENDENTS')
          }
          next = { ...current, status: 'deleted' }
          break
        }
        /* v8 ignore next 2 -- TeamTaskAction is closed and every member is handled above. */
        default:
          throw new TeamError(`unsupported task action ${String(request.action)}`, 'TEAM_INVALID_ARGUMENT')
      }
      if (next.status === 'in_progress' && (current.status !== 'in_progress' || next.writeScopes !== current.writeScopes || next.ownerId !== current.ownerId)) {
        this.checkWriter(root, state, next, !!checkout)
      }
      const task: TeamTaskSnapshot = {
        ...next,
        revision: current.revision + 1,
      }
      this.assertTaskGraph(state, task)
      signal?.throwIfAborted()
      // Queueing and assignee discovery may outlive the caller.
      this.ctx.subagents.rootOf(caller)
      await this.journal.appendAndFlush(root, task, receipt)
      return projectTaskView(state, task)
    })
  }

  /** Scoped tasks remain advisory to each other until one uses a managed checkout. */
  private checkWriter(root: Agent, state: TeamState, task: TeamTaskSnapshot, managed: boolean): void {
    if (!task.writeScopes.length) return
    const check = (other: TeamTaskSnapshot, isolated: boolean): void => {
      if (other.id === task.id || !other.writeScopes.length || (!managed && !isolated)) return
      if (managed && isolated && !writeScopesOverlap(task.writeScopes, other.writeScopes)) return
      throw new TeamError(`wait for writer on "${other.id}" before starting "${task.id}"`, 'TEAM_TASK_WRITER_BUSY')
    }
    for (const other of state.tasks) {
      if (other.status === 'in_progress') check(other, !!state.worktrees?.some(record => record.taskId === other.id))
    }
    for (const entry of this.starting.get(root)?.values() ?? []) check(entry.task, entry.managed)
  }

  /**
   * Publish one complete plan for a human request as a single Lead-log event.
   * @param caller - exact live Agent publishing the plan.
   * @param root - live subagent tree root owning the board.
   * @param request - Verbatim request text, goal, criteria, and steps keyed by step.
   * @param source - Human message whose normalized text equals the request.
   * @param signal - cancellation before append; omitted means no cancellation.
   * @param receipt - tool invocation receipt; omitted for direct service calls.
   * @returns The published plan, or the plan a repeat resolves to.
   * @throws TEAM_PLAN_PERSISTENCE_UNCONFIRMED when the plan is visible but durability is unknown; publish again to read it.
   */
  async publishPlan(
    caller: Agent, root: Agent, request: PublishTeamPlanRequest, source: MessageId, signal?: AbortSignal, receipt?: TeamEffectReceipt,
  ): Promise<TeamPlanView> {
    return this.journal.transact(root.id, async () => {
      signal?.throwIfAborted()
      const state = this.state(root)
      const published = state.plans?.find(plan => plan.sourceMessageId === source)
      if (published !== undefined) {
        // The first append may have stayed unconfirmed: the repeat re-drives the flush before it answers.
        await this.journal.confirmPlan(root, receipt)
        return projectPlanView(state, published)
      }
      const text = requiredText(request.request, 'request', 16_384)
      const goal = requiredText(request.goal, 'goal', 200)
      const criteria = requiredText(request.criteria, 'criteria', 16_384)
      const unfinished = (plan: TeamPlanRecord): boolean => plan.taskIds.some((id) => {
        const status = state.tasks.find(task => task.id === id)?.status
        return status !== 'completed' && status !== 'deleted'
      })
      const sibling = state.plans?.find(plan => planRequestText(plan.request) === planRequestText(text) && unfinished(plan))
      if (sibling !== undefined) {
        if (request.repeat === 'existing') {
          await this.journal.confirmPlan(root, receipt)
          return projectPlanView(state, sibling)
        }
        if (request.repeat !== 'new') {
          throw new TeamError(`this request already has unfinished plan "${sibling.id}"`, 'TEAM_PLAN_REPEAT_REQUIRES_CHOICE')
        }
      } else if (request.repeat === 'existing') {
        throw new TeamError('no unfinished plan answers this request', 'TEAM_PLAN_NOT_FOUND')
      }
      if (request.steps.length === 0) throw new TeamError('a plan needs at least one step', 'TEAM_INVALID_ARGUMENT')
      if (state.tasks.filter(task => task.status !== 'deleted').length + request.steps.length > this.maxTasks) {
        throw new TeamError(`Team task limit ${this.maxTasks} reached`, 'TEAM_TASK_LIMIT')
      }
      const steps = request.steps.map(step => ({
        step,
        key: requiredText(step.key, 'key', 64),
        depends: step.blockedBy.map(value => requiredText(value, 'blockedBy', 64)),
      }))
      const keys = new Set(steps.map(entry => entry.key))
      if (keys.size !== steps.length) throw new TeamError('plan steps repeat a key', 'TEAM_INVALID_ARGUMENT')
      for (const entry of steps) {
        const unknown = entry.depends.find(value => !keys.has(value))
        if (unknown !== undefined) {
          throw new TeamError(`plan step "${entry.key}" depends on unknown step "${unknown}"`, 'TEAM_INVALID_ARGUMENT')
        }
      }
      // Ids follow dependencies, so the stored event, its fold, and the board list every step after its blockers.
      const pending = [...steps]
      const ordered: typeof steps = []
      while (pending.length > 0) {
        const next = pending.find(entry => entry.depends.every(value => ordered.some(placed => placed.key === value)))
        if (next === undefined) throw new TeamError('plan steps form a dependency cycle', 'TEAM_TASK_DEPENDENCY_CYCLE')
        pending.splice(pending.indexOf(next), 1)
        ordered.push(next)
      }
      let number = state.nextTaskNumber
      const entries = ordered.map((entry) => {
        const id = TeamTaskId(`task-${number}`)
        if (!Number.isSafeInteger(number) || state.tasks.some(task => task.id === id)) {
          throw new TeamError('Team task id space exhausted', 'TEAM_TASK_LIMIT')
        }
        number += 1
        return { ...entry, id }
      })
      const idOf = new Map(entries.map(entry => [entry.key, entry.id]))
      const tasks = entries.map(({ id, step, depends }): TeamTaskSnapshot => ({
        id,
        revision: 1,
        subject: requiredText(step.subject, 'subject', 200),
        description: requiredText(step.description, 'description', 16_384),
        status: 'pending',
        blockedBy: depends.map(value => idOf.get(value) as TeamTaskId),
        writeScopes: this.writeScopes(step.writeScopes),
      }))
      for (const task of tasks) this.assertTaskGraph({ ...state, tasks: [...state.tasks, ...tasks] }, task)
      const record: TeamPlanRecord = {
        id: TeamPlanId(`plan-${(state.plans?.length ?? 0) + 1}`), sourceMessageId: source, request: text, goal, criteria,
        taskIds: tasks.map(task => task.id),
      }
      // The transaction queue may outlive its caller.
      this.ctx.subagents.rootOf(caller)
      await this.journal.appendPlanAndFlush(root, { id: record.id, sourceMessageId: source, request: text, goal, criteria }, tasks, receipt)
      return projectPlanView({ ...state, tasks: [...state.tasks, ...tasks], plans: [...state.plans ?? [], record] }, record)
    })
  }
  /** Resolve a task owner through the same durable tree used by Agent discovery. */
  private async resolveAssignee(root: Agent, target: SessionId, signal?: AbortSignal): Promise<{ ownerId: SessionId; ownerName?: string }> {
    if (target === root.id) return { ownerId: target, ownerName: this.ctx.subagents.namesOf(root).self }
    const descendants = await this.ctx.subagents.listDescendants(root.id, signal)
    const member = descendants.find(entry => entry.kind !== 'diagnostic' && entry.mode === 'continuable' && entry.id === target)
    if (member !== undefined) return { ownerId: target, ...member.path === undefined ? {} : { ownerName: member.path } }
    throw new TeamError(`agent "${target}" is not a continuable descendant of this task board's root`, 'TEAM_MEMBER_NOT_FOUND')
  }

  /** Validate and de-duplicate dependency ids against the current task graph. */
  private dependencies(
    values: readonly TeamTaskId[],
    state: TeamState,
    self?: TeamTaskId,
  ): TeamTaskId[] {
    const seen = new Set<TeamTaskId>()
    const result: TeamTaskId[] = []
    for (const id of values) {
      if (id === self) throw new TeamError('a team task cannot block itself', 'TEAM_TASK_DEPENDENCY_CYCLE')
      if (seen.has(id)) throw new TeamError(`duplicate blocker "${id}"`, 'TEAM_INVALID_ARGUMENT')
      const task = state.tasks.find(candidate => candidate.id === id)
      if (task === undefined || task.status === 'deleted') {
        throw new TeamError(`blocker task "${id}" not found`, 'TEAM_TASK_NOT_FOUND')
      }
      seen.add(id)
      result.push(id)
    }
    return result
  }

  /** Normalize and de-duplicate task write scopes. */
  private writeScopes(values: readonly string[]): string[] {
    return [...new Set(values.map(writeScope))]
  }

  /** Map shared task-graph validation onto stable command error codes. */
  private assertTaskGraph(state: TeamState, candidate: TeamTaskSnapshot): void {
    try {
      assertTaskGraphCandidate(state.tasks, candidate)
    } catch (error: unknown) {
      /* v8 ignore next -- the shared validator is the only statement in the try and throws this exact error. */
      if (!(error instanceof TeamTaskGraphError)) throw error
      throw new TeamError(error.message, TASK_GRAPH_ERROR_CODES[error.violation], { cause: error })
    }
  }

  /** Remove both optional owner fields under exactOptionalPropertyTypes. */
  private withoutOwner(task: TeamTaskSnapshot): TeamTaskSnapshot {
    const { ownerId: _ownerId, ownerName: _ownerName, ...without } = task
    return without
  }
}
