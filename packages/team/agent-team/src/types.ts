/** Public Agent Teams identities, durable records, and service request values. */

import type { Branded } from '@ocean/ocean-brand'
import type { ContentBlock } from '@ocean/ocean-llm/types'
import type { MessageId } from '@ocean/ocean-llm/brand'
import type { SessionId } from '@ocean/ocean-session/types'
import type { SubagentDelivery, SubagentPromptOperationId } from '@ocean/ocean-subagent/client'

/** Identifies the implicit team rooted at one top-level Session. */
export type TeamId = Branded<'TeamId'>

/**
 * Brand one root Session identity as its implicit Team identity.
 * @param id - Root Session identity.
 * @returns the same string branded as a Team identity.
 */
export function TeamId(id: SessionId | string): TeamId {
  return id as TeamId
}

/** Stable identifier for one task in a Team. */
export type TeamTaskId = Branded<'TeamTaskId'>

/**
 * Brand a validated task id.
 * @param id - Team-local task identity.
 * @returns the same string branded as a Team task identity.
 */
export function TeamTaskId(id: string): TeamTaskId {
  return id as TeamTaskId
}

/** Stable identifier for one durable peer message. */
export type TeamMessageId = Branded<'TeamMessageId'>

/**
 * Brand a generated peer-message id.
 * @param id - Durable mailbox message identity.
 * @returns the same string branded as a Team message identity.
 */
export function TeamMessageId(id: string): TeamMessageId {
  return id as TeamMessageId
}

/**
 * Host-minted identity of one user relay operation. The Team service mints it
 * before the first delivery attempt; a repeat after an unknown outcome repeats
 * the same identity, and the delivery target answers it with the message the
 * operation already produced. Shares the delivery contract's operation brand,
 * so the target's dedup reads the same value the fact records.
 */
export type TeamOperationId = SubagentPromptOperationId

/**
 * Brand a host-minted relay operation identity.
 * @param id - Operation identity minted by the Team service.
 * @returns the same string branded as a relay operation identity.
 */
export function TeamOperationId(id: string): TeamOperationId {
  return id as TeamOperationId
}

/**
 * One durable user relay intent toward a Team member: the root-first origin
 * of a message the user sent to that member from the Lead's team context.
 */
export interface TeamUserIntentSnapshot {
  /** Host-minted identity of the relay operation; delivery dedup repeats it. */
  readonly operationId: TeamOperationId
  /** Session id of the addressed Team member. */
  readonly childId: SessionId
  /** Immutable member path captured at send; absent on unnamed members. */
  readonly childName?: string
  /** Bounded user text carried to the member. */
  readonly text: string
}

/**
 * Teammate lifecycle. Continuable children of the Lead are always `active`;
 * `provisioning` and `failed` appear only in historical roster records.
 */
export type TeamMemberPhase = 'provisioning' | 'active' | 'failed'

/** Historical roster value written by earlier Team builds on every teammate lifecycle change. */
export interface TeamMemberSnapshot {
  readonly id: SessionId
  readonly name: string
  readonly description: string
  readonly provider: string
  readonly context: 'fresh' | 'fork'
  readonly phase: TeamMemberPhase
  readonly error?: string
}

/** Durable task lifecycle. */
export type TeamTaskStatus = 'pending' | 'in_progress' | 'completed' | 'deleted'

/** User ordering applies only while a task waits. Missing priority means normal. */
export type TeamPriority = 'high' | 'normal' | 'low'

/** One user instruction with its completion criterion and stable retry identity. */
export interface EnqueueTeamTaskRequest {
  readonly operationId: TeamOperationId
  readonly subject: string
  readonly description: string
  readonly priority: TeamPriority
}

/** Stable identifier for one published plan in a Team. */
export type TeamPlanId = Branded<'TeamPlanId'>

/**
 * Brand a validated plan id.
 * @param id - Team-local plan identity.
 * @returns the same string branded as a Team plan identity.
 */
export function TeamPlanId(id: string): TeamPlanId {
  return id as TeamPlanId
}

