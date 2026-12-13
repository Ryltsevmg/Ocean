# Agent Teams

English | [中文](agent-team.zh.md)

Types shared by the shared task board, model tools, and host adapters. This page records durable and client-visible forms from [`packages/team/agent-team/src/types.ts`](../../packages/team/agent-team/src/types.ts).

## Identity and historical roster

`TeamId` brands the root `SessionId`; `TeamTaskId` uses `task-<n>`. `TeamMessageId` and roster records remain for historical decoding. The subagent runtime resolves the tree and discovers eligible task owners at arbitrary depth; historical roster entries grant no authority.

```ts type-equiv
/** Historical roster value written by earlier Team builds on every teammate lifecycle change. */
interface TeamMemberSnapshot {
  readonly id: SessionId
  readonly name: string
  readonly description: string
  readonly provider: string
  readonly context: 'fresh' | 'fork'
  readonly phase: TeamMemberPhase
  readonly error?: string
}
```

Historical records retain their recorded `provisioning`, `active`, or `failed` phase. Current turn activity belongs to ordinary subagent discovery and Session status, independently of task completion.

## Messages and historical mailbox

Members exchange ordinary [subagent messages](subagent.md), retaining the real sender Session id. Task changes do not end inbox waits, add inbox messages, or start idle agents. Send an explicit message when an agent needs to act on a task update. The following historical mailbox types remain readable; Team never delivers their pending records.

```ts type-equiv
/** One peer message recorded by the historical Team mailbox. */
interface TeamMessageSnapshot {
  readonly id: TeamMessageId
  readonly senderId: SessionId
  readonly senderName: string
  readonly targetId: SessionId
  readonly content: ContentBlock[]
}
```

Historical `team-message` sources retain the old message id and sender attribution; the client uses them for the message title and icon.

```ts type-equiv
/** Source recorded by a target Session for one historical Team mailbox delivery. */
interface TeamMessageSource {
  readonly kind: 'team-message'
  readonly teamId: TeamId
  readonly messageId: TeamMessageId
  readonly senderId: SessionId
  readonly senderName: string
}
```

## Shared task DAG

Every task event stores a complete snapshot. `revision` is the compare-and-set value and increments by one per mutation. `blockedBy` edges must name non-deleted tasks and keep the graph acyclic. `writeScopes` are normalized advisory path prefixes rather than locks.

```ts type-equiv
/** Whole durable task snapshot; every mutation increments {@link revision}. */
interface TeamTaskSnapshot {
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
```

`pending` is unstarted or released, `in_progress` carries an owner, `completed` satisfies blockers, and `deleted` is a retained tombstone. Views expose `ownerId`, readiness, and advisory write-scope overlap without changing the durable snapshot.

`team_task_create` and `team_task_update` pass an invocation-owned receipt through `createTaskForTool` and `updateTaskForTool`. The journal marks it immediately before appending the revision and records the exact failure of an unconfirmed flush; the executor keeps that failure actionable and reports any other outcome it cannot confirm.

```ts type-equiv
/** Invocation-owned receipt for a tool mutation. */
interface TeamEffectReceipt {
  /** Mark the operation immediately before the append. */
  begin(): void
  /** Record the exact error returned by a failed flush. */
  recordUnconfirmed(error: Error): boolean
}
```

<a id="plans"></a>
## Plans

`publishPlan` records one complete plan as the required `team/plan` v1 event in the Lead log. `sourceMessageId` names the latest own human `user/message` whose whitespace-normalized text equals `request`; otherwise the service refuses `TEAM_PLAN_REQUEST_UNMATCHED`. A repeat for the same message returns the recorded plan, and a new message with the text of an unfinished plan needs `repeat`. The service validates every step and the complete dependency graph before the append, so a refused plan creates no task. Task views carry `planId`, and the client projection lists plans with their tasks and completed count.

```ts type-equiv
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
```

<a id="result-drafts"></a>

## Result drafts

The task owner submits an immutable bounded snapshot of the exact inputs, result, and evidence through `team_draft_submit`; the snapshot binds to the exact task revision and previous draft revision, and `snapshot` stays within 16384 UTF-16 code units. Each submission appends a `team/draft` fact and confirms only that event through the strict writer checkpoint of the exact live root Session; the mutation response carries `confirmed: true` only from that checkpoint, and an unconfirmed event reports `TEAM_DRAFT_PERSISTENCE_UNCONFIRMED` after the append.

