/** Team state projected incrementally from committed Session events, with a durable-only client view. */

import { z } from 'zod'
import { brandString } from '@ocean/ocean-brand'
import type { SessionEvent, SessionEventMap, SessionId, SessionLogOffset } from '@ocean/ocean-session'
import type { ProjectionDefinition } from '@ocean/ocean-session-projection'
import type { MessageId } from '@ocean/ocean-llm/brand'
import type {
  TeamDraftAcceptance,
  TeamDraftAssignment,
  TeamDraftFact,
  TeamDraftFacts,
  TeamDraftReview,
  TeamDraftSnapshot,
  TeamId,
  TeamOperationId,
  TeamProjection,
  TeamGoalReport,
  TeamHandoff,
  TeamPlanRecord,
  TeamPlanView,
  TeamPullRecord,
  TeamTaskId,
  TeamTaskSnapshot,
  TeamTaskView,
  TeamUserIntentSnapshot,
  TeamReviewCheckout,
  TeamWorktree,
} from './types.ts'
import {
  TeamId as toTeamId,
  TeamOperationId as toTeamOperationId,
  TeamPlanId as toTeamPlanId,
  TeamTaskId as toTeamTaskId,
} from './types.ts'
import { assertTaskGraphCandidate } from './task-graph.ts'
import { evaluateTeamGoal } from './team-goal.ts'
import { projectPlanList, projectTaskList } from './task-view.ts'

const nonNegativeSafeInteger = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)
const positiveSafeInteger = nonNegativeSafeInteger.min(1)
const sessionIdSchema = z.string().min(1).transform(value => brandString<SessionId>(value))
const teamIdSchema = z.string().min(1).transform(value => toTeamId(value))
const numericTaskIdPattern = /^task-(\d+)$/u
const teamTaskIdSchema = z.string().min(1).refine((value) => {
  const match = numericTaskIdPattern.exec(value)
  return match === null || Number.isSafeInteger(Number(match[1]))
}, { message: 'numeric task id suffix must be a safe integer' }).transform(value => toTeamTaskId(value))
const prioritySchema = z.enum(['high', 'normal', 'low'])
const teamTaskSnapshotSchema = z.object({
  intakeId: z.string().min(1).max(128).transform(value => toTeamOperationId(value)).optional(),
  priority: prioritySchema.optional(),
  id: teamTaskIdSchema,
  revision: positiveSafeInteger,
  subject: z.string(),
  description: z.string(),
  status: z.enum(['pending', 'in_progress', 'completed', 'deleted']),
  ownerId: sessionIdSchema.optional(),
  ownerName: z.string().min(1).optional(),
  blockedBy: z.array(teamTaskIdSchema),
  writeScopes: z.array(z.string()),
}).strict().refine(task => task.ownerName === undefined || task.ownerId !== undefined, {
  message: 'task ownerName requires ownerId',
}) as z.ZodType<TeamTaskSnapshot>

const teamEventSelectorSchema = z.object({
  version: nonNegativeSafeInteger,
  teamId: teamIdSchema,
}).loose()

const teamTaskEventSchema = z.object({
  version: z.literal(2),
  teamId: teamIdSchema,
  task: teamTaskSnapshotSchema,
}).strict() as z.ZodType<SessionEventMap['team/task']>

const numericPlanIdPattern = /^plan-(\d+)$/u
const messageSchema = z.string().min(1).transform(value => brandString<MessageId>(value))
const teamPlanIdSchema = z.string().min(1).refine((value) => {
  const match = numericPlanIdPattern.exec(value)
  return match === null || Number.isSafeInteger(Number(match[1]))
}, { message: 'numeric plan id suffix must be a safe integer' }).transform(value => toTeamPlanId(value))
const teamPlanSourceSchema = z.object({
  id: teamPlanIdSchema,
  sourceMessageId: messageSchema,
  request: z.string(),
  goal: z.string(),
  criteria: z.string(),
}).strict()
const teamPlanRecordSchema = teamPlanSourceSchema.extend({ taskIds: z.array(teamTaskIdSchema) })
const teamPlanEventSchema = z.object({
  version: z.literal(1),
  teamId: teamIdSchema,
  plan: teamPlanSourceSchema,
  tasks: z.array(teamTaskSnapshotSchema).min(1),
}).strict() as z.ZodType<SessionEventMap['team/plan']>

const gitSha = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u)
const worktreePath = z.string().regex(/^(?:[a-z]:[\\/]|\/)[^\x00\r\n]+$/iu)
const teamWorktreeSchema = z.object({
  taskId: teamTaskIdSchema,
  taskRevision: positiveSafeInteger,
  ownerId: sessionIdSchema,
  repository: worktreePath,
  baseSha: gitSha,
  headSha: gitSha,
  commitPendingSha: gitSha.optional(),
  path: worktreePath,
  branch: z.string().regex(/^codex\/team-[0-9a-f]{32}$/u),
  pullRequest: z.url({ protocol: /^https$/u }).optional(),
}).strict() as z.ZodType<TeamWorktree>
const teamWorktreeEventSchema = z.object({
  version: z.literal(1),
  teamId: teamIdSchema,
  worktree: teamWorktreeSchema,
}).strict() as z.ZodType<SessionEventMap['team/worktree']>