/** One plan step before the Host assigns its task id. */
export interface TeamPlanStep {
  /** Step-local key that other steps of the same plan depend on. */
  readonly key: string
  readonly subject: string
  readonly description: string
  /** Keys of the steps that must complete first. */
  readonly blockedBy: readonly string[]
  readonly writeScopes: readonly string[]
}

/** One complete plan the Lead publishes for a single human request. */
export interface PublishTeamPlanRequest {
  /** Verbatim text of the human request this plan answers. */
  readonly request: string
  /** Overall goal shown with the plan. */
  readonly goal: string
  /** Completion criteria of the whole plan. */
  readonly criteria: string
  readonly steps: readonly TeamPlanStep[]
  /** Resolves a request text that already has an unfinished plan: return that plan or publish another one. */
  readonly repeat?: 'existing' | 'new'
}

/** Durable plan of the Team Lead Session; its tasks are ordinary board tasks. */
export interface TeamPlanRecord {
  readonly id: TeamPlanId
  /** Human message whose normalized text equals {@link request}. */
  readonly sourceMessageId: MessageId
  readonly request: string
  readonly goal: string
  readonly criteria: string
  /** Plan tasks in publication order. */
  readonly taskIds: readonly TeamTaskId[]
}

/** Whole durable task snapshot; every mutation increments {@link revision}. */
export interface TeamTaskSnapshot {
  readonly intakeId?: TeamOperationId
  readonly id: TeamTaskId
  readonly revision: number
  readonly subject: string
  readonly description: string
  readonly priority?: TeamPriority
  readonly status: TeamTaskStatus
  readonly ownerId?: SessionId
  /** Immutable agent path captured at assignment; absent on unnamed historical owners. */
  readonly ownerName?: string
  readonly blockedBy: TeamTaskId[]
  readonly writeScopes: string[]
}

/** Owner confirmation for a single observed checkout and draft chain. */
export interface TeamSpecialistRequest {
  readonly action: 'handoff' | 'review'
  readonly taskId: TeamTaskId
  readonly expectedRevision: number
  readonly expectedSha: string
  readonly draftRevision: number
  readonly assignmentRevision: number
}

/** Detached commit verified by the Host before delivery to a specific reader. */
export interface TeamReviewCheckout {
  readonly taskId: TeamTaskId
  readonly reviewerId: SessionId
  readonly headSha: string
}

/** A writer may commit only listed paths at the observed task and Git revisions. */
export interface CommitTeamTaskRequest {
  readonly taskId: TeamTaskId
  readonly expectedRevision: number
  readonly expectedSha: string
  readonly files: readonly string[]
  readonly message: string
}

/** Permanent revocation of a writer and its descendants, including after restoration. */
export interface TeamHandoff {
  readonly taskId: TeamTaskId
  readonly taskRevision: number
  readonly ownerId: SessionId
  readonly phase: 'stopping' | 'stopped'
}

/** Git checkout allocated by the execution Host at the task's committed base. */
export interface TeamCheckout {
  readonly repository: string
  readonly baseSha: string
  readonly branch: string
  readonly path: string
  readonly headSha: string
  /** Target of an unconfirmed Git ref update. Reconcile the branch before continuing. */
  readonly commitPendingSha?: string
  readonly pullRequest?: string
}

/** Recorded checkout and the exact assignment that owns its writes. */
export interface TeamWorktree extends TeamCheckout {
  readonly taskId: TeamTaskId
  readonly taskRevision: number
  readonly ownerId: SessionId
}

/** Most recent GitHub observation. Checks refer only to the observed head. */
export interface TeamPullStatus {
  readonly number: number
  readonly headSha: string
  readonly state: 'open' | 'closed' | 'merged'
  readonly ci: 'pending' | 'failed' | 'passed' | 'unknown'
  readonly checks: readonly string[]
}

/** A publication or merge intent is durable before the external request. Only observations resolve it. */
export interface TeamPullRecord {
  readonly taskId: TeamTaskId
  readonly taskRevision: number
  readonly repository: string
  readonly base: string
  readonly headSha: string
  readonly phase: 'publishing' | 'published' | 'creating' | 'tracking' | 'merging' | 'merged' | 'closed' | 'changed'
  readonly status?: TeamPullStatus
}