Only the Lead assigns or replaces the independent reviewer through `team_draft_assign_reviewer`; the reviewer must be a live member of the same tree and must differ from the draft author. The assignment binds to the recorded task revision, draft revision, and assignment revision. Only the assigned reviewer records a preliminary review through `team_draft_review`, bound to the same three revisions and carrying optional unresolved blocking findings; any task revision or assignment change made after the assignment makes it stale, and the Lead assigns again — possibly the same member — for the new combination.

Only the Lead records the version decision through `team_draft_accept`; the decision binds to the exact task revision, draft revision, and assignment revision, `accept` requires that combination's review to carry no unresolved blocking findings, and `rework` stays available with any findings. Any task or draft revision change afterwards makes the decision historical: `team_draft_get` reports the superseded decision with `stale: true`, and the new combination needs a fresh assignment, review, and decision. The decision never completes the task and never performs external actions.

`team_draft_get` returns the authoritative facts with staleness marks. Reading never confirms the chain: `confirmed` stays false even when earlier mutation responses carried strict receipts, because neither readback nor flush is a receipt.

```ts type-equiv
/**
 * Immutable bounded snapshot of one task result, submitted by the current task
 * owner. `snapshot` carries the exact inputs, result, and evidence; its text is
 * never truncated or rewritten.
 */
interface TeamDraftSnapshot {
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
```

```ts type-equiv
/** Coordinator's durable reviewer assignment for one exact draft revision. */
interface TeamDraftAssignment {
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
```

```ts type-equiv
/**
 * Preliminary independent review bound to one exact draft revision and
 * assignment. It never carries a final acceptance verdict.
 */
interface TeamDraftReview {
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
```

```ts type-equiv
/**
 * Coordinator's durable version decision for one exact draft combination. The
 * decision answers the review bound to the same task revision, draft revision,
 * and assignment revision; a later task or draft revision makes it a
 * historical record that no longer applies to the new version. It never
 * completes the task and never performs external actions.
 */
interface TeamDraftAcceptance {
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
```

```ts type-equiv
/** One committed `team/draft` fact. */
type TeamDraftFact =
  | { readonly kind: 'submit'; readonly draft: TeamDraftSnapshot }
  | { readonly kind: 'assign'; readonly assignment: TeamDraftAssignment }
  | { readonly kind: 'review'; readonly review: TeamDraftReview }
  | { readonly kind: 'accept'; readonly acceptance: TeamDraftAcceptance }
```

```ts type-equiv
/** Current durable draft facts for one task; superseded values stay in the journal. */
interface TeamDraftFacts {
  readonly taskId: TeamTaskId
  readonly draft?: TeamDraftSnapshot
  readonly assignment?: TeamDraftAssignment
  readonly review?: TeamDraftReview
  readonly acceptance?: TeamDraftAcceptance
}
```

<a id="web-projection"></a>

<a id="team-pause"></a>

## Team pause

The root records the Team-level pause as the required `team/pause` v1 fact `{ version: 1; paused: boolean; note?: string }`; the optional intention note stays within 16384 UTF-16 code units. `setPaused` — or the protected `setPausedForTool` behind the `team_pause` tool — is root-only, runs outside the task queue, and works independently of the enabled selection: the pause holds while the board is off, and enabling the board never clears it. A repeat of the exact stored value flushes without a duplicate event; an unconfirmed flush reports `TEAM_PAUSE_PERSISTENCE_UNCONFIRMED` while the appended value already acts, with the same honesty level as `setEnabled` — no strict checkpoint is used or promised.

The pause gates only new spawn assignments: an admission guard reads `isPaused` before starting a child, the teamwork coordinator's `teamwork_spawn` guard is one consumer, running children finish, and task mutations never consult the pause. The fact acts on append, before persistence resolves. Forks filter pause facts inside the inherited prefix, so a fork starts unpaused; an area without a pause fact reads false.

## User relay