const handoffSchema = z.strictObject({
  taskId: teamTaskIdSchema, taskRevision: positiveSafeInteger, ownerId: sessionIdSchema, phase: z.enum(['stopping', 'stopped']),
}) as z.ZodType<TeamHandoff>
const handoffEventSchema = z.strictObject({ version: z.literal(1), teamId: teamIdSchema, handoff: handoffSchema })

const teamPullSchema = z.strictObject({
  taskId: teamTaskIdSchema, taskRevision: positiveSafeInteger, headSha: gitSha,
  repository: z.string().regex(/^[a-z0-9][a-z0-9-]*\/[a-z0-9_-][a-z0-9_.-]*$/iu),
  base: z.string().regex(/^[a-z0-9_][a-z0-9_.-]*(?:\/[a-z0-9_][a-z0-9_.-]*)*$/iu)
    .refine(value => !value.includes('..') && !value.split('/').some(part => part.endsWith('.') || part.endsWith('.lock'))),
  phase: z.enum(['publishing', 'published', 'creating', 'tracking', 'merging', 'merged', 'closed', 'changed']),
  status: z.strictObject({
    number: positiveSafeInteger, headSha: gitSha, state: z.enum(['open', 'closed', 'merged']),
    ci: z.enum(['pending', 'failed', 'passed', 'unknown']), checks: z.array(z.string()),
  }).optional(),
}) as z.ZodType<TeamPullRecord>
const pullEventSchema = z.strictObject({ version: z.literal(1), teamId: teamIdSchema, pull: teamPullSchema })

/**
 * Validate the remote repository and base with the same rules used for replay.
 * @param record - publication target selected by the owner.
 * @returns whether the journal can represent the target.
 */
export function validTeamPull(record: TeamPullRecord): boolean {
  return teamPullSchema.safeParse(record).success
}

const reviewCheckoutSchema = z.object({
  taskId: teamTaskIdSchema, reviewerId: sessionIdSchema, headSha: gitSha,
}).strict()
const reviewEventSchema = z.object({
  version: z.literal(1), teamId: teamIdSchema, checkout: reviewCheckoutSchema,
}).strict()

const teamDraftSnapshotSchema = z.object({
  revision: positiveSafeInteger,
  taskId: teamTaskIdSchema,
  taskRevision: positiveSafeInteger,
  authorId: sessionIdSchema,
  authorName: z.string().min(1).optional(),
  snapshot: z.string(),
}).strict() as z.ZodType<TeamDraftSnapshot>

const teamDraftAssignmentSchema = z.object({
  revision: positiveSafeInteger,
  taskId: teamTaskIdSchema,
  taskRevision: positiveSafeInteger,
  draftRevision: positiveSafeInteger,
  reviewerId: sessionIdSchema,
  reviewerName: z.string().min(1).optional(),
}).strict() as z.ZodType<TeamDraftAssignment>

const teamDraftReviewSchema = z.object({
  taskId: teamTaskIdSchema,
  taskRevision: positiveSafeInteger,
  draftRevision: positiveSafeInteger,
  assignmentRevision: positiveSafeInteger,
  reviewerId: sessionIdSchema,
  reviewerName: z.string().min(1).optional(),
  verdict: z.string(),
  blocking: z.array(z.string()).optional(),
}).strict() as z.ZodType<TeamDraftReview>

const teamDraftAcceptanceSchema = z.object({
  taskId: teamTaskIdSchema,
  taskRevision: positiveSafeInteger,
  draftRevision: positiveSafeInteger,
  assignmentRevision: positiveSafeInteger,
  decision: z.enum(['accept', 'rework']),
  acceptedBy: sessionIdSchema,
  acceptedByName: z.string().min(1).optional(),
  summary: z.string(),
  limitations: z.string().min(1).max(16_384).optional(),
  userDecisions: z.string().min(1).max(16_384).optional(),
}).strict() as z.ZodType<TeamDraftAcceptance>

const teamDraftFactSchema = z.union([
  z.object({ kind: z.literal('submit'), draft: teamDraftSnapshotSchema }).strict(),
  z.object({ kind: z.literal('assign'), assignment: teamDraftAssignmentSchema }).strict(),
  z.object({ kind: z.literal('review'), review: teamDraftReviewSchema }).strict(),
  z.object({ kind: z.literal('accept'), acceptance: teamDraftAcceptanceSchema }).strict(),
]) as z.ZodType<TeamDraftFact>

