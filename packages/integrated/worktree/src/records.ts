/** Runtime validation of the checkout records the worktree service writes. */
import { z } from 'zod'
import type { CreatedWorktree } from './types.ts'

/**
 * Validate the payload of a `worktree/created` event or a stored `plugin:worktree/created` record.
 * A reader of stored data applies it before trusting the checkout fields.
 */
export const createdWorktreeSchema = z.object({
  path: z.string().min(1),
  branch: z.string().min(1),
  baseCommit: z.string().min(1),
  repositoryRoot: z.string().min(1),
}).strict() satisfies z.ZodType<CreatedWorktree>