`sendUserMessage` relays one user message from the Lead's team context to one continuable member. The root-only, enabled-mode-only call bounds the text at 16384 UTF-16 code units, refuses the Lead itself as the target, and resolves the target through the same durable tree as task assignment. The relay's durable origin is the required `team/user-intent` v1 fact `{ version: 1; teamId: TeamId; intent: { operationId, childId, childName?, text } }`: `operationId` is host-minted, `childName` is the member path captured at send, and the fact's strict writer checkpoint confirms it before any delivery starts — an unconfirmed append reports `TEAM_USER_INTENT_PERSISTENCE_UNCONFIRMED` and delivers nothing. Delivery is not part of the fact's transaction: it returns `{ kind: 'accepted', messageId }` or `{ kind: 'refused', reason }`, and a refusal keeps the fact pending. A repeat of the same `operationId` must repeat the exact member and text or reports `TEAM_OPERATION_MISMATCH`; a matching repeat skips the append and re-drives only the delivery.

The member receives the text as its own user input with source `{ kind: 'user'; operationId }`, and answers a repeat of the operation with the message it already produced — pending in either inbox or consumed into the conversation — so re-drives stay idempotent across restarts. The Lead reconstructs each intent without a conversation marker at its next step as a `user/message` carrying the typed source below, the loop persists it like any step input, and the fold marks the operation materialized from that same event, so reconstruction happens exactly once and survives restarts. Forks filter relay facts and markers inside the inherited prefix. The reconstruction is not a plain user turn: it carries no `inputMessageIds` membership, and an idle Lead is not woken. This slice relays text only; non-text content is refused with a typed error until an attachment-authorization decision exists.

```ts type-equiv
/**
 * Durable attribution of one coordinator-side reconstruction of a user relay
 * intent. Deliberately not the plain `user` source: the coordinator's
 * transcript carries the user text as an account of a relay toward a member,
 * never as a direct coordinator turn.
 */
interface TeamUserIntentMessageSource {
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
```

## Web projection

`agentTeam.enabled` exposes the root Session’s saved selection. New Sessions default to false; `team/mode` records explicit selections. Historical tasks imply enabled until an explicit selection. Only the root can call `setEnabled`; descendants share that mode. The Web menu calls the same method through `remote.agentTeams.setEnabled`, with the root Session id resolved to its live Agent by the Gateway. `remote.agentTeams.setPaused`, `updateTask`, and `getDraft` carry the Web pause toggle, board edits, and draft reads the same way; `getDraft` is a read and appends nothing. Mode writes take effect before awaiting persistence. Tools resolve availability at step preparation; prompt providers read the selection when evaluated. Task mutations check the current mode when their queued operation starts; admitted mutations may finish. Mode changes do not end inbox waits. A failed flush leaves the appended selection active; retrying the same selection flushes it without a duplicate event.

The root Session publishes non-deleted task views through `SessionProjectionMap.agentTeam`. The wire view repeats the latest pause value and note so the Web status strip reads the team-level pause from the same projection; the fields are absent until a `team/pause` fact applies to this area, and the derived view changes without a checkpoint change. `failure` reports a rejected persisted task or mode record beside the last valid state. Historical roster and mailbox records are not projected. Views identify every owner by its Session id; the task panel and task tools display the owner's agent name, or the Session id when the owner has no name.

```ts type-equiv
/** Runtime-enriched task view returned to tools and hosts. */
interface TeamTaskView {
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
}
```

```ts type-equiv
/**
 * Durable Team state published to browser clients through the Lead Session's
 * `agentTeam` projection. `failure` names the first rejected persisted Team
 * record; tasks then stay at the last valid state. `paused`/`note` repeat the
 * fold's latest `team/pause` value and stay absent until a pause fact applies
 * to this area.
 */
interface TeamProjection {
  /** Completion event of the latest reviewed Team goal. Full evidence stays on the Host. */
  readonly reportSeq?: number
  /** Latest draft event sequence. Refresh an open card even when its task revision is unchanged. */
  readonly draftSeq?: number
  readonly enabled: boolean
  readonly tasks: TeamTaskView[]
  readonly stopPhase?: 'stopping' | 'stopped'
  readonly paused?: boolean
  readonly note?: string
  readonly failure?: string
}
```

## Replay