const teamDraftEventSchema = z.object({
  version: z.literal(1),
  teamId: teamIdSchema,
  fact: teamDraftFactSchema,
}).strict() as z.ZodType<SessionEventMap['team/draft']>

const relayOperationIdSchema = z.string().min(1)
  .transform(value => toTeamOperationId(value))

const teamUserIntentSchema = z.object({
  operationId: relayOperationIdSchema,
  childId: sessionIdSchema,
  childName: z.string().min(1).optional(),
  text: z.string(),
}).strict() as z.ZodType<TeamUserIntentSnapshot>

const teamUserIntentEventSchema = z.object({
  version: z.literal(1),
  teamId: teamIdSchema,
  intent: teamUserIntentSchema,
}).strict() as z.ZodType<SessionEventMap['team/user-intent']>

interface ProjectedDraftFacts extends TeamDraftFacts {
  /** A review followed the last decision, even if its assignment and verdict are unchanged. */
  readonly decisionSuperseded?: boolean
}

const teamDraftFactsSchema = z.object({
  taskId: teamTaskIdSchema,
  draft: teamDraftSnapshotSchema.optional(),
  assignment: teamDraftAssignmentSchema.optional(),
  review: teamDraftReviewSchema.optional(),
  acceptance: teamDraftAcceptanceSchema.optional(),
  decisionSuperseded: z.boolean().optional(),
}).strict() as z.ZodType<ProjectedDraftFacts>

/**
 * Task board and saved mode selected by durable Team identity. Mode changes
 * preserve the task collection reference.
 */
export interface TeamState {
  /** Original goals and criteria remain comparable after later edits. */
  readonly intakes?: readonly { task: TeamTaskSnapshot; seq: number }[]
  /** Saved selection; absent until an explicit selection or historical task. */
  readonly enabled?: boolean
  /** Latest pause selection; absent until a team/pause event applies to this area. */
  readonly stopPhase?: 'stopping' | 'stopped' | undefined
  readonly paused?: boolean | undefined
  /** Latest bounded intention note of the pause; cleared when the latest pause fact omits it. */
  readonly note?: string | undefined
  readonly id: TeamId
  readonly tasks: readonly TeamTaskSnapshot[]
  /** Published plans in publication order. Older sessions have none. */
  readonly plans?: readonly TeamPlanRecord[]
  /** One verified checkout per assigned task. Older sessions have none. */
  readonly worktrees?: readonly TeamWorktree[]
  readonly handoffs?: readonly TeamHandoff[]
  readonly pulls?: readonly TeamPullRecord[]
  readonly reviewCheckouts?: readonly TeamReviewCheckout[]
  /** Latest result-draft facts per task; superseded facts stay in the journal only. */
  readonly drafts: readonly ProjectedDraftFacts[]
  readonly draftSeq?: number
  /** Durable user relay intents toward members, in journal order. */
  readonly intents: readonly TeamUserIntentSnapshot[]
  /** Relay operation ids already reconstructed into this Session's conversation. */
  readonly materializedIntents: readonly TeamOperationId[]
  readonly nextTaskNumber: number
}

/**
 * Construct empty state for one Team identity.
 * @param rootId - root Session identity.
 * @param inheritedEventCount - inherited prefix excluded from the new root's Team mode and pause; defaults to zero.
 * @returns empty Team state.
 */
export function emptyTeamState(rootId: SessionId, inheritedEventCount = 0): TeamProjectionState {
  return {
    inheritedEventCount,
    id: toTeamId(rootId),
    tasks: [],
    drafts: [],
    intents: [],
    materializedIntents: [],
    nextTaskNumber: 1,
  }
}

/** Checkpoint-safe state for the Team owned by the projected Session. */
export interface TeamProjectionState extends TeamState {
  readonly report?: TeamGoalReport
  readonly goalWindow?: z.infer<typeof goalWindowSchema> | undefined
  readonly progress?: readonly z.infer<typeof progressSchema>[]
  readonly inheritedEventCount: number
  readonly failure?: string
}

const teamModeSchema = z.object({ enabled: z.boolean() }).strict()

const stopPhase = z.enum(['stopping', 'stopped'])
const teamStopSchema = z.strictObject({ version: z.literal(1), phase: stopPhase })

const teamPauseSchema = z.object({
  version: z.literal(1),
  paused: z.boolean(),
  note: z.string().optional(),
}).strict()

const goalWindowSchema = z.strictObject({
  id: z.string(), original: z.string(), objective: z.string(), start: nonNegativeSafeInteger, criteriaAt: nonNegativeSafeInteger,
})
const progressSchema = z.strictObject({
  id: teamTaskIdSchema, originalCriteria: z.string(), worked: nonNegativeSafeInteger.optional(),
  submitted: nonNegativeSafeInteger.optional(), completed: nonNegativeSafeInteger.optional(),
})

