import { describe, expect, it } from 'vitest'
import { formatReviewComment, reviewQuoteSummary, reviewRange } from '../src/client/review-comment.ts'

describe('review comments', () => {
  it('names one line or a range and describes the composer quote', () => {
    const comment = { path: 'src/app/main.ts', side: 'R' as const, startLine: 12, endLine: 14, hunk: '', body: 'Keep it.' }
    expect(reviewRange(comment)).toBe('R12–14')
    expect(reviewRange({ ...comment, endLine: 12 })).toBe('R12')
    expect(reviewQuoteSummary(comment)).toEqual({ label: 'main.ts R12–14', title: 'src/app/main.ts', detail: 'R12–14', body: 'Keep it.' })
  })

  it('formats a Markdown reference and grows the fence around backtick-bearing hunks', () => {
    const comment = {
      path: 'src/app/main.ts', side: 'L' as const, startLine: 2, endLine: 2,
      hunk: '@@ -2,1 +2,1 @@\n-const before = ```\n+const after = ```', body: 'Explain.',
    }
    expect(formatReviewComment(comment, 3, 7)).toBe([
      '## User Comment 3', 'File: src/app/main.ts', 'Side: L', 'Lines: 2', 'Source: Review · turn 7',
      'Diff hunk:', '````diff', comment.hunk, '````', 'Comment:', 'Explain.',
    ].join('\n'))
  })
})
