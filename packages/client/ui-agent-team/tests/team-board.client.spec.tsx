// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { SessionId } from '@ocean/ocean-session/types'
import type { TeamPlanId, TeamPlanView, TeamProjection, TeamTaskId, TeamTaskView as TeamTask } from '@ocean/ocean-agent-team/client'
import type { SessionListState, SessionSummary } from '@ocean/ocean-api-session-controller/client'
import { createSnapshotStore } from '@ocean/ocean-client-store'
import { bindSnapshotSelector, makeTranslate } from '@ocean/ocean-client-test-runtime'
import { zh as commonZh } from '@ocean/ocean-client-locale/src/locales/zh.ts'
import { TeamBoard, type TeamBoardProps } from '../src/client/TeamBoard.tsx'
import { en, ru, zh } from '../src/client/locales.ts'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const SESSION = 'root-session-id' as SessionId
const WORKER = 'worker-id' as SessionId
const NESTED = 'nested-id' as SessionId
const TASK_1 = 'task-1' as TeamTaskId
const TASK_2 = 'task-2' as TeamTaskId
const task: TeamTask = {
  id: TASK_1,
  revision: 1,
  subject: 'Implement runtime',
  description: 'Build the Team runtime',
  status: 'in_progress',
  ownerId: SESSION,
  ownerName: 'lead',
  blockedBy: [],
  writeScopes: ['src'],
  ready: false,
  writeScopeWarnings: ['write scopes overlap with task-2'],
}
const team: TeamProjection = { enabled: true, tasks: [task] }
type Projections = SessionListState['projectionsBySession']

function summary(id: SessionId, title?: string): SessionSummary {
  return {
    id, ...(title === undefined ? {} : { title }), displayTitle: title ?? id,
    running: false, retainedBy: {}, blank: false, updatedAt: 0,
  }
}

function bench(options: {
  projections?: Projections
  sessionId?: SessionId
  byId?: Record<SessionId, SessionSummary>
  value?: TeamProjection
} = {}) {
  const sessionId = options.sessionId ?? SESSION
  const byId = options.byId ?? { [SESSION]: summary(SESSION) }
  const sessions = createSnapshotStore<SessionListState>({
    ids: Object.keys(byId) as SessionId[], byId, phase: 'ready',
    projectionsBySession: options.projections ?? { [SESSION]: { state: 'ready', error: null, values: { agentTeam: options.value ?? team } } },
  })
  const useProjection = ((_key: 'agentTeam', selector?: (value: TeamProjection | undefined) => unknown) =>
    bindSnapshotSelector(sessions)((state) => {
      const value = state.projectionsBySession[sessionId]?.values.agentTeam
      return selector === undefined ? value : selector(value)
    })) as TeamBoardProps['useProjection']
  const props = {
    sessionId, useProjection, openOwnerChat: vi.fn(),
    useSessions: bindSnapshotSelector(sessions),
    reassignTask: vi.fn<(taskId: TeamTaskId, owner: SessionId, expectedRevision: number) => Promise<string | null>>()
      .mockResolvedValue(null),
    editTaskCriterion: vi.fn<(taskId: TeamTaskId, description: string, expectedRevision: number) => Promise<string | null>>()
      .mockResolvedValue(null),
    readGoalReport: vi.fn<TeamBoardProps['readGoalReport']>().mockResolvedValue(null),
    launchSpecialist: vi.fn<TeamBoardProps['launchSpecialist']>().mockResolvedValue(null),
    readHistory: vi.fn<TeamBoardProps['readHistory']>().mockResolvedValue(null),
    readRecovery: vi.fn<TeamBoardProps['readRecovery']>().mockResolvedValue(null),
    readUsage: async () => null,
    reconcileCommit: vi.fn<TeamBoardProps['reconcileCommit']>().mockResolvedValue(null),
    stopWriter: vi.fn<TeamBoardProps['stopWriter']>().mockResolvedValue(null),
    pullRequest: vi.fn<TeamBoardProps['pullRequest']>(),
    readTaskDraft: vi.fn<(taskId: TeamTaskId) => Promise<null>>().mockResolvedValue(null),
    t: makeTranslate(zh, commonZh),
  } as TeamBoardProps
  return { props, sessions }
}