const teamProjectionEntrySchema = z.object({
  report: z.strictObject({
    seq: nonNegativeSafeInteger, original: z.string(), objective: z.string(),
    results: z.array(z.strictObject({
      id: teamTaskIdSchema, subject: z.string(), criteria: z.string(), originalCriteria: z.string(),
      taskRevision: positiveSafeInteger, draftRevision: positiveSafeInteger, headSha: gitSha.optional(),
      evidence: z.string(), reviewer: z.string(), verdict: z.string(), summary: z.string(),
      limitations: z.string().optional(), userDecisions: z.string().optional(),
    })),
  }).optional(),
  goalWindow: goalWindowSchema.optional(),
  progress: z.array(progressSchema).optional(),
  inheritedEventCount: nonNegativeSafeInteger,
  enabled: z.boolean().optional(),
  stopPhase: stopPhase.optional(),
  paused: z.boolean().optional(),
  note: z.string().optional(),
  id: teamIdSchema,
  tasks: z.array(teamTaskSnapshotSchema),
  plans: z.array(teamPlanRecordSchema).optional(),
  intakes: z.array(z.strictObject({ task: teamTaskSnapshotSchema, seq: nonNegativeSafeInteger })).optional(),
  worktrees: z.array(teamWorktreeSchema).optional(),
  handoffs: z.array(handoffSchema).optional(),
  pulls: z.array(teamPullSchema).optional(),
  reviewCheckouts: z.array(reviewCheckoutSchema).optional(),
  drafts: z.array(teamDraftFactsSchema),
  draftSeq: nonNegativeSafeInteger.optional(),
  intents: z.array(teamUserIntentSchema),
  materializedIntents: z.array(relayOperationIdSchema),
  nextTaskNumber: positiveSafeInteger,
  failure: z.string().optional(),
}).strict() as z.ZodType<TeamProjectionState>

/** Decode one persisted Team value and retain the schema failure as its cause. */
function parsePersisted<T>(
  type: 'team/stop' | 'team/handoff' | 'team/pull' | 'team/task' | 'team/worktree'
    | 'team/review-checkout' | 'team/mode' | 'team/draft' | 'team/pause' | 'team/user-intent' | 'team/plan',
  schema: z.ZodType<T>,
  value: unknown,
): T {
  try {
    return schema.parse(value)
  } catch (error: unknown) {
    throw new Error(`persisted Agent Teams ${type} payload is invalid`, { cause: error })
  }
}

