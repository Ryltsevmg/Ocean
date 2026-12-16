/** Frozen line comments quoted from the shipped changes review. */
import type { QuoteSummary } from '@ocean/ocean-client-ui-primitives'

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
 * Name a comment's side and line range, such as `R12` or `L3–5`.
 * @param comment - the selected comment.
 * @returns the compact range label.
 */
export function reviewRange(comment: Pick<ReviewComment, 'side' | 'startLine' | 'endLine'>): string {
  return `${comment.side}${comment.startLine}${comment.endLine === comment.startLine ? '' : `–${comment.endLine}`}`
}

/**
 * Describe one comment as an atomic composer quote.
 * @param comment - the quoted comment.
 * @returns the composer display and sent body.
 */
export function reviewQuoteSummary(comment: ReviewComment): QuoteSummary {
  const range = reviewRange(comment)
  return { label: `${comment.path.slice(comment.path.lastIndexOf('/') + 1)} ${range}`, title: comment.path, detail: range, body: comment.body }
}

/**
 * Format one comment as the Markdown reference inserted into the composer.
 * @param comment - source, range, displayed patch, and user comment.
 * @param index - one-based reference number in the composer.
 * @param turn - reviewed turn number shown in the source line.
 * @returns Markdown content for the atomic quote.
 */
export function formatReviewComment(comment: ReviewComment, index: number, turn: number): string {
  const range = comment.startLine === comment.endLine ? String(comment.startLine) : `${comment.startLine}-${comment.endLine}`
  // A longer fence keeps code containing Markdown fences inside the quoted hunk.
  const fence = '`'.repeat(Math.max(3, ...Array.from(comment.hunk.matchAll(/`+/g), match => match[0].length + 1)))
  return `## User Comment ${index}\nFile: ${comment.path}\nSide: ${comment.side}\nLines: ${range}\nSource: Review · turn ${turn}\nDiff hunk:\n${fence}diff\n${comment.hunk}\n${fence}\nComment:\n${comment.body}`
}