/** Owner action on a completed writer task. Merge requires the number shown with the approved commit. */
export interface TeamPullRequest {
  readonly taskId: TeamTaskId
  readonly expectedRevision: number
  readonly expectedSha: string
  readonly repository: string
  readonly base: string
  readonly action: 'publish' | 'refresh' | 'merge'
  readonly expectedNumber?: number
}

/** Last reviewed Team goal frozen at completion, independent of subsequent edits. */
export interface TeamGoalReport {
  readonly seq: number
  readonly original: string
  readonly objective: string
  readonly results: {
    readonly id: TeamTaskId
    readonly subject: string
    readonly criteria: string
    readonly originalCriteria: string
    readonly taskRevision: number
    readonly draftRevision: number
    readonly headSha?: string
    readonly evidence: string
    readonly reviewer: string
    readonly verdict: string
    readonly summary: string
    readonly limitations?: string
    readonly userDecisions?: string
  }[]
}

/** Runtime-enriched task view returned to tools and hosts. */
export interface TeamTaskView {
  readonly id: TeamTaskId
  readonly revision: number
  readonly subject: string
  readonly description: string
  readonly priority?: TeamPriority
  readonly status: TeamTaskStatus
  readonly blockedBy: TeamTaskId[]
  readonly writeScopes: string[]
  readonly ownerId?: SessionId
  /** Immutable agent path captured at assignment; absent on unnamed historical owners. */
  readonly ownerName?: string
  readonly ready: boolean
  readonly writeScopeWarnings: string[]
  /** Last verified checkout of the current assignment, including completed work. */
  readonly handoff?: TeamHandoff
  readonly worktree?: TeamWorktree
  readonly pull?: TeamPullRecord
  /** Plan that published this task; absent for tasks created outside a plan. */
  readonly planId?: TeamPlanId
}

/** Detached plan view with its non-deleted tasks in publication order. */
export interface TeamPlanView {
  readonly id: TeamPlanId
  /** Human message whose normalized text equals {@link request}. */
  readonly sourceMessageId: MessageId
  readonly request: string
  readonly goal: string
  readonly criteria: string
  readonly tasks: readonly TeamTaskView[]
  /** Number of plan tasks that are completed. */
  readonly completed: number
}

/**
 * Durable Team state published to browser clients through the Lead Session's
 * `agentTeam` projection. `failure` names the first rejected persisted Team
 * record; tasks then stay at the last valid state. `paused`/`note` repeat the
 * fold's latest `team/pause` value and stay absent until a pause fact applies
 * to this area.
 */
export interface TeamProjection {
  /** Completion event of the latest reviewed Team goal. Full evidence stays on the Host. */
  readonly reportSeq?: number
  /** Latest draft event sequence. Refresh an open card even when its task revision is unchanged. */
  readonly draftSeq?: number
  readonly enabled: boolean
  readonly tasks: TeamTaskView[]
  /** Published plans; absent when the board holds none. */
  readonly plans?: readonly TeamPlanView[]
  readonly stopPhase?: 'stopping' | 'stopped'
  readonly paused?: boolean
  readonly note?: string
  readonly failure?: string
}

declare module '@ocean/ocean-session-projection/types' {
  interface SessionProjectionMap {
    /** Saved selection and non-deleted task board of the Team rooted at the projected Session. */
    agentTeam: TeamProjection
  }
}

/** Read-only observations for one Lead, scoped to the recorded task revisions. */
export interface TeamRecovery {
  readonly paused: boolean
  readonly stopping: boolean
  readonly members: readonly {
    readonly id: SessionId
    readonly phase: 'running' | 'idle' | 'offline' | 'unknown'
    readonly activeJobs: number
    readonly uncertainJobs: number
  }[]
  readonly tasks: readonly {
    readonly id: TeamTaskId
    readonly revision: number
    readonly phase: 'completed' | 'waiting' | 'running' | 'paused' | 'attention'
    readonly checkout: 'none' | 'clean' | 'dirty' | 'unknown'
    readonly reason?: 'commit' | 'handoff' | 'pull' | 'checkout' | 'owner' | 'inactive'
  }[]
}

