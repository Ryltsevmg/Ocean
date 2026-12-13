# Agent Teams

[English](agent-team.md) | 中文

共享任务板、模型工具和 host 适配器共享的类型。本页记录 [`packages/team/agent-team/src/types.ts`](../../packages/team/agent-team/src/types.ts) 中的持久化和客户端可见形式。

## 身份与历史名册

`TeamId` 品牌化根 `SessionId`；`TeamTaskId` 使用 `task-<n>`。`TeamMessageId` 和名册记录为历史解码保留。subagent 运行时解析树，并发现任意深度的有效任务所有者；历史名册条目不授予权限。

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

历史记录保留其记录的 `provisioning`、`active` 或 `failed` 阶段。当前轮次活动属于普通 subagent 发现和 Session 状态，与任务完成相互独立。

## 消息与历史 mailbox

成员交换普通 [subagent 消息](subagent.zh.md)，保留真实发送方 Session id。任务变更不会结束收件箱等待、添加收件箱消息或启动空闲 agent。需要 agent 处理任务更新时，发送明确消息。下列历史邮箱类型保持可读；Team 绝不投递其待处理记录。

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

历史 `team-message` source 保留旧消息 id 与发送者归属；客户端用它们展示消息标题和图标。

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

## 共享任务 DAG

每条 task event 都存储完整快照。`revision` 是 compare-and-set 值，每次变更递增 1。`blockedBy` edge 必须指向未删除任务，并维持无环图。`writeScopes` 是规范化的提示性路径前缀，不是锁。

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

`pending` 表示未开始或已释放，`in_progress` 携带负责人，`completed` 满足依赖，`deleted` 是保留的墓碑记录。视图提供 `ownerId`、就绪性和写入范围重叠提示，不改变持久快照。

`team_task_create` 与 `team_task_update` 通过 `createTaskForTool` 和 `updateTaskForTool` 传入调用自有的回执。journal 在追加 revision 之前立即标记它，并在 flush 未确认时记录确切的失败；executor 保留该失败的可操作信息，并报告其他无法确认的结果。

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
## 计划

`publishPlan` 在 Lead 日志中以必需的 `team/plan` v1 事件记录一项完整计划。`sourceMessageId` 指向 Lead 自身最近一条空白归一化后与 `request` 相同的人类 `user/message`；否则服务拒绝并报告 `TEAM_PLAN_REQUEST_UNMATCHED`。同一消息的重复返回已记录的计划；新消息与某个未完成计划的文本相同时需要 `repeat`。服务在追加前校验每个步骤和完整依赖图，因此被拒绝的计划不创建任何任务。任务视图携带 `planId`，客户端投影列出计划及其任务和已完成数量。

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

## 结果草稿

任务负责人通过 `team_draft_submit` 提交输入、结果与证据的不可变受限快照；快照绑定确切的 task revision 与前一个 draft revision，`snapshot` 不超过 16384 个 UTF-16 码元。每次提交追加一条 `team/draft` fact，并只通过确切存活根 Session 的严格 writer checkpoint 确认该事件；只有该 checkpoint 让变更响应携带 `confirmed: true`，未确认的事件在追加之后报告 `TEAM_DRAFT_PERSISTENCE_UNCONFIRMED`。

只有 Lead 通过 `team_draft_assign_reviewer` 指派或替换独立评审人；评审人必须是同一树中的存活成员，且不能是草稿作者。指派绑定记录的 task revision、draft revision 和 assignment revision。只有被指派的评审人通过 `team_draft_review` 记录初步评审，绑定同样三个 revision，并可携带未解决的阻塞发现；指派之后的任何 task revision 或指派变更都会使其失效，Lead 需要为新的组合重新指派——可以是同一名成员。

只有 Lead 通过 `team_draft_accept` 记录版本决定；决定绑定确切的 task revision、draft revision 和 assignment revision，`accept` 要求该组合的评审不携带未解决的阻塞发现，`rework` 在任何发现下都可用。之后的任何 task 或 draft revision 变更都会使决定成为历史：`team_draft_get` 以 `stale: true` 报告被取代的决定，新组合需要新的指派、评审和决定。决定从不完成任务，也不执行外部动作。

`team_draft_get` 返回权威事实与失效标记。读取从不确认链条：`confirmed` 保持 false，即使更早的变更响应携带过严格回执，因为 readback 和 flush 都不是回执。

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

<a id="team-pause"></a>

## Team 暂停

根会话以必需的 `team/pause` v1 事实 `{ version: 1; paused: boolean; note?: string }` 记录 Team 级暂停；可选的意图备注不超过 16384 个 UTF-16 代码单元。`setPaused`（以及 `team_pause` 工具背后的受保护 `setPausedForTool`）仅限根调用，在任务队列之外执行，并且独立于启停选择工作：看板关闭时暂停依然生效，重新启用看板不会清除它。重复写入与已存值完全相同的选择只做 flush，不产生重复事件；无法确认持久化时返回 `TEAM_PAUSE_PERSISTENCE_UNCONFIRMED`，而已追加的值此时已经生效——诚实级别与 `setEnabled` 相同，不使用也不承诺严格 checkpoint。

