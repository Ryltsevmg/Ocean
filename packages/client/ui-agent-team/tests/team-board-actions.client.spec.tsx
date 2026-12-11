// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { SessionId } from '@ocean/ocean-session/types'
import type { TeamDraftView, TeamProjection, TeamTaskId, TeamTaskView as TeamTask } from '@ocean/ocean-agent-team/client'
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
  value?: TeamProjection
  catalog?: NonNullable<Projections[SessionId]>['values']['subagentCatalog']
  readTaskDraft?: TeamBoardProps['readTaskDraft']
} = {}) {
  const byId: Record<SessionId, SessionSummary> = { [SESSION]: summary(SESSION) }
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
    reassignTask: vi.fn<(taskId: TeamTaskId, owner: SessionId, expectedRevision: number) => Promise<string | null>>()
      .mockResolvedValue(null),
    editTaskCriterion: vi.fn<(taskId: TeamTaskId, description: string, expectedRevision: number) => Promise<string | null>>()
      .mockResolvedValue(null),
    readTaskDraft: options.readTaskDraft ?? vi.fn<(taskId: TeamTaskId) => Promise<TeamDraftView | null>>().mockResolvedValue(null),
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

describe('TeamBoard card actions', () => {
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
    const b = bench({ readTaskDraft: readTaskDraft as unknown as TeamBoardProps['readTaskDraft'] })
    render(<TeamBoard {...b.props} />)
    fireEvent.click(screen.getByRole('button', { name: new RegExp(task.subject, 'u') }))
    await vi.waitFor(() => { expect(readTaskDraft).toHaveBeenCalled() })
    expect(screen.queryByRole('status')).toBeNull()
    expect(document.querySelector('[data-team-task-actions]')).toBeTruthy()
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
    // A saved criterion closes the editor; Escape cancels without a call.
    expect(within(details()).queryByLabelText(zh['criterion.label'])).toBeNull()
    fireEvent.click(within(details()).getByRole('button', { name: zh['criterion.edit'] }))
    const reopened = within(details()).getByLabelText(zh['criterion.label']) as HTMLTextAreaElement
    fireEvent.change(reopened, { target: { value: 'Discard me' } })
    fireEvent.keyDown(reopened, { key: 'Escape' })
    expect(within(details()).queryByLabelText(zh['criterion.label'])).toBeNull()
    expect(b.actions.editTaskCriterion).toHaveBeenCalledTimes(1)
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

  it('labels reassignment candidates by catalog name, then label, then id', () => {
    const b = bench({
      catalog: [
        { id: WORKER, createdAt: 1, mode: 'continuable', label: 'Worker label', name: 'worker' },
        { id: OTHER, createdAt: 2, mode: 'continuable', label: 'Other label' },
        { id: 'bare-id' as SessionId, createdAt: 3, mode: 'continuable', label: '' },
      ],
    })
    render(<TeamBoard {...b.props} />)
    expand()
    fireEvent.click(within(details()).getByRole('button', { name: zh['reassign.action'] }))
    const list = details().querySelector('[data-team-task-assignees]') as HTMLElement
    expect(within(list).getByRole('button', { name: 'worker' })).toBeTruthy()
    expect(within(list).getByRole('button', { name: 'Other label' })).toBeTruthy()
    expect(within(list).getByRole('button', { name: 'bare-id' })).toBeTruthy()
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
    // The save button closes the editor; reopening clears the reported failure.
    expect(within(details()).queryByLabelText(zh['criterion.label'])).toBeNull()
    fireEvent.click(within(details()).getByRole('button', { name: zh['criterion.edit'] }))
    expect(screen.queryByRole('alert')).toBeNull()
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