/** Known model usage and elapsed time for the recorded sessions. */
export interface TeamUsageTotals {
  readonly requests: number
  readonly knownTokens: number
  readonly unknownRequests: number
  readonly wallMs: number
  readonly activeMs: number
  readonly incomplete: boolean
}

/** Live limits from the supervisor of one dedicated run, independent of historical usage. */
export interface TeamRunBudget {
  readonly phase: 'starting' | 'running' | 'stopping' | 'stopped'
  readonly used: number
  readonly tokenLimit: number
  readonly deadline: number
  readonly inFlight: number
  readonly uncertain: boolean
}

/** Missing sessions remain visible as unavailable rows rather than zeroes. */
export interface TeamUsageSummary extends TeamUsageTotals {
  readonly budget?: TeamRunBudget
  readonly members: readonly (
    | { readonly id: SessionId; readonly unavailable: true }
    | ({ readonly id: SessionId; readonly unavailable: false } & TeamUsageTotals)
  )[]
}

/** One peer message recorded by the historical Team mailbox. */
export interface TeamMessageSnapshot {
  readonly id: TeamMessageId
  readonly senderId: SessionId
  readonly senderName: string
  readonly targetId: SessionId
  readonly content: ContentBlock[]
}

/**
 * Immutable bounded snapshot of one task result, submitted by the current task
 * owner. `snapshot` carries the exact inputs, result, and evidence; its text is
 * never truncated or rewritten.
 */
export interface TeamDraftSnapshot {
  /** Draft version inside its task; begins at 1 and increments per submission. */
  readonly revision: number
  readonly taskId: TeamTaskId
  /** Task revision this snapshot binds to. */
  readonly taskRevision: number
  readonly authorId: SessionId
  /** Immutable agent path captured at submission; absent on unnamed authors. */
  readonly authorName?: string
  /** Bounded snapshot text with the exact inputs, result, and evidence. */
  readonly snapshot: string
}

/** Coordinator's durable reviewer assignment for one exact draft revision. */
export interface TeamDraftAssignment {
  /** Assignment version inside its task; replaces invalidate earlier reviews. */
  readonly revision: number
  readonly taskId: TeamTaskId
  /** Task revision the assignment binds to. */
  readonly taskRevision: number
  /** Draft revision the assignment binds to. */
  readonly draftRevision: number
  readonly reviewerId: SessionId
  /** Immutable agent path captured at assignment; absent on unnamed reviewers. */
  readonly reviewerName?: string
}

/**
 * Preliminary independent review bound to one exact draft revision and
 * assignment. It never carries a final acceptance verdict.
 */
export interface TeamDraftReview {
  readonly taskId: TeamTaskId
  /** Task revision the review binds to. */
  readonly taskRevision: number
  /** Reviewed draft revision. */
  readonly draftRevision: number
  /** Assignment revision the review answers. */
  readonly assignmentRevision: number
  readonly reviewerId: SessionId
  /** Immutable agent path captured at review; absent on unnamed reviewers. */
  readonly reviewerName?: string
  /** Bounded conclusion text. */
  readonly verdict: string
  /** Unresolved blocking findings; absent on reviews recorded before this field existed. */
  readonly blocking?: string[]
}

/**
 * Coordinator's durable version decision for one exact draft combination. The
 * decision answers the review bound to the same task revision, draft revision,
 * and assignment revision; a later task or draft revision makes it a
 * historical record that no longer applies to the new version. It never
 * completes the task and never performs external actions.
 */
export interface TeamDraftAcceptance {
  /** Limits reported by the Lead, not a substitute for resolving blocking findings. */
  readonly limitations?: string
  /** Lead's account of user decisions. Never grants authority. */
  readonly userDecisions?: string
  readonly taskId: TeamTaskId
  /** Task revision the decision binds to. */
  readonly taskRevision: number
  /** Decided draft revision. */
  readonly draftRevision: number
  /** Assignment revision whose review the decision answers. */
  readonly assignmentRevision: number
  /** Recorded disposition for the bound combination. */
  readonly decision: 'accept' | 'rework'
  readonly acceptedBy: SessionId
  /** Immutable agent path captured at decision; absent on unnamed Leads. */
  readonly acceptedByName?: string
  /** Bounded decision text. */
  readonly summary: string
}