function setProjectionSnapshot(
  sessions: ReturnType<typeof bench>['sessions'], sessionId: SessionId, snapshot: Projections[SessionId],
): void {
  act(() => {
    const current = sessions.getSnapshot()
    sessions.set({ ...current, projectionsBySession: { ...current.projectionsBySession, [sessionId]: snapshot } })
  })
}

function setProjection(sessions: ReturnType<typeof bench>['sessions'], sessionId: SessionId, value: TeamProjection): void {
  setProjectionSnapshot(sessions, sessionId, { state: 'ready', error: null, values: { agentTeam: value } })
}

function row(subject = task.subject): HTMLElement {
  return screen.getByRole('button', { name: new RegExp(subject, 'u') })
}

/** The task-row buttons only: card actions carry no aria-controls attribute. */
function rowButtons(): HTMLElement[] {
  return screen.getAllByRole('button').filter(button => button.hasAttribute('aria-controls'))
}

function ownerValue(): string | null {
  return document.querySelector('[data-team-task-owner] span:last-child')?.textContent ?? null
}

function enableTooltips(): void {
  class TooltipObserver implements ResizeObserver {
    constructor(private readonly callback: ResizeObserverCallback) {}
    observe(target: Element): void {
      const size = { inlineSize: 160, blockSize: 30 }
      this.callback([{
        target, borderBoxSize: [size], contentBoxSize: [size], devicePixelContentBoxSize: [size], contentRect: new DOMRect(),
      }], this)
    }
    unobserve(): void {}
    disconnect(): void {}
  }
  vi.stubGlobal('ResizeObserver', TooltipObserver)
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: true })))
}

