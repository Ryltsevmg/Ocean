// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { SessionId } from '@ocean/ocean-session/types'
import type { TeamDraftView, TeamPullRecord, TeamProjection, TeamTaskId, TeamTaskView as TeamTask } from '@ocean/ocean-agent-team/client'
import type { SessionListState, SessionSummary } from '@ocean/ocean-api-session-controller/client'
import { createSnapshotStore } from '@ocean/ocean-client-store'
import { bindSnapshotSelector, makeTranslate } from '@ocean/ocean-client-test-runtime'
import { zh as commonZh } from '@ocean/ocean-client-locale/src/locales/zh.ts'
import { TeamBoard, type TeamBoardProps } from '../src/client/TeamBoard.tsx'
import { zh } from '../src/client/locales.ts'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const SESSION = 'root-session-id' as SessionId
const WORKER = 'worker-id' as SessionId
const OTHER = 'other-id' as SessionId
const TASK_1 = 'task-1' as TeamTaskId
const task: TeamTask = {
  id: TASK_1,
  revision: 3,
  subject: 'Implement runtime',
  description: 'Build the Team runtime',
  status: 'in_progress',
  ownerId: WORKER,
  ownerName: 'worker',
  blockedBy: [],
  writeScopes: [],
  ready: true,
  writeScopeWarnings: [],
}
const team: TeamProjection = { enabled: true, tasks: [task] }
type Projections = SessionListState['projectionsBySession']

function summary(id: SessionId): SessionSummary {
  return { id, displayTitle: id, running: false, retainedBy: {}, blank: false, updatedAt: 0 }
}

function bench(options: {
  coordinator?: boolean
  value?: TeamProjection
  catalog?: NonNullable<Projections[SessionId]>['values']['subagentCatalog']
  readTaskDraft?: TeamBoardProps['readTaskDraft']
} = {}) {
  const byId: Record<SessionId, SessionSummary> = { [SESSION]: summary(SESSION) }
  if (options.coordinator) byId[SESSION] = { ...summary(SESSION), projectionValues: { agentPreset: 'teamwork-coordinator' } }
  const sessions = createSnapshotStore<SessionListState>({
    ids: Object.keys(byId) as SessionId[], byId, phase: 'ready',
    projectionsBySession: {
      [SESSION]: {
        state: 'ready', error: null,
        values: {
          agentTeam: options.value ?? team,
          ...(options.catalog === undefined ? {} : { subagentCatalog: options.catalog }),
        },
      },
    },
  })
  const actions = {
    openOwnerChat: vi.fn<TeamBoardProps['openOwnerChat']>(),
    reconcileCommit: vi.fn<TeamBoardProps['reconcileCommit']>().mockResolvedValue(null),
    stopWriter: vi.fn<TeamBoardProps['stopWriter']>().mockResolvedValue(null),
    pullRequest: vi.fn<TeamBoardProps['pullRequest']>(),
    reassignTask: vi.fn<(taskId: TeamTaskId, owner: SessionId, expectedRevision: number) => Promise<string | null>>()
      .mockResolvedValue(null),
    editTaskCriterion: vi.fn<(taskId: TeamTaskId, description: string, expectedRevision: number) => Promise<string | null>>()
      .mockResolvedValue(null),
    readGoalReport: vi.fn<TeamBoardProps['readGoalReport']>().mockResolvedValue(null),
    launchSpecialist: vi.fn<TeamBoardProps['launchSpecialist']>().mockResolvedValue(null),
    readHistory: vi.fn<TeamBoardProps['readHistory']>().mockResolvedValue(null),
    readRecovery: vi.fn<TeamBoardProps['readRecovery']>().mockResolvedValue(null),
    readUsage: vi.fn<TeamBoardProps['readUsage']>().mockResolvedValue(null),
    readTaskDraft: options.readTaskDraft ?? vi.fn<(taskId: TeamTaskId) => Promise<TeamDraftView | null>>()
      .mockResolvedValue({ taskId: TASK_1, taskRevision: 3, confirmed: false }),
  }
  const props = {
    sessionId: SESSION,
    useProjection: ((_key: 'agentTeam', selector?: (value: TeamProjection | undefined) => unknown) =>
      bindSnapshotSelector(sessions)((state) => {
        const value = state.projectionsBySession[SESSION]?.values.agentTeam
        return selector === undefined ? value : selector(value)
      })) as TeamBoardProps['useProjection'],
    useSessions: bindSnapshotSelector(sessions),
    ...actions,
    t: makeTranslate(zh, commonZh),
  } as TeamBoardProps & typeof actions
  return { props, sessions, actions }
}

function revise(sessions: ReturnType<typeof bench>['sessions']): void {
  const state = sessions.getSnapshot()
  const snapshot = state.projectionsBySession[SESSION]!
  const agentTeam = { enabled: true, tasks: [{ ...task, revision: 4, description: 'theirs' }] }
  sessions.set({ ...state, projectionsBySession: {
    ...state.projectionsBySession,
    [SESSION]: { ...snapshot, values: { ...snapshot.values, agentTeam } },
  } })
}

function expand(): HTMLElement {
  const row = screen.getByRole('button', { name: new RegExp(task.subject, 'u') })
  fireEvent.click(row)
  return row
}

function details(): HTMLElement {
  return document.querySelector<HTMLElement>('[data-team-task-details]')!
}

function acceptanceView(stale: boolean): TeamDraftView {
  return {
    taskId: TASK_1,
    taskRevision: 3,
    draft: {
      revision: 1, taskId: TASK_1, taskRevision: 3, authorId: WORKER, authorName: 'worker', snapshot: 'done',
    },
    assignment: {
      revision: 1, taskId: TASK_1, taskRevision: 3, draftRevision: 1,
      reviewerId: OTHER, reviewerName: 'other', stale,
    },
    acceptance: {
      taskId: TASK_1, taskRevision: 3, draftRevision: 1, assignmentRevision: 1, decision: 'accept',
      acceptedBy: SESSION, acceptedByName: 'lead', summary: 'ok', stale,
    },
    confirmed: false,
  }
}

const headSha = 'b'.repeat(40)
const checkout = {
  taskId: TASK_1, taskRevision: 2, ownerId: WORKER, repository: '/repo', path: '/checkout',
  branch: 'codex/team-' + 'a'.repeat(32), baseSha: 'a'.repeat(40), headSha,
}
const pull: TeamPullRecord = {
  taskId: TASK_1, taskRevision: 3, repository: 'org/project', base: 'main', headSha,
  phase: 'tracking', status: { number: 17, headSha, state: 'open', ci: 'passed', checks: ['unit · passed'] },
}
const complete: TeamTask = { ...task, status: 'completed', worktree: checkout }