/** One committed `team/draft` fact. */
export type TeamDraftFact =
  | { readonly kind: 'submit'; readonly draft: TeamDraftSnapshot }
  | { readonly kind: 'assign'; readonly assignment: TeamDraftAssignment }
  | { readonly kind: 'review'; readonly review: TeamDraftReview }
  | { readonly kind: 'accept'; readonly acceptance: TeamDraftAcceptance }

/** Current durable draft facts for one task; superseded values stay in the journal. */
export interface TeamDraftFacts {
  readonly taskId: TeamTaskId
  readonly draft?: TeamDraftSnapshot
  readonly assignment?: TeamDraftAssignment
  readonly review?: TeamDraftReview
  readonly acceptance?: TeamDraftAcceptance
}

/**
 * History of one task in descending journal order. Confirmation covers journal
 * durability only. A recorded intent does not confirm the external operation.
 */
export interface TeamTaskHistory {
  readonly confirmed: boolean
  readonly rows: readonly {
    readonly seq: number
    readonly time: number
    readonly revision?: number
    readonly kind: Exclude<TeamTaskStatus, 'deleted'> | TeamPullRecord['phase'] | TeamHandoff['phase']
      | 'result' | 'reviewer' | 'review' | 'accept' | 'rework' | 'pendingCommit' | 'head' | 'checkout'
    readonly actor?: string
    readonly detail?: string
  }[]
}

/** Authoritative draft facts and staleness for one task. */
export interface TeamDraftView {
  readonly taskId: TeamTaskId
  /** Current task revision the facts are reported against. */
  readonly taskRevision: number
  readonly draft?: TeamDraftSnapshot
  /** Latest assignment; `stale` marks facts that no longer bind the current combination. */
  readonly assignment?: TeamDraftAssignment & { readonly stale: boolean }
  /** Latest review; `stale` marks a review whose bound combination no longer matches. */
  readonly review?: TeamDraftReview & { readonly stale: boolean }
  /** Latest version decision; `stale` marks a decision whose bound combination no longer matches. */
  readonly acceptance?: TeamDraftAcceptance & { readonly stale: boolean }
  /**
   * Always false in this slice: reading never confirms the chain, even after a
   * mutation response reported its own strict receipt.
   */
  readonly confirmed: false
}

/** Response of one committed draft submission. */
export interface TeamDraftSubmitResult {
  /** Strict receipt of the submission event only, from the exact live writer checkpoint. */
  readonly confirmed: true
  readonly draft: TeamDraftSnapshot
}

/** Response of one committed reviewer assignment. */
export interface TeamDraftAssignResult {
  /** Strict receipt of the assignment event only, from the exact live writer checkpoint. */
  readonly confirmed: true
  readonly assignment: TeamDraftAssignment
}

/** Response of one committed preliminary review. */
export interface TeamDraftReviewResult {
  /** Strict receipt of the review event only, from the exact live writer checkpoint. */
  readonly confirmed: true
  readonly review: TeamDraftReview
}

/** Response of one committed Lead version decision. */
export interface TeamDraftAcceptResult {
  /** Strict receipt of the decision event only, from the exact live writer checkpoint. */
  readonly confirmed: true
  readonly acceptance: TeamDraftAcceptance
}

/** Input for submitting one new draft version as the current task owner. */
export interface SubmitTeamDraftRequest {
  readonly taskId: TeamTaskId
  readonly expectedTaskRevision: number
  /** Expected current draft revision; 0 submits the first version. */
  readonly expectedDraftRevision: number
  /** Bounded snapshot text with the exact inputs, result, and evidence. */
  readonly snapshot: string
}

/** Input for assigning or replacing the reviewer of one draft version. */
export interface AssignTeamDraftReviewerRequest {
  readonly taskId: TeamTaskId
  readonly expectedTaskRevision: number
  readonly expectedDraftRevision: number
  /** Expected current assignment revision; 0 assigns the first reviewer. */
  readonly expectedAssignmentRevision: number
  /** Live root or continuable descendant of the same tree; must differ from the author. */
  readonly reviewer: SessionId
}