describe('TeamBoard', () => {
  it('shows a nonclickable Checklist header and compact initially closed rows', () => {
    const b = bench()
    render(<TeamBoard {...b.props} />)
    const heading = screen.getByRole('heading')
    expect(heading.textContent).toBe(`${zh.tasks}${b.props.t('progress.active', { count: 1 })}`)
    expect(heading.querySelector('button')).toBeNull()
    expect(heading.querySelector('[data-icon="dsw-icon-checklist-outline-regular"]')).toBeTruthy()
    expect(rowButtons()).toEqual([row()])
    expect(row().getAttribute('aria-expanded')).toBe('false')
    expect(row().textContent).toBe(task.subject)
    expect(within(row()).getByRole('img', { name: zh['status.in_progress'] })).toBeTruthy()
    expect(row().querySelector('[data-state="ongoing"]')).toBeTruthy()
    expect(row().querySelector('[data-icon="dsw-icon-chevron-down-outline-regular"]')).toBeTruthy()
    expect(screen.queryByText(task.description)).toBeNull()
    expect(screen.queryByText(zh.owner)).toBeNull()
    expect(screen.queryByRole('button', { name: '展开' })).toBeNull()
  })

  it('expands the full description before the owner and keeps only one task open', () => {
    const longSubject = 'A complete subject that must remain readable when the task is expanded'
    const description = 'First line\n'.repeat(30) + 'Final description line'
    const b = bench({ value: { ...team, tasks: [
      { ...task, subject: longSubject, description },
      { ...task, id: TASK_2, subject: 'Review implementation', ownerId: WORKER, ownerName: 'worker' },
    ] } })
    render(<TeamBoard {...b.props} />)
    const first = row(longSubject)
    fireEvent.click(first)
    expect(first.getAttribute('aria-expanded')).toBe('true')
    expect(row(longSubject)).toBe(first)
    const details = document.getElementById(first.getAttribute('aria-controls')!)!
    const owner = details.querySelector('[data-team-task-owner]')!
    expect(owner.tagName).toBe('P')
    expect(owner.textContent).toBe(`${zh.owner}: lead`)
    expect(ownerValue()).toBe('lead')
    const paragraphs = details.querySelectorAll('p')
    expect(paragraphs).toHaveLength(2)
    expect(paragraphs[0]?.textContent).toBe(description)
    expect(paragraphs[1]).toBe(owner)
    expect(details.querySelector('dl, dt, dd')).toBeNull()
    expect(screen.queryByText(TASK_1)).toBeNull()
    expect(screen.queryByText('src')).toBeNull()
    expect(screen.queryByText(task.writeScopeWarnings[0]!)).toBeNull()
    // The expanded card adds its result and criterion actions beside the two collapsed rows.
    expect(screen.getAllByRole('button')).toHaveLength(4)
    fireEvent.click(row('Review implementation'))
    expect(first.getAttribute('aria-expanded')).toBe('false')
    expect(ownerValue()).toBe('worker')
    expect(document.querySelectorAll('[data-team-task-details]')).toHaveLength(1)
    expect(screen.queryByText(description)).toBeNull()
    fireEvent.click(row('Review implementation'))
    expect(ownerValue()).toBeNull()
    expect(screen.getAllByRole('button').filter(button => button.hasAttribute('aria-controls'))
      .every(button => button.getAttribute('aria-expanded') === 'false')).toBe(true)
  })

  it('preserves source order, keeps completed tasks, and excludes deleted tombstones from rows and counts', () => {
    const b = bench({ value: { ...team, tasks: [
      { ...task, subject: 'Pending first', status: 'pending', ready: true, writeScopeWarnings: [] },
      { ...task, id: TASK_2, subject: 'Completed second', status: 'completed' },
      { ...task, id: 'third' as TeamTaskId, subject: 'Active third' },
      { ...task, id: 'deleted' as TeamTaskId, subject: 'Deleted task', status: 'deleted' },
    ] } })
    render(<TeamBoard {...b.props} />)
    expect(rowButtons().map(button => button.textContent)).toEqual(['Pending first', 'Completed second', 'Active third'])
    expect(screen.getByRole('heading').textContent).toBe(`${zh.tasks}${[
      b.props.t('progress.completed', { count: 1 }), b.props.t('progress.active', { count: 1 }), b.props.t('progress.pending', { count: 1 }),
    ].join('\u2002·\u2002')}`)
    expect(screen.queryByText('Deleted task')).toBeNull()
    expect(row('Pending first').querySelector('[data-state="idle"]')).toBeTruthy()
    expect(row('Completed second').querySelector('[data-state="done"]')).toBeTruthy()
    fireEvent.click(row('Completed second'))
    expect(row('Completed second').getAttribute('aria-expanded')).toBe('true')
    expect(ownerValue()).toBe('lead')
    expect(screen.getByText(task.description)).toBeTruthy()
  })

  it('opens the unfinished prerequisite and moves focus to its row', () => {
    const b = bench({ value: { ...team, tasks: [
      { ...task, status: 'pending', blockedBy: [TASK_2] },
      { ...task, id: TASK_2, subject: 'Prepare shared types' },
    ] } })
    render(<TeamBoard {...b.props} />)
    fireEvent.click(row())
    const details = document.querySelector<HTMLElement>('[data-team-task-details]')!
    fireEvent.click(within(details).getByRole('button', { name: 'Prepare shared types' }))
    const target = row('Prepare shared types')
    expect(target.getAttribute('aria-expanded')).toBe('true')
    expect(document.activeElement).toBe(target)
  })

  it('labels a pending task without an assigned owner in Russian', () => {
    const { ownerId: _ownerId, ownerName: _ownerName, ...unowned } = task
    const b = bench({ value: { ...team, tasks: [{ ...unowned, status: 'pending' }] } })
    render(<TeamBoard {...b.props} t={makeTranslate(ru)} />)
    fireEvent.click(rowButtons()[0]!)
    expect(ownerValue()).toBe('Не назначен')
  })

  it('flags missing prerequisites without exposing internal ids or completed dependencies', () => {
    const { ownerId: _ownerId, ownerName: _ownerName, ...unowned } = task
    const b = bench({ value: { ...team, tasks: [
      { ...unowned, status: 'pending', blockedBy: [TASK_2, 'missing' as TeamTaskId] },
      { ...task, id: TASK_2, subject: 'Prepare shared types', status: 'completed' },
    ] } })
    render(<TeamBoard {...b.props} />)
    expect(within(row()).getByRole('img', { name: zh.blocked })).toBeTruthy()
    expect(row().querySelector('[data-state="warning"]')).toBeTruthy()
    fireEvent.click(row())
    expect(ownerValue()).toBe(zh.unowned)
    const details = document.querySelector<HTMLElement>('[data-team-task-details]')!
    expect(details.textContent).toContain(zh['dependency.missing'])
    expect(details.textContent).toContain(zh['writer.overlap'])
    expect(details.querySelector('dl, dt, dd')).toBeNull()
    for (const metadata of [
      TASK_1, TASK_2, 'Prepare shared types', 'missing', 'src', task.writeScopeWarnings[0]!,
    ]) expect(within(details).queryByText(metadata)).toBeNull()
    expect(b.sessions.getSnapshot().projectionsBySession[SESSION]!.values.agentTeam?.tasks[0]).toEqual({
      ...unowned, status: 'pending', blockedBy: [TASK_2, 'missing' as TeamTaskId],
    })
  })

  it('keeps the pending glyph and shows only the owner when description is empty', () => {
    render(<TeamBoard {...bench({ value: { ...team, tasks: [{
      ...task, status: 'pending', ready: true, description: '', writeScopes: [], writeScopeWarnings: [],
    }] } }).props} />)
    fireEvent.click(row())
    expect(within(row()).getByRole('img', { name: zh['status.pending'] })).toBeTruthy()
    expect(row().querySelector('[data-state="idle"]')).toBeTruthy()
    expect(ownerValue()).toBe('lead')
    expect(document.querySelector('[data-team-task-details]')?.children).toHaveLength(3)
    expect(document.querySelector('[data-team-task-details] p:not([data-team-task-owner])')).toBeNull()
  })

  it('renders a saved owner path without loading its parent catalog', () => {
    const b = bench({ value: { ...team, tasks: [{ ...task, ownerId: NESTED, ownerName: 'worker/checker' }] } })
    render(<TeamBoard {...b.props} />)
    fireEvent.click(row())
    expect(ownerValue()).toBe('worker/checker')
    act(() => { b.sessions.update((draft) => { draft.byId[NESTED] = { ...summary(NESTED), displayTitle: 'Display title' } }) })
    expect(ownerValue()).toBe('worker/checker')
  })

  it('uses the owner Session ID when the saved task has no name', () => {
    const { ownerName: _ownerName, ...historical } = task
    const b = bench({ value: { ...team, tasks: [{ ...historical, ownerId: WORKER }] }, projections: {
      [SESSION]: { state: 'ready', error: null, values: {
        agentTeam: { ...team, tasks: [{ ...historical, ownerId: WORKER }] },
        subagentCatalog: [{ id: WORKER, createdAt: 0, mode: 'continuable', label: 'Worker', name: 'worker' }],
      } },
    } })
    render(<TeamBoard {...b.props} />)
    fireEvent.click(row())
    expect(ownerValue()).toBe(WORKER)
  })

  it('hides retained tasks while Team is disabled and shows them when enabled', () => {
    const b = bench()
    render(<TeamBoard {...b.props} />)
    setProjection(b.sessions, SESSION, { ...team, enabled: false })
    expect(screen.queryByRole('region')).toBeNull()
    expect(screen.queryByText(task.subject)).toBeNull()
    setProjection(b.sessions, SESSION, team)
    expect(row()).toBeTruthy()
  })

  it('accepts absent baselines, capability removal, empty tasks, and deleted-only snapshots', () => {
    const b = bench({ projections: {} })
    render(<TeamBoard {...b.props} />)
    expect(screen.queryByRole('region')).toBeNull()
    setProjectionSnapshot(b.sessions, SESSION, { state: 'idle', error: null, values: { agentTeam: team } })
    expect(row()).toBeTruthy()
    setProjectionSnapshot(b.sessions, SESSION, { state: 'idle', error: null, values: {} })
    expect(screen.queryByRole('region')).toBeNull()
    for (const tasks of [[], [{ ...task, status: 'deleted' as const }]]) {
      setProjection(b.sessions, SESSION, { enabled: true, tasks })
      expect(screen.queryByText(zh.empty)).toBeNull()
      expect(screen.queryByRole('heading')).toBeNull()
      expect(screen.queryByRole('button')).toBeNull()
      expect(screen.queryByRole('region')).toBeNull()
      expect(document.querySelector('[data-team-panel]')).toBeNull()
    }
  })

  it('reads only the current Session projection', () => {
    const b = bench({ sessionId: WORKER })
    render(<TeamBoard {...b.props} />)
    expect(screen.queryByRole('region')).toBeNull()
    setProjection(b.sessions, WORKER, { ...team, tasks: [{ ...task, subject: 'Current task' }] })
    expect(row('Current task')).toBeTruthy()
    setProjection(b.sessions, SESSION, { ...team, tasks: [{ ...task, subject: 'Other task' }] })
    expect(screen.queryByText('Other task')).toBeNull()
  })

  it('keeps failures beside valid tasks but shows only an alert without visible tasks', () => {
    const b = bench({ value: { ...team, failure: 'revision is not contiguous' } })
    const view = render(<TeamBoard {...b.props} />)
    expect(screen.getByRole('alert').textContent).toBe('任务记录无效：revision is not contiguous')
    expect(row()).toBeTruthy()
    expect(screen.getByRole('heading')).toBeTruthy()
    for (const tasks of [[], [{ ...task, status: 'deleted' as const }]]) {
      setProjectionSnapshot(b.sessions, SESSION, { state: 'ready', error: null, values: {
        agentTeam: { enabled: true, tasks, failure: 'invalid task' },
        subagentCatalog: [{ id: WORKER, createdAt: 0, mode: 'continuable', label: 'Worker' }],
      } })
      const alert = screen.getByRole('alert')
      expect(alert.textContent).toBe('任务记录无效：invalid task')
      expect(screen.getAllByRole('alert')).toHaveLength(1)
      expect(view.container.textContent).toBe(alert.textContent)
      expect(view.container.querySelector('[data-with-members="true"]')).toBeNull()
      expect(screen.queryByRole('heading')).toBeNull()
      expect(screen.queryByRole('region')).toBeNull()
      expect(screen.queryByText(zh.empty)).toBeNull()
      expect(document.querySelector('[data-team-panel]')).toBeNull()
    }
    setProjection(b.sessions, SESSION, { enabled: false, tasks: [], failure: 'invalid task' })
    expect(view.container.childElementCount).toBe(0)
  })

  it('places tasks before the team usage and recovery controls', () => {
    const b = bench()
    const view = render(<TeamBoard {...b.props} />)
    setProjection(b.sessions, SESSION, team)
    const panel = view.container.querySelector('[data-team-panel]')!
    expect([...panel.querySelectorAll('ul, summary')].map(item =>
      item.tagName === 'UL' ? 'tasks' : item.textContent)).toEqual(['tasks', zh['usage.title'], zh['recovery.title']])
  })

  it('keeps usage without a task list for members with empty or deleted-only tasks', () => {
    const b = bench()
    const view = render(<TeamBoard {...b.props} />)
    for (const tasks of [[], [{ ...task, status: 'deleted' as const }]]) {
      setProjectionSnapshot(b.sessions, SESSION, { state: 'ready', error: null, values: {
        agentTeam: { enabled: true, tasks },
        subagentCatalog: [{ id: WORKER, createdAt: 0, mode: 'continuable', label: 'Worker' }],
      } })
      expect(view.container.querySelector('[data-team-panel]')).toBeNull()
      expect(view.container.querySelector('summary')?.textContent).toBe(zh['usage.title'])
    }
  })

  it('keeps live updates and expansion tied to task identity without sorting or polling', () => {
    const b = bench()
    render(<TeamBoard {...b.props} />)
    fireEvent.click(row())
    setProjection(b.sessions, SESSION, { ...team, tasks: [
      { ...task, id: TASK_2, subject: 'New task', status: 'pending', ready: true },
      { ...task, status: 'completed', description: 'Updated details' },
    ] })
    expect(rowButtons().map(button => button.textContent)).toEqual(['New task', task.subject])
    expect(row().getAttribute('aria-expanded')).toBe('true')
    expect(row('New task').getAttribute('aria-expanded')).toBe('false')
    expect(screen.getByText('Updated details')).toBeTruthy()
    setProjection(b.sessions, SESSION, { ...team, tasks: [{ ...task, status: 'deleted' }] })
    expect(screen.queryByText('Updated details')).toBeNull()
  })

  it('uses translated English progress and details without Show more or Show less controls', () => {
    const b = bench()
    render(<TeamBoard {...b.props} t={makeTranslate(en)} />)
    expect(screen.getByRole('heading').textContent).toBe(`${en.tasks}${makeTranslate(en)('progress.active', { count: 1 })}`)
    fireEvent.click(row())
    expect(ownerValue()).toBe('lead')
    expect(document.querySelector('[data-team-task-owner]')?.textContent).toBe(`${en.owner}: lead`)
    expect(screen.queryByText(TASK_1)).toBeNull()
    expect(screen.queryByText('Show more')).toBeNull()
    expect(screen.queryByText('Show less')).toBeNull()
  })

  it('shows the clipped owner tooltip after 500ms of hover', () => {
    vi.useFakeTimers()
    enableTooltips()
    const ownerId = '8c0404a0-4c67-48ab-9513-50b4a755d6de' as SessionId
    const { ownerName: _ownerName, ...historical } = task
    const b = bench({
      value: { ...team, tasks: [{ ...historical, ownerId }] },
    })
    const view = render(<TeamBoard {...b.props} />)
    fireEvent.click(row())
    const owner = screen.getByText(ownerId)
    expect(owner.parentElement?.hasAttribute('data-team-task-owner')).toBe(true)
    const scrollWidth = vi.spyOn(Element.prototype, 'scrollWidth', 'get').mockReturnValue(80)
    vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(80)
    fireEvent.pointerEnter(owner)
    act(() => { vi.advanceTimersByTime(500) })
    expect(screen.queryByRole('tooltip')).toBeNull()
    fireEvent.pointerLeave(owner)
    scrollWidth.mockImplementation(function (this: Element) { return this === owner ? 240 : 80 })
    fireEvent.pointerEnter(owner)
    act(() => { vi.advanceTimersByTime(499) })
    expect(screen.queryByRole('tooltip')).toBeNull()
    act(() => { vi.advanceTimersByTime(1) })
    expect(screen.getByRole('tooltip').textContent).toBe(ownerId)
    expect(view.container.contains(screen.getByRole('tooltip'))).toBe(false)
    expect(document.querySelectorAll('[data-team-task-owner]')).toHaveLength(1)
    fireEvent.click(row())
    expect(screen.queryByRole('tooltip')).toBeNull()
    expect(ownerValue()).toBeNull()
  })

  it('delays clipped collapsed subject hover by 500ms while keeping keyboard focus immediate', () => {
    vi.useFakeTimers()
    enableTooltips()
    const view = render(<TeamBoard {...bench().props} />)
    const button = row()
    const subject = screen.getByText(task.subject)
    const scrollWidth = vi.spyOn(Element.prototype, 'scrollWidth', 'get').mockReturnValue(80)
    vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(80)
    fireEvent.pointerEnter(button)
    act(() => { vi.advanceTimersByTime(500) })
    expect(screen.queryByRole('tooltip')).toBeNull()
    fireEvent.pointerLeave(button)
    scrollWidth.mockImplementation(function (this: Element) { return this === subject ? 180 : 80 })
    fireEvent.pointerEnter(button)
    act(() => { vi.advanceTimersByTime(499) })
    expect(screen.queryByRole('tooltip')).toBeNull()
    act(() => { vi.advanceTimersByTime(1) })
    expect(screen.getByRole('tooltip').textContent).toBe(task.subject)
    expect(view.container.contains(screen.getByRole('tooltip'))).toBe(false)
    fireEvent.click(button)
    expect(row()).toBe(button)
    expect(screen.queryByRole('tooltip')).toBeNull()
    fireEvent.pointerLeave(button)
    fireEvent.pointerEnter(button)
    act(() => { vi.advanceTimersByTime(500) })
    expect(screen.queryByRole('tooltip')).toBeNull()
    fireEvent.click(button)
    fireEvent.pointerLeave(button)
    fireEvent.keyDown(document.body, { key: 'Tab' })
    fireEvent.focus(button)
    expect(screen.getByRole('tooltip').textContent).toBe(task.subject)
  })
})