describe('TeamBoard pull requests', () => {
  it('publishes only after entering a destination and confirming the checkout commit', async () => {
    const b = bench({ value: { enabled: true, tasks: [complete] } })
    b.actions.pullRequest.mockResolvedValueOnce(pull)
    render(<TeamBoard {...b.props} />)
    expand()
    fireEvent.click(screen.getByText(zh['pr.prepare']))
    fireEvent.click(screen.getByText(zh['pr.cancel']))
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(b.actions.pullRequest).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText(zh['pr.prepare']))
    const publish = screen.getByRole('button', { name: zh['pr.publish'] })
    expect(publish.hasAttribute('disabled')).toBe(true)
    const repository = screen.getByLabelText(zh['pr.repository'])
    fireEvent.change(repository, { target: { value: 'org/..' } })
    fireEvent.change(screen.getByLabelText(zh['pr.base']), { target: { value: 'main' } })
    expect(publish.hasAttribute('disabled')).toBe(true)
    fireEvent.change(repository, { target: { value: 'org/project' } })
    expect(b.actions.pullRequest).not.toHaveBeenCalled()
    fireEvent.click(publish)
    expect((await screen.findByRole('link', { name: zh['pr.files'] })).getAttribute('href'))
      .toBe('https://github.com/org/project/pull/17/files')
    expect(screen.getByText('unit · passed')).toBeTruthy()
    expect(b.actions.pullRequest).toHaveBeenCalledExactlyOnceWith({
      action: 'publish', repository: 'org/project', base: 'main', expectedRevision: 3, taskId: TASK_1, expectedSha: headSha,
    })
  })

  it('keeps the destination editable after a preflight failure with no recorded intent', async () => {
    const b = bench({ value: { enabled: true, tasks: [complete] } })
    b.actions.pullRequest.mockResolvedValueOnce('repository not found').mockResolvedValueOnce(pull)
    render(<TeamBoard {...b.props} />)
    expand()
    fireEvent.click(screen.getByText(zh['pr.prepare']))
    fireEvent.change(screen.getByLabelText(zh['pr.repository']), { target: { value: 'org/wrong' } })
    fireEvent.change(screen.getByLabelText(zh['pr.base']), { target: { value: 'main' } })
    fireEvent.click(screen.getByText(zh['pr.publish']))
    expect((await screen.findByRole('alert')).textContent).toContain('repository not found')
    fireEvent.click(screen.getByText(zh['pr.prepare']))
    const input = screen.getByLabelText(zh['pr.repository']) as HTMLInputElement
    expect(input.value).toBe('org/wrong')
    fireEvent.change(input, { target: { value: 'org/project' } })
    expect(b.actions.pullRequest).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByText(zh['pr.publish']))
    await screen.findByText(zh['pr.tracking'])
    expect(b.actions.pullRequest.mock.calls[1]?.[0].repository).toBe('org/project')
  })

  it.each(['publishing', 'creating', 'merging', 'changed', 'closed', 'merged'] as const)(
    'only offers a status check for %s',
    async (phase) => {
      const value = { ...pull, phase }
      const b = bench({ value: { enabled: true, tasks: [{ ...complete, pull: value }] } })
      b.actions.pullRequest.mockResolvedValueOnce('not confirmed')
      render(<TeamBoard {...b.props} />)
      expand()
      expect(screen.queryByText(zh['pr.prepare'])).toBeNull()
      expect(screen.queryByText(zh['pr.merge'])).toBeNull()
      expect(b.actions.pullRequest).not.toHaveBeenCalled()
      fireEvent.click(screen.getByText(zh['pr.refresh']))
      expect((await screen.findByRole('alert')).textContent).toContain('not confirmed')
      expect(b.actions.pullRequest.mock.calls.map(([input]) => input.action)).toEqual(['refresh'])
    },
  )

  it('continues a confirmed push only on explicit request without editing the destination', async () => {
    const b = bench({ value: { enabled: true, tasks: [{ ...complete, pull: { ...pull, phase: 'published' } }] } })
    b.actions.pullRequest.mockResolvedValueOnce({ ...pull, status: { ...pull.status!, ci: 'pending' } })
    render(<TeamBoard {...b.props} />)
    expand()
    fireEvent.click(screen.getByText(zh['pr.create']))
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(b.actions.pullRequest).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText(zh['pr.create']))
    await screen.findByText(zh['pr.ci.pending'])
    expect(screen.queryByText(zh['pr.merge'])).toBeNull()
    expect(b.actions.pullRequest.mock.calls[0]?.[0]).toMatchObject({ action: 'publish', repository: 'org/project', base: 'main' })
  })

  it('rejects unsafe link targets and blocks merge when checks fail', () => {
    const invalid = { ...pull, repository: 'org/../bad', status: { ...pull.status!, ci: 'failed' as const } }
    const b = bench({ value: { enabled: true, tasks: [{ ...complete, pull: invalid }] } })
    render(<TeamBoard {...b.props} />)
    expand()
    expect(screen.queryByRole('link')).toBeNull()
    expect(screen.getByText(zh['pr.ci.failed'])).toBeTruthy()
    expect(screen.queryByText(zh['pr.merge'])).toBeNull()
  })

  it('requires fresh consent for the exact PR and only reads after an unknown merge', async () => {
    const b = bench({ value: { enabled: true, tasks: [{ ...complete, pull }] } })
    b.actions.pullRequest.mockRejectedValueOnce(new Error('lost')).mockResolvedValueOnce({ ...pull, phase: 'merged' })
    render(<TeamBoard {...b.props} />)
    expand()
    fireEvent.click(screen.getByText(zh['pr.merge']))
    fireEvent.click(screen.getByText(zh['pr.cancel']))
    expect(b.actions.pullRequest).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText(zh['pr.merge']))
    fireEvent.click(screen.getByText(zh['pr.confirm']))
    await screen.findByRole('alert')
    expect(screen.queryByText(zh['pr.merge'])).toBeNull()
    expect(b.actions.pullRequest).toHaveBeenCalledExactlyOnceWith({
      action: 'merge', repository: 'org/project', base: 'main', expectedRevision: 3,
      taskId: TASK_1, expectedSha: headSha, expectedNumber: 17,
    })
    fireEvent.click(screen.getByText(zh['pr.refresh']))
    await screen.findByText(zh['pr.merged'])
    expect(b.actions.pullRequest.mock.calls.map(([input]) => input.action)).toEqual(['merge', 'refresh'])
  })

  it('loads accepted evidence only on expansion, even with the board disabled', async () => {
    const b = bench({ value: { enabled: false, tasks: [], reportSeq: 42 } })
    b.actions.readGoalReport.mockResolvedValueOnce({
      original: 'start', objective: 'revised goal', seq: 42,
      results: [{
        id: TASK_1, subject: 'verify', originalCriteria: 'first', criteria: 'second', taskRevision: 5, draftRevision: 3,
        evidence: 'both pass', reviewer: 'QA', verdict: 'verified', summary: 'accepted', limitations: 'local only',
        userDecisions: 'defer publication',
      }],
    })
    render(<TeamBoard {...b.props} />)
    expect(b.actions.readGoalReport).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText(zh['report.title']))
    fireEvent.click(await screen.findByText(/verify/))
    expect(screen.getByText('both pass')).toBeTruthy()
    expect(screen.getByText('local only')).toBeTruthy()
    expect(screen.getByText('defer publication')).toBeTruthy()
  })

  it('reads history on demand and never labels a merge intent or an unconfirmed journal as success', async () => {
    const b = bench()
    const rows = [
      { seq: 4, time: 4000, kind: 'merging' },
      { seq: 3, time: 3000, kind: 'tracking', revision: 7 },
    ] as const
    b.actions.readHistory.mockResolvedValueOnce({ confirmed: true, rows }).mockResolvedValueOnce({ confirmed: false, rows })
    render(<TeamBoard {...b.props} />)
    expand()
    expect(b.actions.readHistory).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText(zh['history.title']))
    const latest = await screen.findByText(zh['history.latest'])
    expect(latest.parentElement!.textContent).toContain(zh['pr.tracking'])
    expect(latest.parentElement!.textContent).toContain(zh['history.revision'].replace('{revision}', '7'))
    expect(screen.queryByText(zh['pr.merged'])).toBeNull()
    expect(screen.getByText(zh['pr.merging'])).toBeTruthy()
    fireEvent.click(screen.getByText(zh['history.refresh']))
    await screen.findByText(zh['history.unconfirmed'])
    expect(screen.queryByText(zh['history.latest'])).toBeNull()
    fireEvent.click(screen.getByText(zh['history.refresh']))
    await screen.findByText(zh.unavailable)
    expect(screen.queryByText(zh['pr.tracking'])).toBeNull()
  })

  it('suggests manual cleanup only after a quiet, clean completion and withdraws it on refresh', async () => {
    const b = bench({ value: { enabled: true, tasks: [complete] } })
    const snapshot = {
      paused: false, stopping: false,
      tasks: [{ id: TASK_1, revision: 3, phase: 'completed', checkout: 'clean' }],
      members: [{ id: WORKER, phase: 'idle', activeJobs: 0, uncertainJobs: 0 }],
    } as const
    b.actions.readRecovery.mockResolvedValueOnce(snapshot)
      .mockResolvedValueOnce({ ...snapshot, tasks: [{ ...snapshot.tasks[0], checkout: 'dirty' }] })
      .mockResolvedValueOnce({ ...snapshot, members: [{ ...snapshot.members[0], activeJobs: 1 }] })
    render(<TeamBoard {...b.props} />)
    const title = screen.getByText(zh['recovery.title'])
    fireEvent.click(title)
    const report = within(title.parentElement!)
    await report.findByText(zh['recovery.cleanup'])
    fireEvent.click(report.getByRole('button'))
    await report.findByText(zh['recovery.dirty'], { exact: false })
    expect(report.queryByText(zh['recovery.cleanup'])).toBeNull()
    fireEvent.click(report.getByRole('button'))
    await report.findByText(zh['recovery.clean'], { exact: false })
    expect(report.queryByText(zh['recovery.cleanup'])).toBeNull()
  })

  it('shows unknown jobs, changed worktrees and stale recovery rows separately', async () => {
    const b = bench()
    b.actions.readRecovery.mockResolvedValueOnce({
      paused: true, stopping: true,
      tasks: [{ id: TASK_1, revision: 3, phase: 'attention', reason: 'owner', checkout: 'dirty' }],
      members: [{ id: WORKER, phase: 'offline', activeJobs: 0, uncertainJobs: 1 }],
    }).mockResolvedValueOnce({ paused: false, stopping: false, tasks: [], members: [] })
    render(<TeamBoard {...b.props} />)
    expect(b.actions.readRecovery).not.toHaveBeenCalled()
    const title = screen.getByText(zh['recovery.title'])
    fireEvent.click(title)
    const report = within(title.parentElement!)
    await report.findByText(zh['teamStop.stopping'])
    expect(title.parentElement!.textContent).toContain(zh['recovery.dirty'])
    expect(title.parentElement!.textContent).toContain(zh['recovery.offline'])
    fireEvent.click(report.getByRole('button'))
    await report.findByText(zh['draft.outdated'])
    fireEvent.click(report.getByRole('button'))
    await report.findByText(zh.unavailable)
  })

  it('keeps PR checks separate from late and failed usage reads when reopening the report', async () => {
    const b = bench({
      value: { enabled: true, tasks: [{ ...complete, pull }] },
      catalog: [{ id: WORKER, createdAt: 1, mode: 'continuable', label: 'Engineer' }],
    })
    const first = Promise.withResolvers<null>()
    const totals = { knownTokens: 5, requests: 1, unknownRequests: 0, activeMs: 40, wallMs: 60, incomplete: false }
    b.actions.readUsage.mockReturnValueOnce(first.promise).mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ ...totals, members: [{ ...totals, unavailable: false, id: WORKER }] })
    render(<TeamBoard {...b.props} />)
    expand()
    const report = screen.getByText(zh['usage.title'])
    fireEvent.click(report)
    await vi.waitFor(() => { expect(b.actions.readUsage).toHaveBeenCalledOnce() })
    fireEvent.click(report)
    await vi.waitFor(() => { expect(within(report.parentElement!).queryByRole('button')).toBeNull() })
    fireEvent.click(report)
    await screen.findByRole('alert')
    fireEvent.click(within(report.parentElement!).getByRole('button'))
    await screen.findByText('Engineer')
    await act(async () => { first.resolve(null); await first.promise })
    expect(screen.getByText('Engineer')).toBeTruthy()
    expect(screen.getByText(zh['pr.merge'])).toBeTruthy()
    expect(b.actions.pullRequest).not.toHaveBeenCalled()
  })

  it('drops merge consent when the remote head changes', () => {
    const b = bench({ value: { enabled: true, tasks: [{ ...complete, pull }] } })
    render(<TeamBoard {...b.props} />)
    expand()
    fireEvent.click(screen.getByText(zh['pr.merge']))
    const state = b.sessions.getSnapshot()
    const root = state.projectionsBySession[SESSION]!
    const changed = { ...pull, status: { ...pull.status!, headSha: 'd'.repeat(40) } }
    const agentTeam = { enabled: true, tasks: [{ ...complete, pull: changed }] }
    act(() => {
      b.sessions.set({ ...state, projectionsBySession: {
        [SESSION]: { ...root, values: { ...root.values, agentTeam } },
      } })
    })
    expect(screen.getByText(zh['pr.changed'])).toBeTruthy()
    expect(screen.queryByText(zh['pr.confirm'])).toBeNull()
    expect(screen.queryByText(zh['pr.merge'])).toBeNull()
    expect(b.actions.pullRequest).not.toHaveBeenCalled()
  })

  it.each([
    { ...task, worktree: checkout }, { ...task, status: 'completed' as const }, { ...complete, worktree: { ...checkout, commitPendingSha: headSha } },
  ])('hides publication outside a completed and confirmed checkout', (candidate) => {
    const b = bench({ value: { enabled: true, tasks: [candidate] } })
    render(<TeamBoard {...b.props} />)
    expand()
    expect(screen.queryByText(zh['pr.prepare'])).toBeNull()
  })
})