/** Input for one preliminary review by the assigned reviewer. */
export interface ReviewTeamDraftRequest {
  readonly taskId: TeamTaskId
  readonly expectedTaskRevision: number
  readonly expectedDraftRevision: number
  readonly expectedAssignmentRevision: number
  /** Bounded conclusion text. */
  readonly verdict: string
  /** Unresolved blocking findings; omit or leave empty to keep `accept` available. */
  readonly blocking?: string[]
}

/** Input for one Lead version decision over one exact draft combination. */
export interface AcceptTeamDraftRequest {
  /** Limits reported by the Lead, not a substitute for resolving blocking findings. */
  readonly limitations?: string
  /** Lead's account of user decisions. Never grants authority. */
  readonly userDecisions?: string
  readonly taskId: TeamTaskId
  readonly expectedTaskRevision: number
  readonly expectedDraftRevision: number
  /** Assignment revision whose review the decision answers. */
  readonly expectedAssignmentRevision: number
  /** Recorded disposition for the bound combination. */
  readonly decision: 'accept' | 'rework'
  /** Bounded decision text. */
  readonly summary: string
}

/** Source recorded by a target Session for one historical Team mailbox delivery. */
export interface TeamMessageSource {
  readonly kind: 'team-message'
  readonly teamId: TeamId
  readonly messageId: TeamMessageId
  readonly senderId: SessionId
  readonly senderName: string
}

/**
 * Durable attribution of one coordinator-side reconstruction of a user relay
 * intent. Deliberately not the plain `user` source: the coordinator's
 * transcript carries the user text as an account of a relay toward a member,
 * never as a direct coordinator turn.
 */
export interface TeamUserIntentMessageSource {
  readonly kind: 'team-user-intent'
  /** A one-off account shown without expanding the row (`notice` context form). */
  readonly form: 'notice'
  /** One-line account of the relayed intent. */
  readonly summary: string
  /** The fact's host-minted operation identity. */
  readonly operationId: TeamOperationId
  /** Session id of the addressed Team member. */
  readonly childId: SessionId
}

declare module '@ocean/ocean-llm' {
  interface MessageSourceMap {
    'team-message': TeamMessageSource
    'team-user-intent': TeamUserIntentMessageSource
  }
}

/** Input for relaying one user message to a Team member. */
export interface SendTeamUserMessageRequest {
  /** Session id of the addressed Team member. */
  readonly childId: SessionId
  /** Bounded user text carried to the member. */
  readonly text: string
  /** Inbox destination at the member. */
  readonly delivery: SubagentDelivery
  /**
   * Operation identity of an earlier attempt whose outcome was unknown;
   * absent to mint a new one. A repeat must repeat the exact member and text.
   */
  readonly operationId?: TeamOperationId
}

/** Outcome of the delivery step of one user relay. */
export type TeamUserMessageDelivery =
  | { readonly kind: 'accepted'; readonly messageId: MessageId }
  | {
    readonly kind: 'refused'
    /**
     * Why the member refused the delivery. The intent fact stays pending in
     * the Lead journal either way; a repeat reuses the same operation id.
     */
    readonly reason: 'unavailable' | 'unauthorized'
  }

/** Result of one relayed user message operation. */
export interface TeamUserMessageResult {
  /** Host-minted operation identity; a repeat of the operation repeats it. */
  readonly operationId: TeamOperationId
  readonly delivery: TeamUserMessageDelivery
}

/** Team-service defaults and deployment limits. */
export interface Config {
  /** Enable new roots without a saved selection before their first step; defaults to false. Resumes retain saved mode. */
  readonly defaultEnabled?: boolean
  /** Maximum non-deleted tasks retained by one Team. */
  readonly maxTasks?: number
  /** Deadline in milliseconds for preparing a writer checkout. */
  readonly gitTimeoutMs?: number
  /** Process termination grace period in milliseconds for Git. */
  readonly gitGraceMs?: number
}

/** Input for creating one shared task. */
export interface CreateTeamTaskRequest {
  readonly subject: string
  readonly description: string
  readonly blockedBy?: readonly TeamTaskId[]
  readonly writeScopes?: readonly string[]
}

