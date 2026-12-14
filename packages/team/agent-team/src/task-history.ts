/** Compact task history from a validated, immutable Lead observation. */
import type { SessionEvent } from '@ocean/ocean-session'
import { draftRecord } from './projection.ts'
import type { TeamId, TeamTaskHistory, TeamTaskId } from './types.ts'

/**
 * Return task changes and review decisions without messages, file paths or draft bodies.
 * @param events - Journal validated by the Team projection at the same cursor.
 * @param inherited - Event count inherited from another session.
 * @param teamId - Selected Lead board.
 * @param id - Selected task.
 * @returns Newest records first, including unresolved intents with their original phase.
 */
export function taskHistory(events: readonly SessionEvent[], inherited: number, teamId: TeamId, id: TeamTaskId): TeamTaskHistory['rows'] {
  const rows: TeamTaskHistory['rows'][number][] = []
  for (const event of events) {
    if (event.seq < inherited) continue
    const { seq, time } = event
    switch (event.type) {
      case 'team/task': {
        const { task } = event.data
        if (event.data.teamId !== teamId || task.id !== id || task.status === 'deleted') break
        rows.push({ seq, time, kind: task.status, detail: task.description, revision: task.revision,
          ...task.ownerName && { actor: task.ownerName } })
        break
      }
      case 'team/plan': {
        if (event.data.teamId !== teamId) break
        for (const task of event.data.tasks) {
          if (task.id === id && task.status !== 'deleted') {
            rows.push({ seq, time, kind: task.status, detail: task.description, revision: task.revision })
          }
        }
        break
      }
      case 'team/draft': {
        if (event.data.teamId !== teamId) break
        const { fact } = event.data
        const record = draftRecord(fact)
        if (record.taskId !== id) break
        const base = { seq, time, revision: record.taskRevision }
        if (fact.kind === 'submit') {
          rows.push({ ...base, kind: 'result', actor: fact.draft.authorName ?? fact.draft.authorId, detail: `#${fact.draft.revision}` })
        } else if (fact.kind === 'assign') {
          rows.push({ ...base, kind: 'reviewer', actor: fact.assignment.reviewerName ?? fact.assignment.reviewerId })
        } else if (fact.kind === 'review') {
          const { reviewerName, reviewerId, verdict, blocking } = fact.review
          rows.push({ ...base, kind: 'review', actor: reviewerName ?? reviewerId, detail: [verdict, ...blocking ?? []].join('\n') })
        } else {
          const { acceptedByName, decision, summary } = fact.acceptance
          rows.push({ ...base, kind: decision, detail: summary, ...acceptedByName && { actor: acceptedByName } })
        }
        break
      }
      case 'team/worktree': {
        const { worktree } = event.data
        if (event.data.teamId === teamId && worktree.taskId === id) {
          rows.push({ seq, time, revision: worktree.taskRevision, kind: worktree.commitPendingSha ? 'pendingCommit' : 'head',
            detail: worktree.commitPendingSha ?? worktree.headSha })
        }
        break
      }
      case 'team/review-checkout': {
        const { checkout } = event.data
        if (event.data.teamId === teamId && checkout.taskId === id) rows.push({ seq, time, kind: 'checkout', detail: checkout.headSha })
        break
      }
      case 'team/handoff': {
        const { handoff } = event.data
        if (event.data.teamId === teamId && handoff.taskId === id) {
          rows.push({ seq, time, kind: handoff.phase, revision: handoff.taskRevision })
        }
        break
      }
      case 'team/pull': {
        const { pull } = event.data
        if (event.data.teamId === teamId && pull.taskId === id) {
          rows.push({ seq, time, revision: pull.taskRevision, kind: pull.phase, detail: pull.status?.headSha ?? pull.headSha })
        }
        break
      }
      default:
        // Other Session events have no task history entry.
        break
    }
  }
  return rows.reverse()
}
