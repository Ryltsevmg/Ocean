/** The `worktree` projection: every checkout this service recorded creating for a Session, and which of them the Session created itself. */

import { pluginRecordOf, SessionSeq } from '@ocean/ocean-session'
import type { SessionEvent } from '@ocean/ocean-session'
import type { ProjectionDefinition } from '@ocean/ocean-session-projection'
import { z } from 'zod'
import type { CreatedWorktree, WorktreeCreation } from './types.ts'

/**
 * Record type earlier builds wrote for a checkout this service created, as an
 * ignorable plugin record with the `worktree/created` payload. No writer
 * remains; the projection still folds stored records of this type.
 */
export const LEGACY_CREATED_RECORD = 'plugin:worktree/created'

declare module '@ocean/ocean-session/types' {
  interface SessionEventMap {
    /**
     * A checkout the worktree service created for the Session, appended after
     * the Session entered it. Required on read: the `worktree` projection
     * lists the Session's checkouts from it, and a reader that skipped it
     * would lose a checkout the Session still works in.
     */
    'worktree/created': CreatedWorktree
  }
}

declare module '@ocean/ocean-session-projection/types' {
  interface SessionProjectionMap {
    /** Checkouts recorded in the Session's log, in creation order. */
    worktree: readonly WorktreeCreation[]
  }
}

/** Host state of the `worktree` unit: creations so far and the fork boundary that decides ownership. */
export interface WorktreeProjectionState {
  readonly created: readonly WorktreeCreation[]
  readonly inheritedEventCount: number
}

/** Validates a `worktree/created` payload, as stored in a legacy record; a reader of that record applies it before trusting the data. */
export const createdWorktreeSchema: z.ZodType<CreatedWorktree> = z.object({
  path: z.string().min(1),
  branch: z.string().min(1),
  baseCommit: z.string().min(1),
  repositoryRoot: z.string().min(1),
}).strict()

const creationSchema: z.ZodType<WorktreeCreation> = z.object({
  worktree: createdWorktreeSchema,
  owned: z.boolean(),
}).strict()

const stateSchema: z.ZodType<WorktreeProjectionState> = z.object({
  created: z.array(creationSchema),
  inheritedEventCount: z.number().int().nonnegative(),
}).strict()

/**
 * Fold `worktree/created` events and the `plugin:worktree/created` records
 * that earlier builds wrote. A legacy record whose payload fails validation is
 * skipped, as a restored record carries whatever an earlier build wrote. A
 * creation whose seq lies inside the fork-inherited prefix is a reference the
 * fork carries, not a checkout it created, so `owned` is false there and true
 * for the Session's own events.
 */
export const worktreeProjection = {
  key: 'worktree',
  stateVersion: 1,
  stateSchema,
  init: (_header, inheritedEventCount) => ({ created: [], inheritedEventCount }),
  apply,
  wire: { viewSchema: z.array(creationSchema), view: state => state.created },
} satisfies ProjectionDefinition<'worktree', WorktreeProjectionState>

function apply(state: WorktreeProjectionState, event: SessionEvent): WorktreeProjectionState {
  return event.type === 'worktree/created' ? recordCreation(state, event.data, event.seq) : applyLegacyRecord(state, event)
}

function applyLegacyRecord(state: WorktreeProjectionState, event: SessionEvent): WorktreeProjectionState {
  const record = pluginRecordOf(event)
  if (record?.type !== LEGACY_CREATED_RECORD) return state
  const parsed = createdWorktreeSchema.safeParse(record.data)
  return parsed.success ? recordCreation(state, parsed.data, record.seq) : state
}

function recordCreation(state: WorktreeProjectionState, worktree: CreatedWorktree, seq: SessionSeq): WorktreeProjectionState {
  return { ...state, created: [...state.created, { worktree, owned: seq >= state.inheritedEventCount }] }
}