/** Supported task mutation actions. */
export type TeamTaskAction =
  | 'claim'
  | 'release'
  | 'edit'
  | 'set_dependencies'
  | 'complete'
  | 'reopen'
  | 'reassign'
  | 'delete'

/** Compare-and-set mutation of one shared task. */
export interface UpdateTeamTaskRequest {
  readonly taskId: TeamTaskId
  readonly expectedRevision: number
  readonly action: TeamTaskAction
  readonly priority?: TeamPriority
  readonly subject?: string
  readonly description?: string
  readonly blockedBy?: readonly TeamTaskId[]
  readonly writeScopes?: readonly string[]
  readonly owner?: SessionId
}

/** Input for setting or clearing the Team-level pause. */
export interface SetTeamPauseRequest {
  /** Whether the Team refuses new subagent spawn assignments. */
  readonly paused: boolean
  /** Bounded intention note; replaces the stored note of the latest pause fact. */
  readonly note?: string
}

/** Committed Team pause state after one pause change. */
export interface TeamPauseResult {
  readonly paused: boolean
  /** Latest bounded intention note; absent when the stored pause fact carries none. */
  readonly note?: string
}

declare module '@ocean/ocean-session/types' {
  interface SessionEventMap {
    /** User-selected Team mode; child Agents use the selection of their runtime root. */
    'team/mode': { enabled: boolean }
    /**
     * Coordinator's durable Team-level pause of the root Session area: while
     * paused, new subagent spawn assignments are refused. Required on read;
     * a reader that skips it would admit spawn assignments on a paused Team.
     */
    'team/pause': { version: 1; paused: boolean; note?: string }
    /** Required on read to prevent waking stopped descendants before explicit resume. */
    'team/stop': { version: 1; phase: 'stopping' | 'stopped' }
    /** Historical teammate lifecycle value; new teammates are continuable entries in the Lead's subagent catalog. */
    'team/member': { version: 2; teamId: TeamId; member: TeamMemberSnapshot }
    /** Whole shared-task value, stored only in the Team Lead Session. */
    'team/task': { version: 2; teamId: TeamId; task: TeamTaskSnapshot }
    /** Required on read so a retired writer cannot regain access on resume. */
    'team/handoff': { version: 1; teamId: TeamId; handoff: TeamHandoff }
    /** Verified Git checkout for a writer assignment. Required for safe recovery of write ownership. */
    'team/worktree': { version: 1; teamId: TeamId; worktree: TeamWorktree }
    /** Required on read to avoid repeating a previously dispatched publication or merge. */
    'team/pull': { version: 1; teamId: TeamId; pull: TeamPullRecord }
    /** Required binding between a reader Session and its detached commit. */
    'team/review-checkout': { version: 1; teamId: TeamId; checkout: TeamReviewCheckout }
    /**
     * One result-draft fact of the Team Lead Session: a submitted snapshot, a
     * reviewer assignment, a preliminary review, or the Lead's version
     * decision. Required on read; readers that skip it would rebuild the draft
     * chain incorrectly.
     */
    'team/draft': { version: 1; teamId: TeamId; fact: TeamDraftFact }
    /**
     * One user relay intent of the Team Lead Session: the durable origin of a
     * message the user sent to a Team member from the Lead's team context.
     * Required on read; a reader that skips it would lose the relay's durable
     * origin and the coordinator's reconstruction of the user text.
     */
    'team/user-intent': { version: 1; teamId: TeamId; intent: TeamUserIntentSnapshot }
    /**
     * One complete plan of the Team Lead Session: the human request it answers
     * and every task it creates. Required on read; a reader that skips it
     * would lose the plan tasks.
     */
    'team/plan': { version: 1; teamId: TeamId; plan: Omit<TeamPlanRecord, 'taskIds'>; tasks: readonly TeamTaskSnapshot[] }
    /** Historical mailbox enqueue; new sends use the target Agent inbox. */
    'team/message/queued': { version: 2; teamId: TeamId; message: TeamMessageSnapshot }
    /** Historical acknowledgement that the target Session recorded a queued message. */
    'team/message/delivered': {
      version: 2
      teamId: TeamId
      messageId: TeamMessageId
      targetId: SessionId
    }
  }
}