function applyProjectionEvent(state: TeamProjectionState, event: SessionEvent): TeamProjectionState {
  try {
    if (event.type === 'goal/change') {
      if (event.data.operation === 'clear') return { ...state, goalWindow: undefined }
      if (event.data.operation === 'complete') {
        const outcome = evaluateTeamGoal(event.data.goal.id, state)
        return {
          ...state, goalWindow: undefined,
          ...typeof outcome === 'object' && { report: { seq: event.seq, ...outcome } },
        }
      }
      const { id, objective } = event.data.goal
      const prior = state.goalWindow
      if (prior?.id === id && prior.objective === objective) return state
      const previous = prior?.id === id ? prior : undefined
      return { ...state, goalWindow: {
        id, objective, original: previous?.original ?? objective, start: previous?.start ?? event.seq, criteriaAt: event.seq,
      } }
    }
    if (event.type === 'team/mode') {
      if (event.seq < state.inheritedEventCount) return state
      return { ...state, ...parsePersisted(event.type, teamModeSchema, event.data) }
    }
    if (event.type === 'team/stop') {
      if (event.seq < state.inheritedEventCount) return state
      const { phase } = parsePersisted(event.type, teamStopSchema, event.data)
      if (phase === 'stopped' && state.stopPhase !== 'stopping') throw new Error('missing team stop request')
      return { ...state, paused: true, stopPhase: phase }
    }
    if (event.type === 'team/pause') {
      // Like team/mode, a fork never inherits the parent area's pause.
      if (event.seq < state.inheritedEventCount) return state
      const pause = parsePersisted(event.type, teamPauseSchema, event.data)
      if (!pause.paused && state.stopPhase === 'stopping') throw new Error('team shutdown is unconfirmed')
      return { ...state, paused: pause.paused, note: pause.note, ...!pause.paused && state.stopPhase && { stopPhase: undefined } }
    }
    if (event.type === 'team/user-intent') {
      // Like team/mode, a fork never inherits the parent area's relay intents.
      if (event.seq < state.inheritedEventCount) return state
      const selector = parsePersisted(event.type, teamEventSelectorSchema, event.data)
      if (selector.teamId !== state.id) return state
      if (selector.version !== 1) {
        throw new Error(`unsupported Agent Teams event version ${String(selector.version)}`)
      }
      return applyIntent(state, parsePersisted(event.type, teamUserIntentEventSchema, event.data).intent)
    }
    if (event.type === 'user/message') {
      if (event.seq < state.inheritedEventCount) return state
      const { source } = event.data
      if (source.kind !== 'team-user-intent') return state
      return materializeIntent(state, source.operationId)
    }
    if (state.failure !== undefined || (event.type !== 'team/task' && event.type !== 'team/draft'
      && event.type !== 'team/handoff' && event.type !== 'team/worktree' && event.type !== 'team/review-checkout' && event.type !== 'team/pull' && event.type !== 'team/plan')) return state
    const selector = parsePersisted(event.type, teamEventSelectorSchema, event.data)
    if (selector.teamId !== state.id) return state
    if (event.type === 'team/plan') {
      if (selector.version !== 1) {
        throw new Error(`unsupported Agent Teams event version ${String(selector.version)}`)
      }
      const published = parsePersisted(event.type, teamPlanEventSchema, event.data)
      const { plan } = published
      if (state.plans?.some(entry => entry.id === plan.id || entry.sourceMessageId === plan.sourceMessageId)) {
        throw new Error(`team plan "${plan.id}" is recorded twice`)
      }
      let next = state
      // A stored plan may list a step before the step it depends on: apply dependencies first.
      const pending = [...published.tasks]
      while (pending.length > 0) {
        const waiting = new Set(pending.map(task => task.id))
        for (const task of pending) {
          const blocker = task.blockedBy.find(id => !waiting.has(id) && !next.tasks.some(entry => entry.id === id))
          if (blocker !== undefined) throw new Error(`blocker task "${blocker}" for "${task.id}" is missing or deleted`)
        }
        const task = pending.find(candidate => candidate.blockedBy.every(id => next.tasks.some(entry => entry.id === id)))
        if (task === undefined) throw new Error(`team plan "${plan.id}" lists a dependency cycle`)
        pending.splice(pending.indexOf(task), 1)
        next = applyTask(next, task, event.seq)
      }
      return { ...next, plans: [...next.plans ?? [], { ...plan, taskIds: published.tasks.map(task => task.id) }] }
    }
    if (event.type === 'team/task') {
      if (selector.version !== 2) {
        throw new Error(`unsupported Agent Teams event version ${String(selector.version)}`)
      }
      return applyTask(state, parsePersisted(event.type, teamTaskEventSchema, event.data).task, event.seq)
    }
    if (selector.version !== 1) {
      throw new Error(`unsupported Agent Teams event version ${String(selector.version)}`)
    }
    if (event.type === 'team/handoff') {
      const { handoff } = parsePersisted(event.type, handoffEventSchema, event.data)
      const task = state.tasks.find(entry => entry.id === handoff.taskId)
      const checkout = state.worktrees?.find(entry => entry.taskId === handoff.taskId)
      const records = state.handoffs ?? []
      const index = records.findIndex(entry => entry.ownerId === handoff.ownerId)
      const prior = records[index]
      if (task?.status !== 'in_progress' || task.revision !== handoff.taskRevision || task.ownerId !== handoff.ownerId
        || checkout?.ownerId !== handoff.ownerId || checkout.commitPendingSha
        || (prior && (prior.taskId !== task.id || prior.taskRevision !== task.revision))
        || (handoff.phase === 'stopped' ? !prior : prior?.phase === 'stopped')) {
        throw new Error('writer stop does not match the current assignment')
      }
      return { ...state, tasks: [...state.tasks], handoffs: replaceAt(records, index, handoff) }
    }
    if (event.type === 'team/pull') {
      const { pull } = parsePersisted(event.type, pullEventSchema, event.data)
      const task = state.tasks.find(entry => entry.id === pull.taskId)
      const checkout = state.worktrees?.find(entry => entry.taskId === pull.taskId)
      if (task?.status !== 'completed' || task.revision !== pull.taskRevision || checkout?.headSha !== pull.headSha) {
        throw new Error('team pull does not match the completed writer task')
      }
      const pulls = state.pulls ?? []
      const index = pulls.findIndex(entry => entry.taskId === pull.taskId && entry.taskRevision === pull.taskRevision)
      return { ...state, tasks: [...state.tasks], pulls: replaceAt(pulls, index, pull) }
    }
    if (event.type === 'team/review-checkout') {
      const { checkout } = parsePersisted(event.type, reviewEventSchema, event.data)
      const writer = state.worktrees?.find(entry => entry.taskId === checkout.taskId)
      const readers = state.reviewCheckouts ?? []
      if (!writer || writer.headSha !== checkout.headSha || writer.commitPendingSha || writer.ownerId === checkout.reviewerId
        || readers.some(entry => entry.reviewerId === checkout.reviewerId)) {
        throw new Error('review checkout does not match an independent reader of the recorded commit')
      }
      return { ...state, reviewCheckouts: [...readers, checkout] }
    }
    if (event.type === 'team/worktree') {
      const { worktree } = parsePersisted(event.type, teamWorktreeEventSchema, event.data)
      const task = state.tasks.find(candidate => candidate.id === worktree.taskId)
      if (task?.ownerId !== worktree.ownerId || task.revision !== worktree.taskRevision || task.status !== 'in_progress') {
        throw new Error('team worktree does not match the current task assignment')
      }
      const records = state.worktrees ?? []
      const index = records.findIndex(record => record.taskId === worktree.taskId)
      const updated = { ...state, tasks: [...state.tasks], worktrees: replaceAt(records, index, worktree) }
      if (state.reviewCheckouts && records[index]?.headSha !== worktree.headSha) {
        return { ...updated, reviewCheckouts: state.reviewCheckouts.filter(entry => entry.taskId !== worktree.taskId) }
      }
      return updated
    }
    const fact = parsePersisted(event.type, teamDraftEventSchema, event.data).fact
    const updated = applyDraftFact(state, fact)
    const record = draftRecord(fact)
    return { ...updated, draftSeq: event.seq, progress: progress(state, record.taskId, event.seq, fact.kind === 'submit' ? 'submitted' : 'worked') }
  } catch (error: unknown) {
    /* v8 ignore next -- the owned Team transition throws Error instances. */
    return { ...state, failure: state.failure ?? (error instanceof Error ? error.message : String(error)) }
  }
}