describe('TeamBoard card actions', () => {
  it('loads known usage on demand and separates incomplete and missing reports', async () => {
    const b = bench()
    const totals = { knownTokens: 123, requests: 4, unknownRequests: 1, activeMs: 8000, wallMs: 5100, incomplete: true }
    b.actions.readUsage.mockResolvedValueOnce({
      ...totals, members: [{ ...totals, unavailable: false, id: SESSION }, { unavailable: true, id: OTHER }],
    })
    render(<TeamBoard {...b.props} />)
    expect(b.actions.readUsage).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText(zh['usage.title']))
    await screen.findByText(zh['usage.missing'])
    expect(screen.getAllByText(/123/u)).toHaveLength(2)
    expect(screen.getAllByText(/5[.,]1/u)).toHaveLength(2)
    fireEvent.click(screen.getByText(zh['draft.refresh']))
    await screen.findByRole('alert')
    expect(screen.queryByText(/123/u)).toBeNull()
  })

  it('reads the draft when the card opens and shows the stale acceptance marker without hiding the read semantics', async () => {
    const readTaskDraft = vi.fn<(taskId: TeamTaskId) => Promise<TeamDraftView | null>>().mockResolvedValue(acceptanceView(true))
    const b = bench({ readTaskDraft })
    render(<TeamBoard {...b.props} />)
    const row = expand()
    await vi.waitFor(() => { expect(screen.getByRole('status').textContent).toBe(zh['draft.stale']) })
    expect(readTaskDraft).toHaveBeenCalledWith(TASK_1)
    expect(within(details()).queryByText('confirmed')).toBeNull()
    fireEvent.click(row)
    readTaskDraft.mockResolvedValueOnce(acceptanceView(false))
    fireEvent.click(row)
    await vi.waitFor(() => { expect(screen.queryByRole('status')).toBeNull() })
    expect(readTaskDraft).toHaveBeenCalledTimes(2)
  })

  it('keeps the marker away when the read fails or reports a current acceptance', async () => {
    const readTaskDraft = vi.fn<(taskId: TeamTaskId) => Promise<null>>().mockRejectedValue(new Error('read failed'))
    const b = bench({ readTaskDraft })
    render(<TeamBoard {...b.props} />)
    fireEvent.click(screen.getByRole('button', { name: new RegExp(task.subject, 'u') }))
    await vi.waitFor(() => { expect(readTaskDraft).toHaveBeenCalled() })
    expect(screen.queryByRole('status')).toBeNull()
    expect(document.querySelector('[data-team-task-actions]')).toBeTruthy()
  })

  it('refreshes an open decision on a later review without losing the criterion editor', async () => {
    const readTaskDraft = vi.fn<TeamBoardProps['readTaskDraft']>()
      .mockResolvedValueOnce(acceptanceView(false)).mockResolvedValue(acceptanceView(true))
    const b = bench({ readTaskDraft })
    render(<TeamBoard {...b.props} />)
    expand()
    await screen.findByText('ok')
    fireEvent.click(screen.getByText(zh['criterion.edit']))
    const state = b.sessions.getSnapshot()
    const snapshot = state.projectionsBySession[SESSION]!
    act(() => {
      b.sessions.set({ ...state, projectionsBySession: {
        [SESSION]: { ...snapshot, values: { ...snapshot.values, agentTeam: { ...team, draftSeq: 42 } } },
      } })
    })
    expect(await screen.findByText(zh['draft.stale'])).toBeTruthy()
    expect(screen.getByLabelText(zh['criterion.label'])).toBeTruthy()
  })

  it.each(['review', 'handoff'] as const)('confirms %s against the displayed assignment and commit', async (action) => {
    const b = bench({ coordinator: true, value: { enabled: true, tasks: [{ ...task, worktree: checkout }] },
      readTaskDraft: async () => acceptanceView(false) })
    b.actions.launchSpecialist.mockResolvedValueOnce('expired')
    render(<TeamBoard {...b.props} />)
    expand()
    const label = zh[action === 'review' ? 'launch.review' : 'launch.handoff']
    fireEvent.click(await screen.findByText(label))
    fireEvent.click(screen.getByText(zh['pr.cancel']))
    expect(b.actions.launchSpecialist).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText(label))
    fireEvent.click(screen.getByText(zh['launch.confirm']))
    expect(b.actions.launchSpecialist).toHaveBeenCalledExactlyOnceWith({
      action, taskId: TASK_1, expectedRevision: 3, expectedSha: headSha, draftRevision: 1, assignmentRevision: 1,
    })
    expect((await screen.findByRole('alert')).textContent).toContain('expired')
  })

  it('confirms the task and writer before stopping and reports a lost reply', async () => {
    const worktree = { ownerId: WORKER, taskId: TASK_1, taskRevision: 3, branch: 'codex/test', repository: '/repo',
      baseSha: 'a'.repeat(40), headSha: 'b'.repeat(40), path: '/repo/.git/test' }
    const b = bench({ value: { enabled: true, tasks: [{ ...task, worktree }] } })
    b.actions.stopWriter.mockResolvedValueOnce('lost reply')
    render(<TeamBoard {...b.props} />)
    expand()
    fireEvent.click(screen.getByText(zh['writer.stop']))
    expect(screen.getByText(zh['writer.warn'].replace('{owner}', 'worker').replace('{task}', task.subject))).toBeTruthy()
    fireEvent.click(screen.getByText(zh['pr.cancel']))
    expect(b.actions.stopWriter).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText(zh['writer.stop']))
    fireEvent.click(screen.getByText(zh['writer.confirm']))
    expect(b.actions.stopWriter).toHaveBeenCalledExactlyOnceWith(TASK_1, 3)
    expect((await screen.findByRole('alert')).textContent).toContain('lost reply')
  })

  it('flags an unconfirmed ref change even with checkout details collapsed', async () => {
    const worktree = { ownerId: WORKER, taskId: TASK_1, taskRevision: 3, branch: 'codex/test', repository: '/repo',
      baseSha: 'a'.repeat(40), headSha: 'b'.repeat(40), path: '/repo/.git/test', commitPendingSha: 'c'.repeat(40) }
    const b = bench({ value: { enabled: true, tasks: [{ ...task, worktree }] } })
    render(<TeamBoard {...b.props} />)
    expand()
    const warning = await screen.findByRole('alert')
    expect(warning.textContent).toContain(zh['checkout.pending'])
    expect(warning.textContent).toContain(worktree.commitPendingSha)
    b.actions.reconcileCommit.mockResolvedValueOnce('index mismatch')
    fireEvent.click(screen.getByText(zh['checkout.verify']))
    expect(b.actions.reconcileCommit).toHaveBeenCalledExactlyOnceWith(TASK_1, 3)
    expect(await screen.findByText(/index mismatch/)).toBeDefined()
  })

  it('shows the verified checkout and keeps the accepted draft current after completion', async () => {
    const worktree = { ownerId: WORKER, taskId: TASK_1, taskRevision: 3, branch: 'codex/test', repository: '/repo',
      baseSha: 'a'.repeat(40), headSha: 'b'.repeat(40), path: '/repo/.git/test', pullRequest: 'https://example.org/pull/1' }
    const b = bench({
      value: { enabled: true, tasks: [{ ...task, revision: 4, status: 'completed', worktree }] },
      readTaskDraft: async () => ({ ...acceptanceView(false), taskRevision: 4 }),
    })
    render(<TeamBoard {...b.props} />)
    expand()
    await screen.findByText('done')
    expect(screen.queryByText(new RegExp(zh['draft.outdated'], 'u'))).toBeNull()
    for (const text of [worktree.path, worktree.headSha, worktree.baseSha, worktree.pullRequest]) {
      expect(screen.getByText(text)).toBeTruthy()
    }
  })

  it('keeps edits on a revision change and requires explicit reconciliation before saving once', async () => {
    const b = bench()
    render(<TeamBoard {...b.props} />)
    expand()
    fireEvent.click(screen.getByText(zh['criterion.edit']))
    const editor = screen.getByLabelText(zh['criterion.label']) as HTMLTextAreaElement
    fireEvent.change(editor, { target: { value: 'mine' } })
    act(() => { revise(b.sessions) })
    expect(screen.getByText('theirs')).toBeTruthy()
    expect(editor.value).toBe('mine')
    fireEvent.keyDown(editor, { key: 'Enter' })
    expect(b.actions.editTaskCriterion).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText(zh['criterion.rebase']))
    fireEvent.click(screen.getByText(zh['criterion.save']))
    fireEvent.keyDown(editor, { key: 'Enter' })
    expect(b.actions.editTaskCriterion).toHaveBeenCalledTimes(1)
    expect(b.actions.editTaskCriterion).toHaveBeenCalledWith(TASK_1, 'mine', 4)
    await vi.waitFor(() => { expect(screen.queryByLabelText(zh['criterion.label'])).toBeNull() })
  })

  it('retries an unavailable draft and shows result, review, blockers and decision', async () => {
    const readTaskDraft = vi.fn<TeamBoardProps['readTaskDraft']>().mockResolvedValueOnce(null).mockResolvedValue({
      ...acceptanceView(false),
      review: { taskId: TASK_1, taskRevision: 3, draftRevision: 1, assignmentRevision: 1,
        reviewerId: OTHER, verdict: 'check logs', blocking: ['missing evidence'], stale: false },
    })
    render(<TeamBoard {...bench({ readTaskDraft }).props} />)
    expand()
    expect(await screen.findByText(zh['draft.failed'])).toBeTruthy()
    fireEvent.click(screen.getByText(zh['draft.refresh']))
    expect(await screen.findByText('done')).toBeTruthy()
    expect(screen.getByText('check logs')).toBeTruthy()
    expect(screen.getByText('missing evidence')).toBeTruthy()
    expect(screen.getByText('ok')).toBeTruthy()
  })

  it('ignores late reads and identifies historical review facts on a newer task revision', async () => {
    const gate = Promise.withResolvers<TeamDraftView>()
    const readTaskDraft = vi.fn<TeamBoardProps['readTaskDraft']>().mockReturnValueOnce(gate.promise).mockResolvedValue({
      taskId: TASK_1, taskRevision: 4, confirmed: false,
      draft: { revision: 1, taskRevision: 3, taskId: TASK_1, authorId: WORKER, snapshot: 'prior result' },
      assignment: { revision: 1, taskRevision: 3, taskId: TASK_1, draftRevision: 1, reviewerId: OTHER, stale: true },
      review: { taskRevision: 3, taskId: TASK_1, draftRevision: 1, assignmentRevision: 1, reviewerId: OTHER,
        reviewerName: 'other', stale: true, verdict: 'historical' },
      acceptance: { taskRevision: 3, taskId: TASK_1, draftRevision: 1, assignmentRevision: 1, acceptedBy: SESSION,
        decision: 'rework', stale: true, summary: 'revise' },
    })
    const b = bench({ readTaskDraft })
    render(<TeamBoard {...b.props} />)
    expand()
    act(() => { revise(b.sessions) })
    expect(await screen.findByText('historical')).toBeTruthy()
    await act(async () => { gate.resolve(acceptanceView(false)); await gate.promise })
    expect(screen.getByText('revise')).toBeTruthy()
    expect(screen.queryByText('ok')).toBeNull()
    expect(screen.getAllByText(new RegExp(zh['draft.outdated'], 'u'))).toHaveLength(3)
  })

  it('refines the criterion on the displayed revision and reports a refused save', async () => {
    const b = bench()
    b.actions.editTaskCriterion.mockResolvedValueOnce('stale revision')
    render(<TeamBoard {...b.props} />)
    expand()
    fireEvent.click(within(details()).getByRole('button', { name: zh['criterion.edit'] }))
    const editor = within(details()).getByLabelText(zh['criterion.label']) as HTMLTextAreaElement
    expect(editor.value).toBe(task.description)
    fireEvent.change(editor, { target: { value: 'Tighter criterion' } })
    fireEvent.keyDown(editor, { key: 'Enter' })
    await vi.waitFor(() => {
      expect(screen.getByRole('alert').textContent).toBe(b.props.t('criterion.failed', { message: 'stale revision' }))
    })
    expect(b.actions.editTaskCriterion).toHaveBeenCalledWith(TASK_1, 'Tighter criterion', task.revision)
    const reopened = within(details()).getByLabelText(zh['criterion.label']) as HTMLTextAreaElement
    expect(reopened.value).toBe('Tighter criterion')
    fireEvent.keyDown(reopened, { key: 'Escape' })
    expect(within(details()).queryByLabelText(zh['criterion.label'])).toBeNull()
    expect(b.actions.editTaskCriterion).toHaveBeenCalledTimes(1)
  })

  it.each(['continuable', 'external', 'one-shot'] as const)('opens only a continuable owner from the card (%s)', (mode) => {
    const b = bench({ catalog: [{ id: WORKER, createdAt: 1, mode, label: 'Engineer' }] })
    render(<TeamBoard {...b.props} />)
    expand()
    const chat = within(details()).queryByRole('button', { name: b.props.t('open.chat.owner', { name: 'Engineer' }) })
    if (mode !== 'continuable') {
      expect(chat).toBeNull()
      return
    }
    fireEvent.click(chat!)
    expect(b.actions.openOwnerChat).toHaveBeenCalledWith({ parentSessionId: SESSION, childSessionId: WORKER, mode })
  })

  it('offers only continuable catalog members for reassignment and reports the honest boundary', async () => {
    const b = bench({
      catalog: [
        { id: WORKER, createdAt: 1, mode: 'continuable', label: 'Worker', name: 'worker' },
        { id: OTHER, createdAt: 2, mode: 'one-shot', label: 'One shot' },
        { id: 'ext-1' as SessionId, createdAt: 3, mode: 'external', label: 'External' },
      ],
    })
    render(<TeamBoard {...b.props} />)
    expand()
    const reassign = within(details()).getByRole('button', { name: zh['reassign.action'] })
    expect(reassign.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(reassign)
    const list = details().querySelector('[data-team-task-assignees]')!
    expect(list.getAttribute('role')).toBe('group')
    expect(list.getAttribute('aria-label')).toBe(zh['reassign.title'])
    expect(list.textContent).toContain('worker')
    expect(list.textContent).toContain(zh['reassign.hint'])
    expect(within(list as HTMLElement).queryByText('One shot')).toBeNull()
    expect(within(list as HTMLElement).queryByText('External')).toBeNull()
    fireEvent.keyDown(list, { key: 'Escape' })
    expect(details().querySelector('[data-team-task-assignees]')).toBeNull()
    fireEvent.click(within(details()).getByRole('button', { name: zh['reassign.action'] }))
    fireEvent.click(within(details().querySelector('[data-team-task-assignees]') as HTMLElement).getByRole('button', { name: 'worker' }))
    await vi.waitFor(() => { expect(b.actions.reassignTask).toHaveBeenCalledWith(TASK_1, WORKER, task.revision) })
    expect(details().querySelector('[data-team-task-assignees]')).toBeNull()
  })

  it('labels reassignment candidates by catalog name, then label', () => {
    const b = bench({
      catalog: [
        { id: WORKER, createdAt: 1, mode: 'continuable', label: 'Worker label', name: 'worker' },
        { id: OTHER, createdAt: 2, mode: 'continuable', label: 'Other label' },
      ],
    })
    render(<TeamBoard {...b.props} />)
    expand()
    fireEvent.click(within(details()).getByRole('button', { name: zh['reassign.action'] }))
    const list = details().querySelector('[data-team-task-assignees]') as HTMLElement
    expect(within(list).getByRole('button', { name: 'worker' })).toBeTruthy()
    expect(within(list).getByRole('button', { name: 'Other label' })).toBeTruthy()
  })

  it('reports a thrown criterion save through the save button and cancels without a second call', async () => {
    const b = bench()
    b.actions.editTaskCriterion.mockRejectedValueOnce(new Error('socket closed'))
    render(<TeamBoard {...b.props} />)
    expand()
    fireEvent.click(within(details()).getByRole('button', { name: zh['criterion.edit'] }))
    const editor = within(details()).getByLabelText(zh['criterion.label']) as HTMLTextAreaElement
    fireEvent.change(editor, { target: { value: 'Edited criterion' } })
    fireEvent.click(within(details()).getByRole('button', { name: zh['criterion.save'] }))
    await vi.waitFor(() => {
      expect(screen.getByRole('alert').textContent).toBe(b.props.t('criterion.failed', { message: 'socket closed' }))
    })
    expect(b.actions.editTaskCriterion).toHaveBeenCalledWith(TASK_1, 'Edited criterion', task.revision)
    expect(editor.isConnected).toBe(true)
    expect(editor.value).toBe('Edited criterion')
    fireEvent.click(within(details()).getByRole('button', { name: zh['criterion.cancel'] }))
    expect(within(details()).queryByLabelText(zh['criterion.label'])).toBeNull()
    expect(b.actions.editTaskCriterion).toHaveBeenCalledTimes(1)
  })

  it('reports a thrown reassignment whose rejection is not an Error by its string form', async () => {
    const b = bench({
      catalog: [{ id: OTHER, createdAt: 1, mode: 'continuable', label: 'Other', name: 'other' }],
    })
    b.actions.reassignTask.mockRejectedValueOnce('hard refusal')
    render(<TeamBoard {...b.props} />)
    expand()
    fireEvent.click(within(details()).getByRole('button', { name: zh['reassign.action'] }))
    fireEvent.click(within(details().querySelector('[data-team-task-assignees]') as HTMLElement)
      .getByRole('button', { name: 'other' }))
    await vi.waitFor(() => {
      expect(screen.getByRole('alert').textContent).toBe(b.props.t('reassign.failed', { message: 'hard refusal' }))
    })
    expect(b.actions.reassignTask).toHaveBeenCalledWith(TASK_1, OTHER, task.revision)
  })

  it('keeps the reassignment chooser open for keys other than Escape', () => {
    const b = bench({
      catalog: [{ id: OTHER, createdAt: 1, mode: 'continuable', label: 'Other', name: 'other' }],
    })
    render(<TeamBoard {...b.props} />)
    expand()
    fireEvent.click(within(details()).getByRole('button', { name: zh['reassign.action'] }))
    const list = details().querySelector('[data-team-task-assignees]')!
    fireEvent.keyDown(list, { key: 'Tab' })
    expect(details().querySelector('[data-team-task-assignees]')).not.toBeNull()
  })

  it('shows a refused reassignment as an operation failure', async () => {
    const b = bench({
      catalog: [{ id: OTHER, createdAt: 1, mode: 'continuable', label: 'Other', name: 'other' }],
    })
    b.actions.reassignTask.mockResolvedValueOnce('TEAM_TASK_BLOCKED')
    render(<TeamBoard {...b.props} />)
    expand()
    fireEvent.click(within(details()).getByRole('button', { name: zh['reassign.action'] }))
    fireEvent.click(within(details().querySelector('[data-team-task-assignees]') as HTMLElement).getByRole('button', { name: 'other' }))
    await vi.waitFor(() => {
      expect(screen.getByRole('alert').textContent).toBe(b.props.t('reassign.failed', { message: 'TEAM_TASK_BLOCKED' }))
    })
    expect(b.actions.reassignTask).toHaveBeenCalledWith(TASK_1, OTHER, task.revision)
  })

  it('hides the reassign action without continuable candidates and keeps the criterion action', () => {
    const b = bench({ catalog: [{ id: OTHER, createdAt: 1, mode: 'one-shot', label: 'One shot' }] })
    const view = render(<TeamBoard {...b.props} />)
    fireEvent.click(screen.getByRole('button', { name: new RegExp(task.subject, 'u') }))
    const actions = view.container.querySelector('[data-team-task-actions]')!
    expect(within(actions as HTMLElement).getByRole('button', { name: zh['criterion.edit'] })).toBeTruthy()
    expect(within(actions as HTMLElement).queryByRole('button', { name: zh['reassign.action'] })).toBeNull()
  })

  it('reads each newly expanded card once while switching, without re-reading the previous task', async () => {
    const readTaskDraft = vi.fn<(taskId: TeamTaskId) => Promise<TeamDraftView | null>>().mockResolvedValue(acceptanceView(true))
    const b = bench({
      readTaskDraft,
      value: { ...team, tasks: [task, { ...task, id: 'task-2' as TeamTaskId, subject: 'Second task' }] },
    })
    render(<TeamBoard {...b.props} />)
    fireEvent.click(screen.getByRole('button', { name: new RegExp(task.subject, 'u') }))
    await vi.waitFor(() => { expect(screen.getByRole('status')).toBeTruthy() })
    fireEvent.click(screen.getByRole('button', { name: new RegExp('Second task', 'u') }))
    expect(screen.queryByRole('status')).toBeNull()
    // The stale marks are task-bound, so the card reads its own draft at every expansion;
    // switching reads only the newly opened card and never re-reads the previous one here.
    expect(readTaskDraft).toHaveBeenCalledTimes(2)
    expect(readTaskDraft.mock.calls.map(([taskId]) => taskId)).toEqual([TASK_1, 'task-2' as TeamTaskId])
  })
})

