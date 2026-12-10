/** Team state projected incrementally from committed Session events, with a durable-only client view. */

import { z } from 'zod'
import { brandString } from '@ocean/ocean-brand'
import type { SessionEvent, SessionEventMap, SessionId, SessionLogOffset } from '@ocean/ocean-session'
import type { ProjectionDefinition } from '@ocean/ocean-session-projection'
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
  TeamTaskSnapshot,
  TeamTaskView,
  TeamUserIntentSnapshot,
} from './types.ts'
import {
  TeamId as toTeamId,
  TeamOperationId as toTeamOperationId,
  TeamTaskId as toTeamTaskId,
} from './types.ts'
import { assertTaskGraphCandidate } from './task-graph.ts'
import { projectTaskView } from './task-view.ts'

const nonNegativeSafeInteger = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)
const positiveSafeInteger = nonNegativeSafeInteger.min(1)
const sessionIdSchema = z.string().min(1).transform(value => brandString<SessionId>(value))
const teamIdSchema = z.string().min(1).transform(value => toTeamId(value))
const numericTaskIdPattern = /^task-(\d+)$/u
const teamTaskIdSchema = z.string().min(1).refine((value) => {
  const match = numericTaskIdPattern.exec(value)
  return match === null || Number.isSafeInteger(Number(match[1]))
}, { message: 'numeric task id suffix must be a safe integer' }).transform(value => toTeamTaskId(value))
const teamTaskSnapshotSchema = z.object({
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

const teamDraftFactsSchema = z.object({
  taskId: teamTaskIdSchema,
  draft: teamDraftSnapshotSchema.optional(),
  assignment: teamDraftAssignmentSchema.optional(),
  review: teamDraftReviewSchema.optional(),
  acceptance: teamDraftAcceptanceSchema.optional(),
}).strict() as z.ZodType<TeamDraftFacts>

/**
 * Task board and saved mode selected by durable Team identity. Mode changes
 * preserve the task collection reference.
 */
export interface TeamState {
  /** Saved selection; absent until an explicit selection or historical task. */
  readonly enabled?: boolean
  /** Latest pause selection; absent until a team/pause event applies to this area. */
  readonly paused?: boolean | undefined
  /** Latest bounded intention note of the pause; cleared when the latest pause fact omits it. */
  readonly note?: string | undefined
  readonly id: TeamId
  readonly tasks: readonly TeamTaskSnapshot[]
  /** Latest result-draft facts per task; superseded facts stay in the journal only. */
  readonly drafts: readonly TeamDraftFacts[]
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
  readonly inheritedEventCount: number
  readonly failure?: string
}

const teamModeSchema = z.object({ enabled: z.boolean() }).strict()

const teamPauseSchema = z.object({
  version: z.literal(1),
  paused: z.boolean(),
  note: z.string().optional(),
}).strict()

const teamProjectionEntrySchema = z.object({
  inheritedEventCount: nonNegativeSafeInteger,
  enabled: z.boolean().optional(),
  paused: z.boolean().optional(),
  note: z.string().optional(),
  id: teamIdSchema,
  tasks: z.array(teamTaskSnapshotSchema),
  drafts: z.array(teamDraftFactsSchema),
  intents: z.array(teamUserIntentSchema),
  materializedIntents: z.array(relayOperationIdSchema),
  nextTaskNumber: positiveSafeInteger,
  failure: z.string().optional(),
}).strict() as z.ZodType<TeamProjectionState>

/** Decode one persisted Team value and retain the schema failure as its cause. */
function parsePersisted<T>(
  type: 'team/task' | 'team/mode' | 'team/draft' | 'team/pause' | 'team/user-intent',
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
    if (event.type === 'team/mode') {
      if (event.seq < state.inheritedEventCount) return state
      return { ...state, ...parsePersisted(event.type, teamModeSchema, event.data) }
    }
    if (event.type === 'team/pause') {
      // Like team/mode, a fork never inherits the parent area's pause.
      if (event.seq < state.inheritedEventCount) return state
      const pause = parsePersisted(event.type, teamPauseSchema, event.data)
      return { ...state, paused: pause.paused, note: pause.note }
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
    if (state.failure !== undefined || (event.type !== 'team/task' && event.type !== 'team/draft')) return state
    const selector = parsePersisted(event.type, teamEventSelectorSchema, event.data)
    if (selector.teamId !== state.id) return state
    if (event.type === 'team/task') {
      if (selector.version !== 2) {
        throw new Error(`unsupported Agent Teams event version ${String(selector.version)}`)
      }
      return applyTask(state, parsePersisted(event.type, teamTaskEventSchema, event.data).task)
    }
    if (selector.version !== 1) {
      throw new Error(`unsupported Agent Teams event version ${String(selector.version)}`)
    }
    return applyDraftFact(state, parsePersisted(event.type, teamDraftEventSchema, event.data).fact)
  } catch (error: unknown) {
    /* v8 ignore next -- the owned Team transition throws Error instances. */
    return { ...state, failure: state.failure ?? (error instanceof Error ? error.message : String(error)) }
  }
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

function applyTask(state: TeamProjectionState, task: TeamTaskSnapshot): TeamProjectionState {
  const index = state.tasks.findIndex(candidate => candidate.id === task.id)
  const prior = state.tasks[index]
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
  return { ...state, enabled: state.enabled ?? true, tasks: replaceAt(state.tasks, index, task), nextTaskNumber }
}

function replaceDrafts(state: TeamProjectionState, index: number, facts: TeamDraftFacts): TeamProjectionState {
  return { ...state, drafts: replaceAt(state.drafts, index, facts) }
}

/** Fold one committed draft fact into the per-task facts, rejecting a damaged fact order. */
function applyDraftFact(state: TeamProjectionState, fact: TeamDraftFact): TeamProjectionState {
  const record = fact.kind === 'submit' ? fact.draft : fact.kind === 'assign' ? fact.assignment : fact.kind === 'review' ? fact.review : fact.acceptance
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
    return replaceDrafts(state, index, { ...facts, review })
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
  return replaceDrafts(state, index, { ...facts, acceptance })
}

const teamTaskViewSchema = z.object({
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
  writeScopeWarnings: z.array(z.string()),
}).strict() as z.ZodType<TeamTaskView>

const teamProjectionSchema = z.object({
  enabled: z.boolean(),
  tasks: z.array(teamTaskViewSchema),
  paused: z.boolean().optional(),
  note: z.string().optional(),
  failure: z.string().optional(),
}).strict() as z.ZodType<TeamProjection>

/** Client views keyed by their task collection and checked against the saved mode and pause. */
const teamProjectionViews = new WeakMap<readonly TeamTaskSnapshot[], TeamProjection>()

function buildTeamProjection(state: TeamProjectionState): TeamProjection {
  return {
    enabled: state.enabled === true,
    ...state.paused === undefined ? {} : { paused: state.paused },
    ...state.note === undefined ? {} : { note: state.note },
    tasks: state.tasks
      .filter(task => task.status !== 'deleted')
      .map(task => projectTaskView(state, task)),
    ...state.failure === undefined ? {} : { failure: state.failure },
  }
}

/**
 * Durable client view of one Team state, reused while tasks, mode, and pause
 * remain unchanged. A task-board failure retains the last valid tasks; mode
 * and pause selections still apply.
 * @param state - current Team state.
 * @returns the saved selection and non-deleted task board, plus any projection failure.
 */
export function teamProjectionView(state: TeamProjectionState): TeamProjection {
  if (state.failure !== undefined) return buildTeamProjection(state)
  let view = teamProjectionViews.get(state.tasks)
  if (view === undefined || view.enabled !== (state.enabled === true)
    || view.paused !== state.paused || view.note !== state.note) {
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
 * Version-11 adds the user relay intents and their reconstruction markers;
 * version-10 checkpoints rebuild from the Session log without backfilling.
 * Version-10 added the Team-level pause with its latest note. Version-9
 * checkpoints without pause facts rebuild from the Session log without
 * backfilling. Version-8 checkpoints without acceptance facts rebuild the same
 * way. Version-7 checkpoints without draft facts and owner names rebuild the
 * same way.
 */
export const teamProjectionDefinition = {
  key: 'agentTeam',
  stateVersion: 11,
  stateSchema: teamProjectionEntrySchema,
  init: (header, inheritedEventCount: SessionLogOffset) => emptyTeamState(header.id, inheritedEventCount),
  apply: applyProjectionEvent,
  wire: { viewSchema: teamProjectionSchema, view: teamProjectionView },
} satisfies ProjectionDefinition<'agentTeam', TeamProjectionState>
