/** Frozen line comments quoted from the shipped changes review. */
import { formatReviewComment as formatComment } from '@ocean/ocean-client-ui-primitives'

export { reviewRange, reviewQuoteSummary } from '@ocean/ocean-client-ui-primitives'

/** One comment on consecutive lines of one side of a displayed hunk. */
export interface ReviewComment {
  /** Repository-relative path shown by the review. */
  readonly path: string
  /** Old or new side of the comparison. */
  readonly side: 'L' | 'R'
  /** First selected line, inclusive. */
  readonly startLine: number
  /** Last selected line, inclusive. */
  readonly endLine: number
  /** Displayed hunk captured when the line was selected. */
  readonly hunk: string
  /** User's plain-text comment. */
  readonly body: string
}

/**
 * Format one comment as the Markdown reference inserted into the composer.
 * @param comment - source, range, displayed patch, and user comment.
 * @param index - one-based reference number in the composer.
 * @param turn - reviewed turn number shown in the source line.
 * @returns Markdown content for the atomic quote.
 */
export function formatReviewComment(comment: ReviewComment, index: number, turn: number): string {
  return formatComment(comment, index, `Source: Review · turn ${turn}`)
}