function taskProgress(state: TeamProjectionState, task: TeamTaskSnapshot, seq: number, created: boolean) {
  const rows = created ? [...state.progress ?? [], { id: task.id, originalCriteria: task.description }] : state.progress ?? []
  if (task.status !== 'in_progress' && task.status !== 'completed') return rows
  return progress({ ...state, progress: rows }, task.id, seq, task.status === 'completed' ? 'completed' : 'worked')
}

function progress(state: TeamProjectionState, id: TeamTaskId, seq: number, action: 'worked' | 'submitted' | 'completed') {
  const rows = state.progress ?? []
  const index = rows.findIndex(row => row.id === id)
  const prior = rows[index]
  if (!prior) throw new Error('missing original Team task criteria')
  return replaceAt(rows, index, { ...prior, worked: seq, [action]: seq })
}

function replaceAt<T>(items: readonly T[], index: number, item: T): T[] {
  const next = [...items]
  if (index < 0) next.push(item)
  else next[index] = item
  return next
}

/** Record one relay intent, rejecting a repeated operation id. */
function applyIntent(state: TeamProjectionState, intent: TeamUserIntentSnapshot): TeamProjectionState {
  if (state.intents.some(prior => prior.operationId === intent.operationId)) {
    throw new Error(`relay operation "${intent.operationId}" is recorded twice`)
  }
  return { ...state, intents: [...state.intents, intent] }
}

/** Mark one relay intent reconstructed into the conversation, rejecting an unknown operation. */
function materializeIntent(state: TeamProjectionState, operationId: TeamOperationId): TeamProjectionState {
  if (!state.intents.some(intent => intent.operationId === operationId)) {
    throw new Error(`relay materialization names missing operation "${operationId}"`)
  }
  if (state.materializedIntents.includes(operationId)) return state
  return { ...state, materializedIntents: [...state.materializedIntents, operationId] }
}

function applyTask(state: TeamProjectionState, task: TeamTaskSnapshot, seq: number): TeamProjectionState {
  const index = state.tasks.findIndex(candidate => candidate.id === task.id)
  const prior = state.tasks[index]
  if (prior ? prior.intakeId !== task.intakeId : task.intakeId && state.tasks.some(entry => entry.intakeId === task.intakeId)) {
    throw new Error('inconsistent team intake identity')
  }
  if (prior === undefined && task.revision !== 1) {
    throw new Error(`team task "${task.id}" must begin at revision 1`)
  }
  if (prior !== undefined && task.revision !== prior.revision + 1) {
    throw new Error(`team task "${task.id}" revision is not contiguous`)
  }
  assertTaskGraphCandidate(state.tasks, task)
  let nextTaskNumber = state.nextTaskNumber
  const match = numericTaskIdPattern.exec(task.id)
  if (match !== null) {
    const number = Number(match[1])
    nextTaskNumber = Math.max(
      nextTaskNumber,
      number === Number.MAX_SAFE_INTEGER ? number : number + 1,
    )
  }
  const updated = {
    ...state, enabled: state.enabled ?? true, tasks: replaceAt(state.tasks, index, task), nextTaskNumber,
    progress: taskProgress(state, task, seq, !prior),
    ...!prior && task.intakeId && { intakes: [...state.intakes ?? [], { task, seq }] },
  }
  const handoff = state.handoffs?.find(entry => entry.taskId === task.id && entry.ownerId === prior?.ownerId)
  if (handoff) {
    const ownerId = task.ownerId
    if (handoff.phase !== 'stopped' || !ownerId || state.handoffs?.some(entry => entry.ownerId === ownerId)
      || task.status !== 'in_progress' || !state.worktrees?.some(entry => entry.taskId === task.id && entry.ownerId === handoff.ownerId)) {
      throw new Error('invalid replacement of a retired writer')
    }
    return {
      ...updated,
      worktrees: state.worktrees.map(entry => entry.taskId === task.id ? { ...entry, ownerId, taskRevision: task.revision } : entry),
      ...state.reviewCheckouts && { reviewCheckouts: state.reviewCheckouts.filter(entry => entry.taskId !== task.id) },
    }
  }
  if (state.worktrees && prior?.ownerId !== task.ownerId) {
    return {
      ...updated, worktrees: state.worktrees.filter(record => record.taskId !== task.id),
      ...state.reviewCheckouts && { reviewCheckouts: state.reviewCheckouts.filter(entry => entry.taskId !== task.id) },
    }
  }
  return updated
}