describe('TeamBoard plans', () => {
  it('groups the tasks of one plan under a heading with goal, criteria, and progress', () => {
    const PLAN = 'plan-1' as TeamPlanId
    const first: TeamTask = {
      id: TASK_1, revision: 1, subject: 'Draft the runtime', description: 'The draft is reviewed', status: 'pending',
      blockedBy: [], writeScopes: [], ready: true, writeScopeWarnings: [], planId: PLAN,
    }
    const second: TeamTask = { ...first, id: TASK_2, subject: 'Ship the runtime', blockedBy: [TASK_1], ready: false }
    const { planId: _planId, ...loose } = first
    const b = bench({
      value: {
        enabled: true, tasks: [first, { ...loose, id: 'task-3' as TeamTaskId, subject: 'Unrelated task' }, second],
        plans: [{
          id: PLAN, sourceMessageId: 'message-1' as TeamPlanView['sourceMessageId'], request: 'Prepare the runtime',
          goal: 'Ship the runtime', criteria: 'The owner accepts the runtime', tasks: [first, second], completed: 0,
        }],
      },
    })
    const view = render(<TeamBoard {...b.props} />)
    const heading = view.container.querySelector('[data-team-plan="plan-1"]')
    expect(heading?.textContent).toContain('Prepare the runtime')
    expect(heading?.textContent).toContain(zh['plan.goal'] + ': Ship the runtime')
    expect(heading?.textContent).toContain(zh['plan.criteria'] + ': The owner accepts the runtime')
    expect(heading?.textContent).toContain(zh['plan.steps'].replace('{done}', '0').replace('{total}', '2'))
    const rows = [...view.container.querySelectorAll<HTMLElement>('[data-team-task]')]
    expect(rows.map(row => row.dataset.teamTask)).toEqual([TASK_1, TASK_2, 'task-3'])
    // The heading precedes the first listed task of the plan; every plan task shares the indented row style.
    expect(rows[0]!.previousElementSibling).toBe(heading)
    expect(rows[0]!.className).toBe(rows[1]!.className)
    expect(rows[2]!.className).not.toBe(rows[0]!.className)
  })
})