describe('TeamBoard reports and secondary actions', () => {
  it('shows unavailable, outdated, and complete goal reports with head and absent fields', async () => {
    let b = bench({ value: { enabled: false, tasks: [], reportSeq: 42 } })
    b.actions.readGoalReport.mockResolvedValueOnce(null)
    render(<TeamBoard {...b.props} />)
    fireEvent.click(screen.getByText(zh['report.title']))
    await screen.findByText(zh.unavailable)
    cleanup()

    b = bench({ value: { enabled: false, tasks: [], reportSeq: 42 } })
    b.actions.readGoalReport.mockResolvedValueOnce({ original: 'a', objective: 'b', seq: 41, results: [] })
    render(<TeamBoard {...b.props} />)
    fireEvent.click(screen.getByText(zh['report.title']))
    await screen.findByText(zh['draft.outdated'])
    cleanup()

    b = bench({ value: { enabled: false, tasks: [], reportSeq: 42 } })
    b.actions.readGoalReport.mockResolvedValueOnce({
      original: 'start', objective: 'revised', seq: 42,
      results: [
        {
          id: TASK_1, subject: 'With head', originalCriteria: 'first', criteria: 'second', taskRevision: 5, draftRevision: 3,
          headSha: 'abc123', evidence: 'both pass', reviewer: 'QA', verdict: 'verified', summary: 'accepted',
          limitations: 'local only', userDecisions: 'defer publication',
        },
        {
          id: 'task-2' as TeamTaskId, subject: 'Without extras', originalCriteria: 'same', criteria: 'same',
          taskRevision: 5, draftRevision: 3, evidence: 'evidence', reviewer: 'QA', verdict: 'ok', summary: 'done',
        },
      ],
    })
    render(<TeamBoard {...b.props} />)
    fireEvent.click(screen.getByText(zh['report.title']))
    fireEvent.click(await screen.findByText(/With head/u))
    expect(screen.getByText(/abc123/u)).toBeTruthy()
    fireEvent.click(screen.getByText(/Without extras/u))
    expect(screen.getAllByText(zh['report.absent'])).toHaveLength(2)
    expect(screen.queryByText('local only')).toBeTruthy()
  })

  it('renders over-budget, remaining, and uncertain usage summaries', async () => {
    const totals = { knownTokens: 50, requests: 1, unknownRequests: 0, activeMs: 100, wallMs: 200, incomplete: false }
    const budget = (used = 50, tokenLimit = 100, uncertain = false) => ({
      phase: 'running' as const, used, tokenLimit, deadline: 1000, inFlight: 0, uncertain,
    })
    const b = bench()
    b.actions.readUsage
      .mockResolvedValueOnce({ ...totals, budget: budget(150), members: [] })
      .mockResolvedValueOnce({ ...totals, budget: budget(), members: [] })
      .mockResolvedValueOnce({ ...totals, budget: budget(50, 100, true), members: [] })
    render(<TeamBoard {...b.props} />)
    fireEvent.click(screen.getByText(zh['usage.title']))
    expect(await screen.findByText(b.props.t('budget.over', { n: 50 }))).toBeTruthy()
    fireEvent.click(screen.getByText(zh['draft.refresh']))
    expect(await screen.findByText(b.props.t('budget.remaining', { n: 50 }))).toBeTruthy()
    fireEvent.click(screen.getByText(zh['draft.refresh']))
    expect(await screen.findByText(zh['budget.uncertain'])).toBeTruthy()
    expect(screen.queryByText(b.props.t('budget.remaining', { n: 50 }))).toBeNull()
  })

  it('labels recovery members and runs cleanup only when the task and pull state allow it', async () => {
    type RecoveryMember = {
      readonly id: SessionId
      readonly phase: 'unknown' | 'idle' | 'offline' | 'running'
      readonly activeJobs: number
      readonly uncertainJobs: number
    }
    const members: RecoveryMember[] = [
      { id: SESSION, phase: 'idle', activeJobs: 0, uncertainJobs: 0 },
      { id: WORKER, phase: 'offline', activeJobs: 0, uncertainJobs: 0 },
      { id: OTHER, phase: 'offline', activeJobs: 0, uncertainJobs: 0 },
    ]
    const show = async (candidate: TeamTask, expectedCleanup: boolean, snapshotMembers: RecoveryMember[] = members) => {
      cleanup()
      const b = bench({
        catalog: [{ id: WORKER, createdAt: 1, mode: 'continuable', label: 'Engineer' }],
        value: { enabled: true, tasks: [candidate] },
      })
      b.actions.readRecovery.mockResolvedValueOnce({
        paused: false, stopping: false, members: snapshotMembers,
        tasks: [{ id: TASK_1, revision: 3, phase: 'completed' as const, checkout: 'clean' as const }],
      })
      render(<TeamBoard {...b.props} />)
      const title = screen.getByText(zh['recovery.title'])
      fireEvent.click(title)
      const report = within(title.parentElement!)
      await report.findByText('Engineer')
      expect(report.getByText(zh['usage.lead'])).toBeTruthy()
      expect(report.getByText(OTHER)).toBeTruthy()
      expect(Boolean(report.queryByText(zh['recovery.cleanup']))).toBe(expectedCleanup)
    }
    await show(complete, true)
    await show({ ...complete, pull: { ...pull, phase: 'merged' } }, true)
    await show({ ...complete, pull: { ...pull, phase: 'closed' } }, true)
    await show({ ...complete, pull: { ...pull, phase: 'tracking' } }, false)
    await show(complete, false, [
      { id: SESSION, phase: 'idle', activeJobs: 0, uncertainJobs: 0 },
      { id: WORKER, phase: 'offline', activeJobs: 0, uncertainJobs: 0 },
      { id: OTHER, phase: 'running', activeJobs: 0, uncertainJobs: 0 },
    ])
  })

  it('shows history actor and detail when present', async () => {
    const b = bench()
    b.actions.readHistory.mockResolvedValueOnce({
      confirmed: true,
      rows: [{ seq: 1, time: 1000, kind: 'tracking', revision: 2, actor: 'worker', detail: 'pushed branch' }],
    })
    render(<TeamBoard {...b.props} />)
    expand()
    fireEvent.click(screen.getByText(zh['history.title']))
    await vi.waitFor(() => {
      const text = document.querySelector('[data-team-history]')?.textContent ?? ''
      expect(text).toContain('pushed branch')
      expect(text).toContain('worker')
    })
  })

  it('builds writer hints from the owner id and unowned fallback', async () => {
    const { ownerName: _ownerName, ...noName } = task
    let b = bench({
      coordinator: true,
      value: { enabled: true, tasks: [{ ...noName, worktree: checkout }] },
      readTaskDraft: async () => ({ taskId: TASK_1, taskRevision: 3, confirmed: false }),
    })
    render(<TeamBoard {...b.props} />)
    expand()
    fireEvent.click(await screen.findByText(zh['launch.handoff']))
    expect(screen.getByText(b.props.t('launch.writer', { task: task.subject, owner: WORKER }))).toBeTruthy()
    cleanup()

    const { ownerId: _ownerId, ...unowned } = noName
    b = bench({
      coordinator: true,
      value: { enabled: true, tasks: [{ ...unowned, worktree: checkout }] },
      readTaskDraft: async () => ({ taskId: TASK_1, taskRevision: 3, confirmed: false }),
    })
    render(<TeamBoard {...b.props} />)
    expand()
    fireEvent.click(await screen.findByText(zh['launch.handoff']))
    expect(screen.getByText(b.props.t('launch.writer', { task: task.subject, owner: b.props.t('unowned') }))).toBeTruthy()
  })

  it('launches with zero draft and assignment revisions when none are reported', async () => {
    const b = bench({
      coordinator: true,
      value: { enabled: true, tasks: [{ ...task, worktree: checkout }] },
      readTaskDraft: async () => ({ taskId: TASK_1, taskRevision: 3, confirmed: false }),
    })
    render(<TeamBoard {...b.props} />)
    expand()
    fireEvent.click(await screen.findByText(zh['launch.handoff']))
    fireEvent.click(screen.getByText(zh['launch.confirm']))
    expect(b.actions.launchSpecialist).toHaveBeenCalledExactlyOnceWith({
      action: 'handoff', taskId: TASK_1, expectedRevision: 3, expectedSha: headSha, draftRevision: 0, assignmentRevision: 0,
    })
  })

  it('hides specialist launches for ineligible tasks', async () => {
    const b = bench({
      coordinator: true,
      value: { enabled: true, tasks: [{ ...task, worktree: checkout, status: 'completed' }] },
      readTaskDraft: async () => ({ taskId: TASK_1, taskRevision: 3, confirmed: false }),
    })
    render(<TeamBoard {...b.props} />)
    expand()
    expect(await screen.findByText(zh['draft.refresh'])).toBeTruthy()
    expect(screen.queryByText(zh['launch.handoff'])).toBeNull()
  })

  it.each(['stopping', 'stopped'] as const)('shows the handoff status for %s', (phase) => {
    const b = bench({
      value: { enabled: true, tasks: [{ ...task, handoff: { taskId: TASK_1, taskRevision: 3, ownerId: WORKER, phase } }] },
    })
    render(<TeamBoard {...b.props} />)
    expand()
    expect(screen.getByRole('status').textContent).toBe(b.props.t(phase === 'stopping' ? 'checkout.stopping' : 'checkout.stopped'))
  })

  it('shows usage beside a report for an empty board with members', async () => {
    const b = bench({
      catalog: [{ id: WORKER, createdAt: 1, mode: 'continuable', label: 'Engineer' }],
      value: { enabled: false, tasks: [], reportSeq: 42 },
    })
    render(<TeamBoard {...b.props} />)
    expect(screen.getByText(zh['usage.title'])).toBeTruthy()
    expect(screen.getByText(zh['report.title'])).toBeTruthy()
  })
})