function replaceDrafts(state: TeamProjectionState, index: number, facts: ProjectedDraftFacts): TeamProjectionState {
  return { ...state, drafts: replaceAt(state.drafts, index, facts) }
}

/**
 * Select the task and revision binding carried by one draft fact.
 * @param fact - Stored draft event payload.
 * @returns The selected draft, assignment, review or decision.
 */
export function draftRecord(fact: TeamDraftFact): TeamDraftSnapshot | TeamDraftAssignment | TeamDraftReview | TeamDraftAcceptance {
  return fact.kind === 'submit' ? fact.draft : fact.kind === 'assign' ? fact.assignment : fact.kind === 'review' ? fact.review : fact.acceptance
}

/** Fold one committed draft fact into the per-task facts, rejecting a damaged fact order. */
function applyDraftFact(state: TeamProjectionState, fact: TeamDraftFact): TeamProjectionState {
  const record = draftRecord(fact)
  const index = state.drafts.findIndex(entry => entry.taskId === record.taskId)
  const facts = state.drafts[index] ?? { taskId: record.taskId }
  if (!state.tasks.some(task => task.id === record.taskId)) {
    throw new Error(`team draft fact names missing task "${record.taskId}"`)
  }
  if (fact.kind === 'submit') {
    const draft = fact.draft
    const prior = facts.draft
    if (prior === undefined && draft.revision !== 1) {
      throw new Error(`team draft "${draft.taskId}" must begin at revision 1`)
    }
    if (prior !== undefined && draft.revision !== prior.revision + 1) {
      throw new Error(`team draft "${draft.taskId}" revision is not contiguous`)
    }
    return replaceDrafts(state, index, { ...facts, draft })
  }
  if (fact.kind === 'assign') {
    const assignment = fact.assignment
    if (facts.draft === undefined) {
      throw new Error(`team draft assignment names missing draft for task "${assignment.taskId}"`)
    }
    const prior = facts.assignment
    if (prior === undefined && assignment.revision !== 1) {
      throw new Error(`team draft assignment "${assignment.taskId}" must begin at revision 1`)
    }
    if (prior !== undefined && assignment.revision !== prior.revision + 1) {
      throw new Error(`team draft assignment "${assignment.taskId}" revision is not contiguous`)
    }
    return replaceDrafts(state, index, { ...facts, assignment })
  }
  if (fact.kind === 'review') {
    const review = fact.review
    if (facts.draft === undefined || review.draftRevision !== facts.draft.revision) {
      throw new Error(`team draft review does not match the current draft revision of task "${review.taskId}"`)
    }
    if (facts.assignment === undefined || review.assignmentRevision !== facts.assignment.revision) {
      throw new Error(`team draft review does not match the current assignment revision of task "${review.taskId}"`)
    }
    return replaceDrafts(state, index, {
      ...facts, review, ...facts.acceptance === undefined ? {} : { decisionSuperseded: true },
    })
  }
  const acceptance = fact.acceptance
  if (facts.draft === undefined || acceptance.draftRevision !== facts.draft.revision) {
    throw new Error(`team draft acceptance does not match the current draft revision of task "${acceptance.taskId}"`)
  }
  if (facts.assignment === undefined || acceptance.taskRevision !== facts.assignment.taskRevision
    || acceptance.draftRevision !== facts.assignment.draftRevision
    || acceptance.assignmentRevision !== facts.assignment.revision) {
    throw new Error(`team draft acceptance does not match the current assignment of task "${acceptance.taskId}"`)
  }
  if (facts.review === undefined || acceptance.taskRevision !== facts.review.taskRevision
    || acceptance.draftRevision !== facts.review.draftRevision
    || acceptance.assignmentRevision !== facts.review.assignmentRevision) {
    throw new Error(`team draft acceptance does not match the current review of task "${acceptance.taskId}"`)
  }
  const { decisionSuperseded: _prior, ...current } = facts
  return replaceDrafts(state, index, { ...current, acceptance })
}

