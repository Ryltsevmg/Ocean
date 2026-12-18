/** Shared composer formatting of line review comments; a feature package's own comment type carries what its review adds. */

import type { QuoteSummary } from './QuotePreview.tsx'

/** The located text of one review comment, without the displayed hunk a feature package stores beside it. */
export interface ReviewCommentText {
  /** Old or new side of the comparison. */
  readonly side: 'L' | 'R'
  /** First selected line, inclusive. */
  readonly startLine: number
  /** Last selected line, inclusive. */
  readonly endLine: number
  /** Repository-relative path shown by the review. */
  readonly path: string
  /** User's plain-text comment. */
  readonly body: string
}

/**
 * Name a comment's side and line range, such as `R12` or `L3–5`.
 * @param comment - the commented range.
 * @returns the range label shown beside comments and in composer quotes.
 */
export function reviewRange(comment: Pick<ReviewCommentText, 'side' | 'startLine' | 'endLine'>): string {
  return `${comment.side}${comment.startLine}${comment.endLine === comment.startLine ? '' : `–${comment.endLine}`}`
}

/**
 * Describe a composer quote of a comment by its file, range, and text instead of the whole message reference.
 * @param comment - the quoted comment.
 * @returns the composer's display of the quote.
 */
export function reviewQuoteSummary(comment: ReviewCommentText): QuoteSummary {
  const range = reviewRange(comment)
  return { label: `${comment.path.slice(comment.path.lastIndexOf('/') + 1)} ${range}`, title: comment.path, detail: range, body: comment.body }
}

/**
 * Format a comment as the Markdown reference inserted into the composer.
 * @param comment - the comment with the displayed hunk captured when its lines were selected.
 * @param index - one-based reference number in the composer.
 * @param source - the `Source:` line and the origin lines after it, such as `Source: Review · turn 7`
 * or the commit and base of a forge change, placed before the diff hunk.
 * @returns Markdown content for the quote.
 */
export function formatReviewComment(comment: ReviewCommentText & { readonly hunk: string }, index: number, source: string): string {
  const range = comment.startLine === comment.endLine ? String(comment.startLine) : `${comment.startLine}-${comment.endLine}`
  // A longer fence keeps code containing Markdown fences inside the quoted hunk.
  const fence = '`'.repeat(Math.max(3, ...Array.from(comment.hunk.matchAll(/`+/g), match => match[0].length + 1)))
  return `## User Comment ${index}\nFile: ${comment.path}\nSide: ${comment.side}\nLines: ${range}\n${source}\nDiff hunk:\n${fence}diff\n${comment.hunk}\n${fence}\nComment:\n${comment.body}`
}