暂停只拦截新的 spawn 指派：准入守卫在启动子代理前读取 `isPaused`，teamwork 协调者的 `teamwork_spawn` 守卫是其中一个消费者；已在运行的子代理继续完成，任务变更从不检查暂停。事实在 append 时即生效，早于持久化结果。分支（fork）会过滤继承前缀中的暂停事实，因此 fork 以未暂停状态启动；没有暂停事实的区域读取为 false。

## 用户转发

`sendUserMessage` 把一条用户消息从 Lead 的团队上下文转发给一名可继续成员。该调用仅限根、仅限启用模式，文本不超过 16384 个 UTF-16 代码单元，拒绝以 Lead 自身为目标，并按与任务指派相同的持久树解析目标。转发的持久源头是必需的 `team/user-intent` v1 事实 `{ version: 1; teamId: TeamId; intent: { operationId, childId, childName?, text } }`：`operationId` 由宿主铸造，`childName` 是发送时捕获的成员路径，事实的严格写入 checkpoint 先确认事实，投递才会开始——无法确认的追加报告 `TEAM_USER_INTENT_PERSISTENCE_UNCONFIRMED`，且不做任何投递。投递不属于事实的事务：它返回 `{ kind: 'accepted', messageId }` 或 `{ kind: 'refused', reason }`，投递被拒时事实保持 pending。同一 `operationId` 的重复必须重复完全相同的成员与文本，否则报告 `TEAM_OPERATION_MISMATCH`；匹配的重复跳过追加，只重驱投递。

成员收到文本时，它是成员自己的用户输入，来源为 `{ kind: 'user'; operationId }`；对同一操作的重复，成员以它已产生的消息作答——仍在两个收件箱之一或已进入对话——因此重驱在重启之后依然幂等。Lead 在自己的下一步把每个还没有对话标记的 intent 重建为携带下方 typed 来源的 `user/message`，loop 像任何步骤输入一样持久化它，fold 从同一事件把该操作标记为已物化，因此重建恰好发生一次并跨重启成立。fork 会过滤继承前缀中的转发事实与标记。重建不是普通用户轮次：它不进入 `inputMessageIds`，空闲的 Lead 不会被唤醒。本切片只转发文本；在存在附件授权决策之前，非文本内容以 typed 错误拒绝。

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

<a id="web-projection"></a>

## Web 投影

`agentTeam.enabled` 提供根 Session 保存的选择。新 Session 默认为 false；`team/mode` 记录显式选择。历史任务在显式选择前视为开启。仅根可调用 `setEnabled`；后代共享该模式。Web 菜单通过 `remote.agentTeams.setEnabled` 调用同一方法，Gateway 将根 Session id 解析为其存活 Agent。模式写入先立即生效，再等待刷盘。工具在步骤准备时确定可用性；提示词提供方在求值时读取选择。任务修改在排队操作开始时检查当前模式；已获准的修改可继续完成。模式变更不会结束收件箱等待。刷盘失败时已追加的选择仍然生效；重试相同选择会再次刷盘，不重复追加事件。

根 Session 通过 `SessionProjectionMap.agentTeam` 发布未删除任务视图。`failure` 在最后有效状态旁报告被拒绝的持久化任务或模式记录。历史名册与邮箱记录不参与投影。视图以 Session id 标识每个负责人；任务面板和任务工具显示负责人的 agent 名称，负责人没有名称时显示其 Session id。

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

## 回放

`agentTeam` 投影重放任务、草稿、暂停、模式与转发记录；任务、草稿与转发记录按 `TeamId` 选择，而模式与暂停选择属于 Session 自身。subagent 发现负责当前树成员关系，不将继承目录作为权限来源。Session 事件的 `seq` 和 `time` 负责排序和时间。已提交的持久化代次保持不变。[包 README](../../packages/team/agent-team/README.zh.md)定义任务操作和限制。

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.zh.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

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

Types: [Agent](core.zh.md) · [SessionId](core.zh.md) · [SubagentActivation](subagent.zh.md) · [SubagentActivationSpec](subagent.zh.md)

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

Types: [Agent](core.zh.md)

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

Types: [Agent](core.zh.md) · [SessionId](core.zh.md) · [SubagentActivation](subagent.zh.md) · [SubagentActivationSpec](subagent.zh.md)

Source: [`packages/team/agent-team/src/index.ts`](../../packages/team/agent-team/src/index.ts)
<!-- END GENERATED cordis-surface -->