const teamTaskViewSchema = z.object({
  priority: prioritySchema.optional(),
  id: teamTaskIdSchema,
  revision: positiveSafeInteger,
  subject: z.string(),
  description: z.string(),
  status: z.enum(['pending', 'in_progress', 'completed', 'deleted']),
  blockedBy: z.array(teamTaskIdSchema),
  writeScopes: z.array(z.string()),
  ownerId: sessionIdSchema.optional(),
  ownerName: z.string().min(1).optional(),
  ready: z.boolean(),
  planId: teamPlanIdSchema.optional(),
  writeScopeWarnings: z.array(z.string()),
  worktree: teamWorktreeSchema.optional(),
  handoff: handoffSchema.optional(),
  pull: teamPullSchema.optional(),
}).strict() as z.ZodType<TeamTaskView>

const teamPlanViewSchema = z.object({
  id: teamPlanIdSchema,
  sourceMessageId: messageSchema,
  request: z.string(),
  goal: z.string(),
  criteria: z.string(),
  tasks: z.array(teamTaskViewSchema),
  completed: nonNegativeSafeInteger,
}).strict() as z.ZodType<TeamPlanView>

const teamProjectionSchema = z.object({
  reportSeq: nonNegativeSafeInteger.optional(),
  draftSeq: nonNegativeSafeInteger.optional(),
  enabled: z.boolean(),
  tasks: z.array(teamTaskViewSchema),
  plans: z.array(teamPlanViewSchema).optional(),
  stopPhase: stopPhase.optional(),
  paused: z.boolean().optional(),
  note: z.string().optional(),
  failure: z.string().optional(),
}).strict() as z.ZodType<TeamProjection>

/** Client views keyed by their task collection and checked against the saved mode and pause. */
const teamProjectionViews = new WeakMap<readonly TeamTaskSnapshot[], TeamProjection>()

function buildTeamProjection(state: TeamProjectionState): TeamProjection {
  return {
    enabled: state.enabled === true,
    ...state.report && { reportSeq: state.report.seq },
    ...state.draftSeq === undefined ? {} : { draftSeq: state.draftSeq },
    ...state.stopPhase && { stopPhase: state.stopPhase },
    ...state.paused === undefined ? {} : { paused: state.paused },
    ...state.note === undefined ? {} : { note: state.note },
    tasks: projectTaskList(state),
    ...state.plans && state.plans.length > 0 && { plans: projectPlanList(state, state.plans) },
    ...state.failure === undefined ? {} : { failure: state.failure },
  }
}

/**
 * Durable client view of one Team state, reused while tasks, drafts, mode, and pause
 * remain unchanged. A task-board failure retains the last valid tasks; mode
 * and pause selections still apply.
 * @param state - current Team state.
 * @returns the saved selection and non-deleted task board, plus any projection failure.
 */
export function teamProjectionView(state: TeamProjectionState): TeamProjection {
  if (state.failure !== undefined) return buildTeamProjection(state)
  let view = teamProjectionViews.get(state.tasks)
  if (view === undefined || view.enabled !== (state.enabled === true)
    || view.reportSeq !== state.report?.seq || view.stopPhase !== state.stopPhase
    || view.draftSeq !== state.draftSeq || view.paused !== state.paused || view.note !== state.note) {
    view = buildTeamProjection(state)
    teamProjectionViews.set(state.tasks, view)
  }
  return view
}

/**
 * Team projection selected by the projected Session identity; the wire view
 * carries the selection, task board, and latest pause with its note. Current
 * subagents are supplied separately by the existing `subagentCatalog`
 * projection.
 * Version-21 records published plans.
 * Version-18 preserves intake identities and waiting priorities.
 * Version-17 blocks descendant input until an owner resumes a confirmed stop.
 * Version-16 retains retired writer identities across replacement.
 * Version-15 tracks publication intents and observed pull requests.
 * Version-14 records detached readers and pending Git ref updates.
 * Version-13 records verified checkouts per assignment.
 * Version-12 tracks reviews after a decision. Older checkpoints replay the log.
 * Version-11 added the user relay intents and their reconstruction markers;
 * version-10 checkpoints rebuild from the Session log without backfilling.
 * Version-10 added the Team-level pause with its latest note. Version-9
 * checkpoints without pause facts rebuild from the Session log without
 * backfilling. Version-8 checkpoints without acceptance facts rebuild the same
 * way. Version-7 checkpoints without draft facts and owner names rebuild the
 * same way.
 */
export const teamProjectionDefinition = {
  key: 'agentTeam',
  stateVersion: 21,
  stateSchema: teamProjectionEntrySchema,
  init: (header, inheritedEventCount: SessionLogOffset) => emptyTeamState(header.id, inheritedEventCount),
  apply: applyProjectionEvent,
  wire: { viewSchema: teamProjectionSchema, view: teamProjectionView },
} satisfies ProjectionDefinition<'agentTeam', TeamProjectionState>