/** One pending step of a plan, ready to be listed. */
function planTask(id: string, planId: string, subject: string): TeamTask {
  return { id: id as TeamTaskId, revision: 1, subject, description: 'd', status: 'pending', blockedBy: [], writeScopes: [], ready: true, writeScopeWarnings: [], planId: planId as TeamPlanId }
}

/** One published plan view over its tasks. */
function planView(id: string, tasks: readonly TeamTask[]): TeamPlanView {
  return { id: id as TeamPlanId, sourceMessageId: 'message-1' as TeamPlanView['sourceMessageId'], request: 'Request ' + id, goal: 'g', criteria: 'c', tasks, completed: 0 }
}

describe('TeamBoard plans', () => {
  it('keeps each plan together when priority order interleaves the tasks of two plans', () => {
    const b1 = planTask('task-1', 'plan-b' as TeamPlanId, 'B1')
    const a1 = planTask('task-2', 'plan-a' as TeamPlanId, 'A1')
    const a2 = planTask('task-3', 'plan-a' as TeamPlanId, 'A2')
    const b2 = planTask('task-4', 'plan-b' as TeamPlanId, 'B2')
    const { planId: _planId, ...loose } = planTask('task-5', 'plan-b', 'Loose')
    const b = bench({ value: { enabled: true, tasks: [b1, a1, a2, loose, b2], plans: [planView('plan-a', [a1, a2]), planView('plan-b', [b1, b2])] } })
    const view = render(<TeamBoard {...b.props} />)
    const headings = [...view.container.querySelectorAll('[data-team-plan]')].map(node => node.getAttribute('data-team-plan'))
    expect(headings).toEqual(['plan-b', 'plan-a'])
    const rows = [...view.container.querySelectorAll<HTMLElement>('[data-team-task]')]
    expect(rows.map(row => row.dataset.teamTask)).toEqual(['task-1', 'task-4', 'task-2', 'task-3', 'task-5'])
    expect(rows[4]!.className).not.toBe(rows[0]!.className)
  })
})
