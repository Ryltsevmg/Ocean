/** Shared composer formatting of line review comments. */
import { describe, expect, it } from 'vitest'
import { formatReviewComment, reviewQuoteSummary, reviewRange } from '../src/review-comment.ts'

const comment = { path: 'src/app/main.ts', side: 'R' as const, startLine: 12, endLine: 14, body: 'Keep it.' }

describe('review comment formatting', () => {
  it('names one line or a range and describes the composer quote', () => {
    expect(reviewRange(comment)).toBe('R12–14')
    expect(reviewRange({ ...comment, side: 'L', endLine: 12 })).toBe('L12')
    expect(reviewQuoteSummary(comment)).toEqual({ label: 'main.ts R12–14', title: 'src/app/main.ts', detail: 'R12–14', body: 'Keep it.' })
    expect(reviewQuoteSummary({ ...comment, path: 'a.ts' })).toMatchObject({ label: 'a.ts R12–14', title: 'a.ts' })
  })

  it('places the owner source before the hunk and grows the fence around backticks', () => {
    expect(formatReviewComment({ ...comment, endLine: 12, hunk: '@@ -1 +1 @@\n+kept' }, 3, 'Source: Review · turn 7')).toBe([
      '## User Comment 3', 'File: src/app/main.ts', 'Side: R', 'Lines: 12', 'Source: Review · turn 7',
      'Diff hunk:', '```diff', '@@ -1 +1 @@\n+kept', '```', 'Comment:', 'Keep it.',
    ].join('\n'))
    expect(formatReviewComment({ ...comment, hunk: '```' }, 1, 'Source: Local (staged)'))
      .toContain('Lines: 12-14\nSource: Local (staged)\nDiff hunk:\n````diff\n```\n````')
  })
})