The `agentTeam` projection replays task, draft, pause, mode, and relay records; task, draft, and relay records are selected by `TeamId`, while mode and pause selections belong to the Session itself. Subagent discovery owns current tree membership and ignores inherited catalog authority. Session event `seq` and `time` own ordering and timing. Committed durable generations are preserved. The [package README](../../packages/team/agent-team/README.md) defines task operations and limits.

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxagentteams--teamservice"></a>

### `ctx.agentTeams` — `TeamService`

Agent Teams service backed by the exact live Lead Session log.

```ts cordis-catalog
/**
 * Read the latest accepted Team goal even after the board has been disabled.
 * @param agent - Lead owning the journal.
 * @returns completion evidence, absent before the first accepted Team goal.
 */
@Remote getGoalReport(agent: Agent): TeamGoalReport | undefined

/**
 * Inspect recorded work without waking descendants, moving Git refs or contacting GitHub.
 * @param agent - Live Lead of this board.
 * @param signal - Cancellation while reading sessions and checking worktrees.
 * @returns Owner and task observations for the selected team.
 */
@Remote async getRecovery(agent: Agent, signal?: AbortSignal): Promise<TeamRecovery>

/**
 * Read recorded work across the Lead and reachable nested agents without resuming them.
 * @param agent - live root authorizing this Team read.
 * @param signal - cancellation while enumerating and preparing member Sessions.
 * @returns totals and member rows, with gaps for unavailable or external histories.
 */
@Remote async getUsage(agent: Agent, signal?: AbortSignal): Promise<TeamUsageSummary>

/**
 * Read the Team selection shared by the caller's subagent tree.
 * @param caller - exact live root or descendant.
 * @returns whether Team tools and guidance are enabled.
 */
isEnabled(caller: Agent): boolean

/**
 * Apply the coordinator preset's initial choice only to a fresh root.
 * @param agent - newly created or explicitly recomposed Agent.
 * @param signal - cancellation before appending the selection.
 * @returns fulfillment once the selection has a participating writer.
 */
async initializeBoard(agent: Agent, signal?: AbortSignal): Promise<void>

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
@Remote async setEnabled(agent: Agent, enabled: boolean, signal?: AbortSignal): Promise<void>

/**
 * Read whether the caller's Team refuses new spawn assignments.
 * @param caller - exact live root or descendant.
 * @returns whether the Team-level pause is set; an area without a pause fact reads false.
 */
isPaused(caller: Agent): boolean

/**
 * Stop the active Lead and its managed descendants. Resume explicitly with setPaused.
 * @param agent - exact live Lead whose user requested shutdown.
 * @param signal - cancellation before accepting the stop.
 * @throws TEAM_STOP_UNCONFIRMED when shutdown or persistence could not be verified.
 */
@Remote async stopTeam(agent: Agent, signal?: AbortSignal): Promise<void>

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
@Remote async setPaused(agent: Agent, request: SetTeamPauseRequest, signal?: AbortSignal): Promise<TeamPauseResult>

/** Set or clear the Team-level pause on behalf of a protected tool invocation.
 * @param agent - exact live Team member.
 * @param request - the pause selection and an optional bounded intention note.
 * @param signal - invocation cancellation.
 * @param receipt - invocation-owned effect receipt.
 * @returns the committed pause value and its latest note.
 */
async setPausedForTool(agent: Agent, request: SetTeamPauseRequest, signal: AbortSignal, receipt: TeamEffectReceipt): Promise<TeamPauseResult>

/**
 * Create one unowned pending task in the Team Lead log.
 * @param caller - exact live Team member creating the task.
 * @param request - task text, blockers, and advisory write scopes.
 * @param signal - cancellation before the task event is appended; omitted means no cancellation.
 * @returns the revision-one task view.
 * @throws TEAM_TASK_PERSISTENCE_UNCONFIRMED when the task is visible but durability is unknown; read it before retrying.
 */
async createTask(caller: Agent, request: CreateTeamTaskRequest, signal?: AbortSignal): Promise<TeamTaskView>

/**
 * Queue one user instruction without starting a turn or assigning an owner.
 * @param agent - Live coordinator.
 * @param request - Goal, criterion, priority and retry identity.
 * @param signal - Cancellation before the task is recorded.
 * @returns Latest task view after confirming the original creation.
 */
@Remote async enqueueTask(agent: Agent, request: EnqueueTeamTaskRequest, signal?: AbortSignal): Promise<TeamTaskView>

/** Create a task on behalf of a protected tool invocation.
 * @param caller - exact live Team member.
 * @param request - task fields.
 * @param signal - invocation cancellation.
 * @param receipt - invocation-owned effect receipt.
 * @returns the revision-one task view.
 */
async createTaskForTool(caller: Agent, request: CreateTeamTaskRequest, signal: AbortSignal, receipt: TeamEffectReceipt): Promise<TeamTaskView>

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
async startTask( spec: SubagentActivationSpec, taskId: TeamTaskId, expectedRevision: number, writer?: boolean, replaceWriter?: boolean, ): Promise<SubagentActivation>

/**
 * Verify an unconfirmed writer commit without retrying any Git mutation.
 * @param agent - Live Lead of the selected task.
 * @param taskId - Task whose pending commit is visible to the owner.
 * @param expectedRevision - Revision shown in the board.
 * @param signal - Cancellation before recording verification.
 */
@Remote async reconcileCommit(agent: Agent, taskId: TeamTaskId, expectedRevision: number, signal?: AbortSignal): Promise<void>

/**
 * Stop the current writer and descendants while retaining the task and checkout.
 * @param agent - live Lead whose user confirmed shutdown.
 * @param taskId - task selected in the board.
 * @param expectedRevision - revision shown at confirmation.
 * @param signal - cancellation before recording intent.
 */
@Remote async stopWriter(agent: Agent, taskId: TeamTaskId, expectedRevision: number, signal?: AbortSignal): Promise<void>

/**
 * Apply an owner-only GitHub command. No device scope or model tool grants this operation.
 * @param agent - live Lead of the completed task.
 * @param request - selected action, destination and exact reviewed commit.
 * @param signal - cancellation before or during the external action.
 * @returns the recorded intent or a fresh GitHub observation.
 */
@Remote async pullRequest(agent: Agent, request: TeamPullRequest, signal?: AbortSignal): Promise<TeamPullRecord>

/**
 * Commit selected files for the current writer at its observed revision.
 * @param caller - exact live writer Session.
 * @param request - task, expected commit, paths and message.
 * @param signal - cancellation during Git preparation.
 * @param receipt - invocation receipt when called by the writer tool.
 * @returns the next task revision with its verified commit.
 */
async commitTask( caller: Agent, request: CommitTeamTaskRequest, signal: AbortSignal, receipt?: TeamEffectReceipt, ): Promise<TeamTaskView>

/**
 * Replace a writer or assign a fresh independent reviewer from the owner's task card.
 * @param agent - live coordinator.
 * @param request - task and observed checkout, draft and assignment revisions.
 * @param signal - cancellation before specialist publication.
 * @returns the specialist Session after initial inbox admission.
 */
@Remote async launchSpecialist(agent: Agent, request: TeamSpecialistRequest, signal?: AbortSignal): Promise<SessionId>

/**
 * Inspect a detached checkout without claiming the author's task.
 * @param spec - local activation requested by the Lead.
 * @param taskId - task with the recorded writer checkout.
 * @param expectedSha - complete commit ID selected for review.
 * @returns a read-only activation pinned to the requested commit.
 */
async startReview(spec: SubagentActivationSpec, taskId: TeamTaskId, expectedSha: string): Promise<SubagentActivation>

/**
 * Return one task, including a deleted tombstone.
 * @param caller - exact live Team member reading the task.
 * @param id - Team-local task identity.
 * @returns the latest task value and derived readiness diagnostics.
 */
getTask(caller: Agent, id: TeamTaskId): TeamTaskView

/**
 * List current non-deleted tasks with waiting tasks in stable priority order.
 * @param caller - exact live Team member reading the board.
 * @returns detached current task views.
 */
listTasks(caller: Agent): TeamTaskView[]

/**
 * Compare-and-set one authorized task transition.
 * @param agent - exact live Team member authorizing the mutation.
 * @param request - task identity, expected revision, action, and action fields.
 * @param signal - cancellation before the task event is appended; omitted means no cancellation.
 * @returns the committed next task revision.
 * @throws TEAM_TASK_PERSISTENCE_UNCONFIRMED when the task is visible but durability is unknown; read it before retrying.
 */
@Remote async updateTask(agent: Agent, request: UpdateTeamTaskRequest, signal?: AbortSignal): Promise<TeamTaskView>

/** Update a task on behalf of a protected tool invocation.
 * @param caller - exact live Team member.
 * @param request - task transition and expected revision.
 * @param signal - invocation cancellation.
 * @param receipt - invocation-owned effect receipt.
 * @returns the updated task view.
 */
async updateTaskForTool(caller: Agent, request: UpdateTeamTaskRequest, signal: AbortSignal, receipt: TeamEffectReceipt): Promise<TeamTaskView>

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
async submitDraftForTool(caller: Agent, request: SubmitTeamDraftRequest, signal: AbortSignal, receipt: TeamEffectReceipt): Promise<TeamDraftSubmitResult>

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
async assignDraftReviewerForTool(caller: Agent, request: AssignTeamDraftReviewerRequest, signal: AbortSignal, receipt: TeamEffectReceipt): Promise<TeamDraftAssignResult>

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
async reviewDraftForTool(caller: Agent, request: ReviewTeamDraftRequest, signal: AbortSignal, receipt: TeamEffectReceipt): Promise<TeamDraftReviewResult>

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
async acceptDraftForTool(caller: Agent, request: AcceptTeamDraftRequest, signal: AbortSignal, receipt: TeamEffectReceipt): Promise<TeamDraftAcceptResult>

/**
 * Read the Lead's own task history, including superseded decisions after reopening.
 * @param agent - live Lead whose writer can confirm the journal offset.
 * @param taskId - task on this board.
 * @param signal - cancellation during observation.
 * @returns newest entries first and whether the writer confirms their journal prefix.
 */
@Remote async getTaskHistory(agent: Agent, taskId: TeamTaskId, signal?: AbortSignal): Promise<TeamTaskHistory>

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
@Remote getDraft(agent: Agent, taskId: TeamTaskId): TeamDraftView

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
@Remote async sendUserMessage(agent: Agent, request: SendTeamUserMessageRequest, signal?: AbortSignal): Promise<TeamUserMessageResult>
```

Types: [Agent](core.md) · [SessionId](core.md) · [SubagentActivation](subagent.md) · [SubagentActivationSpec](subagent.md)

Source: [`packages/team/agent-team/src/index.ts`](../../packages/team/agent-team/src/index.ts)

<a id="agent-team-events"></a>

### `agent-team/*` events

<a id="agent-teambudget--bail"></a>

#### `agent-team/budget` — bail

Read the supervising plugin’s live counters without reserving or charging usage.

```ts cordis-catalog
/**
 * Read the supervising plugin’s live counters without reserving or charging usage.
 * @param root - exact live root of the inspected team.
 * @returns the owning supervisor’s snapshot, or undefined for unrelated sessions.
 * @mode bail
 */
'agent-team/budget'(root: Agent): TeamRunBudget | undefined
```

Types: [Agent](core.md)

Source: [`packages/team/agent-team/src/index.ts`](../../packages/team/agent-team/src/index.ts)

<a id="agent-teamspecialist--bail"></a>

#### `agent-team/specialist` — bail

Resolve the coordinator's project-scoped delegation policy before an owner action.

```ts cordis-catalog
/**
 * Resolve the coordinator's project-scoped delegation policy before an owner action.
 * @param root - Exact coordinator requesting the specialist.
 * @param action - Role selected by the task card.
 * @returns An admission function from the active coordinator tool, if available.
 * @mode bail
 */
'agent-team/specialist'(root: Agent, action: TeamSpecialistRequest['action']): (( signal: AbortSignal, replacing: SessionId | undefined, start: (spec: SubagentActivationSpec) => Promise<SubagentActivation>, ) => Promise<SubagentActivation>) | undefined
```

Types: [Agent](core.md) · [SessionId](core.md) · [SubagentActivation](subagent.md) · [SubagentActivationSpec](subagent.md)

Source: [`packages/team/agent-team/src/index.ts`](../../packages/team/agent-team/src/index.ts)
<!-- END GENERATED cordis-surface -->
