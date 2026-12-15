// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { SessionId } from '@ocean/ocean-session/types'
import type { TeamPlanId, TeamPlanView, TeamProjection, TeamTaskId, TeamTaskView as TeamTask } from '@ocean/ocean-agent-team/client'
import type { SessionListState, SessionSnapshot, SessionSummary } from '@ocean/ocean-api-session-controller/client'
import { createSnapshotStore } from '@ocean/ocean-client-store'
import { bindSnapshotSelector, makeTranslate, sessionSnapshot } from '@ocean/ocean-client-test-runtime'
import type { SubagentAddress } from '@ocean/ocean-subagent/client'
import { zh as commonZh } from '@ocean/ocean-client-locale/src/locales/zh.ts'
import { TeamDelegationStrip, type TeamDelegationStripProps, type TeamStripActions } from '../src/client/TeamDelegationStrip.tsx'
import { en, zh } from '../src/client/locales.ts'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const SESSION = 'root-session-id' as SessionId
const WORKER = 'worker-id' as SessionId
const ONESHOT = 'oneshot-id' as SessionId
const TASK_1 = 'task-1' as TeamTaskId
const task: TeamTask = {
  id: TASK_1,
  revision: 1,
  subject: 'Implement runtime',
  description: 'Build the Team runtime',
  status: 'in_progress',
  ownerId: WORKER,
  ownerName: 'worker/checker',
  blockedBy: [],
  writeScopes: ['src'],
  ready: false,
  writeScopeWarnings: [],
}
const unownedTask = (() => {
  const { ownerId: _ownerId, ownerName: _ownerName, ...rest } = task
  return rest
})()
const team: TeamProjection = { enabled: true, tasks: [task] }

interface BenchOptions {
  coordinator?: boolean
  value?: TeamProjection
  catalog?: SessionListState['projectionsBySession'][SessionId]['values']['subagentCatalog']
  statuses?: ReadonlyMap<SessionId, { readonly running: boolean | undefined }>
  running?: boolean
  child?: SubagentAddress
  childOrigin?: boolean
  sessionId?: SessionId
}

function summary(id: SessionId, running = false, origin?: 'subagent'): SessionSummary {
  return { id, displayTitle: id, running, retainedBy: {}, blank: false, updatedAt: 0, ...(origin === undefined ? {} : { origin }) }
}

function bench(options: BenchOptions = {}) {
  const sessionId = options.sessionId ?? SESSION
  const byId: Record<SessionId, SessionSummary> = { [SESSION]: summary(SESSION), [WORKER]: summary(WORKER, options.running === true, options.childOrigin === true ? 'subagent' : undefined) }
  if (options.coordinator) byId[sessionId] = { ...summary(sessionId), projectionValues: { agentPreset: 'teamwork-coordinator' } }
  const sessions = createSnapshotStore<SessionListState>({
    ids: Object.keys(byId) as SessionId[],
    byId,
    phase: 'ready',
    projectionsBySession: {
      [sessionId]: {
        state: 'ready', error: null,
        values: {
          agentTeam: options.value ?? team,
          ...(options.catalog === undefined ? {} : { subagentCatalog: options.catalog }),
        },
      },
    },
  })
  const snapshot: SessionSnapshot = {
    ...sessionSnapshot(sessionId),
    subagent: options.child === undefined ? null : { address: options.child },
  }
  const actions: TeamStripActions = {
    enqueue: vi.fn().mockResolvedValue(null),
    prioritize: vi.fn().mockResolvedValue(null),
    stopTeam: vi.fn().mockResolvedValue(null),
    pauseTeam: vi.fn().mockResolvedValue(null),
    openOwnerChat: vi.fn(),
  }
  const props: TeamDelegationStripProps = {
    sessionId,
    useSession: ((select: (snapshot: SessionSnapshot) => unknown) => select(snapshot)) as TeamDelegationStripProps['useSession'],
    useProjection: ((_key: 'agentTeam', selector?: (value: TeamProjection | undefined) => unknown) =>
      bindSnapshotSelector(sessions)((state) => {
        const value = state.projectionsBySession[sessionId]?.values.agentTeam
        return selector === undefined ? value : selector(value)
      })) as TeamDelegationStripProps['useProjection'],
    useSessions: bindSnapshotSelector(sessions),
    useSessionStatus: ((select: (snapshot: ReadonlyMap<SessionId, { readonly running: boolean | undefined }>) => unknown) =>
      select(options.statuses ?? new Map())) as TeamDelegationStripProps['useSessionStatus'],
    ...actions,
    t: makeTranslate(zh, commonZh),
  } as TeamDelegationStripProps
  return { props, sessions, actions }
}

function setProjection(sessions: ReturnType<typeof bench>['sessions'], value: TeamProjection): void {
  act(() => {
    const current = sessions.getSnapshot()
    const target = SESSION
    sessions.set({ ...current, projectionsBySession: {
      ...current.projectionsBySession,
      [target]: { state: 'ready', error: null, values: { ...current.projectionsBySession[target]!.values, agentTeam: value } },
    } })
  })
}

describe('TeamDelegationStrip', () => {
  it('keeps the submitted goal and retry identity after a lost reply on an empty board', async () => {
    const b = bench({ coordinator: true, value: { enabled: true, tasks: [] } })
    const enqueue = vi.mocked(b.actions.enqueue)
    enqueue.mockRejectedValueOnce(new Error('offline'))
    render(<TeamDelegationStrip {...b.props} />)
    fireEvent.click(screen.getByRole('button', { name: zh['queue.add'] }))
    const save = screen.getByRole('button', { name: zh['queue.save'] }) as HTMLButtonElement
    expect(save.disabled).toBe(true)
    fireEvent.change(screen.getByLabelText(zh['queue.goal']), { target: { value: 'Compare' } })
    fireEvent.change(screen.getByLabelText(zh['queue.criteria']), { target: { value: 'Include delivery' } })
    fireEvent.click(save)
    expect((await screen.findByRole('alert')).textContent).toContain('offline')
    fireEvent.click(save)
    await vi.waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
    expect(enqueue.mock.calls[0]).toEqual(enqueue.mock.calls[1])
    expect(enqueue.mock.calls[0]?.[0]).toMatchObject({ subject: 'Compare', description: 'Include delivery', priority: 'normal' })
  })

  it('allows stopping a running child without a task and reports an uncertain reply', async () => {
    const b = bench({
      value: { enabled: true, tasks: [] },
      catalog: [{ id: WORKER, createdAt: 1, mode: 'continuable', label: 'Worker', name: 'worker' }],
      running: true,
    })
    vi.mocked(b.actions.stopTeam).mockResolvedValueOnce('offline')
    render(<TeamDelegationStrip {...b.props} />)
    fireEvent.click(screen.getByRole('button', { expanded: false }))
    fireEvent.click(screen.getByText(zh['teamStop.action']))
    fireEvent.click(screen.getByText(zh['teamStop.confirm']))
    expect((await screen.findByRole('alert')).textContent).toContain(zh['teamStop.stopping'])
  })

  it('requires confirmation and blocks resume until shutdown is confirmed', async () => {
    const b = bench()
    render(<TeamDelegationStrip {...b.props} />)
    fireEvent.click(screen.getByRole('button', { expanded: false }))
    const clickStop = () => { fireEvent.click(screen.getByText(zh['teamStop.action'])) }
    clickStop()
    fireEvent.click(screen.getByText(zh['pr.cancel']))
    expect(b.actions.stopTeam).not.toHaveBeenCalled()
    clickStop()
    fireEvent.click(screen.getByText(zh['teamStop.confirm']))
    expect(b.actions.stopTeam).toHaveBeenCalledTimes(1)
    setProjection(b.sessions, { ...team, paused: true, stopPhase: 'stopping' })
    const resume = screen.getByRole('button', { name: zh['pause.resume'] }) as HTMLButtonElement
    expect(resume.disabled).toBe(true)
    setProjection(b.sessions, { ...team, paused: true, stopPhase: 'stopped' })
    await vi.waitFor(() => { expect(resume.disabled).toBe(false) })
    expect(screen.getByRole('status').textContent).toContain(zh['teamStop.stopped'])
  })

  it('shows the pause caption with the note and resumes through the callback', async () => {
    const b = bench({ value: { ...team, paused: true, note: 'hold assignments' } })
    const view = render(<TeamDelegationStrip {...b.props} />)
    const pausedRow = view.container.querySelector('[data-team-paused]')!
    expect(pausedRow.getAttribute('role')).toBe('status')
    expect(pausedRow.textContent).toContain(zh['pause.active'])
    expect(pausedRow.textContent).toContain('hold assignments')
    const toggle = screen.getByRole('button', { name: zh['pause.resume'] })
    fireEvent.click(toggle)
    expect(b.actions.pauseTeam).toHaveBeenCalledWith(false)
    await vi.waitFor(() => { expect(screen.queryByRole('alert')).toBeNull() })
  })

  it('offers the pause action with an honest hint and reports a refused save as an alert', async () => {
    const b = bench()
    vi.mocked(b.props.pauseTeam).mockResolvedValueOnce('connection failed')
    render(<TeamDelegationStrip {...b.props} />)
    expect(screen.queryByRole('status')).toBeNull()
    const toggle = screen.getByRole('button', { name: zh['pause.pause'] })
    fireEvent.click(toggle)
    await vi.waitFor(() => {
      expect(screen.getByRole('alert').textContent).toBe(b.props.t('pause.failed', { message: 'connection failed' }))
    })
    expect(b.actions.pauseTeam).toHaveBeenCalledWith(true)
  })

  it('lists tasks with catalog roles, saved name fallback, status glyph, and live activity', () => {
    const b = bench({
      catalog: [
        { id: WORKER, createdAt: 1, mode: 'continuable', label: 'Worker', name: 'worker' },
      ],
      statuses: new Map([[WORKER, { running: true }]]),
      value: { ...team, tasks: [
        task,
        { ...unownedTask, id: 'task-2' as TeamTaskId, subject: 'Unowned task', status: 'pending' as const, ready: true },
      ] },
    })
    const view = render(<TeamDelegationStrip {...b.props} />)
    fireEvent.click(view.container.querySelector('[aria-expanded]')!)
    const rows = view.container.querySelectorAll('[data-team-strip-task]')
    expect(rows).toHaveLength(2)
    expect(rows[0]!.getAttribute('data-status')).toBe('in_progress')
    expect(rows[0]!.textContent).toContain('Implement runtime')
    expect(rows[0]!.textContent).toContain('worker')
    expect(rows[0]!.textContent).toContain(zh['owner.running'])
    expect(screen.getByRole('img', { name: zh['status.in_progress'] })).toBeTruthy()
    expect(screen.getByRole('img', { name: zh['status.pending'] })).toBeTruthy()
    // An owner with no catalog record falls back to the saved task name.
    expect(rows[0]!.textContent).not.toContain('worker/checker')
    // A task without an owner carries neither a role chip, activity, nor a chat link.
    expect(rows[1]!.textContent).not.toContain(zh['owner.running'])
    expect(rows[1]!.textContent).not.toContain(zh['owner.inactive'])
    expect(rows[1]!.querySelectorAll('button')).toHaveLength(0)
  })

  it('falls back to the saved owner name and the owner id without catalog records', () => {
    const b = bench({ statuses: new Map([[WORKER, { running: false }]]) })
    const view = render(<TeamDelegationStrip {...b.props} />)
    fireEvent.click(view.container.querySelector('[aria-expanded]')!)
    const row = view.container.querySelector('[data-team-strip-task]')!
    expect(row.textContent).toContain('worker/checker')
    expect(row.textContent).toContain(zh['owner.inactive'])
    // The strip builds the role from an owner; a task without an owner shows no role or activity.
    const historical = bench({
      value: { ...team, tasks: [{ ...unownedTask }] },
    })
    const historicalView = render(<TeamDelegationStrip {...historical.props} />)
    fireEvent.click(historicalView.container.querySelector('[aria-expanded]')!)
    const historicalRow = historicalView.container.querySelector('[data-team-strip-task]')!
    expect(historicalRow.textContent).toContain('Implement runtime')
    expect(historicalRow.textContent).not.toContain(zh['owner.inactive'])
    expect(historicalRow.querySelectorAll('button')).toHaveLength(0)
  })

  it('marks a dependency-blocked pending task with the warning glyph and the blocked label', () => {
    const b = bench({ statuses: new Map([[WORKER, { running: true }]]) })
    const view = render(<TeamDelegationStrip {...b.props} />)
    fireEvent.click(view.container.querySelector('[aria-expanded]')!)
    const row = view.container.querySelector('[data-team-strip-task]')!
    expect(row.getAttribute('data-status')).toBe('in_progress')
    expect(screen.queryByRole('img', { name: zh['blocked'] })).toBeNull()
    const blockedBench = bench({
      value: { ...team, tasks: [{ ...task, status: 'pending' as const, ready: false }] },
    })
    const blockedView = render(<TeamDelegationStrip {...blockedBench.props} />)
    fireEvent.click(blockedView.container.querySelector('[aria-expanded]')!)
    const blockedRow = blockedView.container.querySelector('[data-team-strip-task]')!
    expect(blockedRow.getAttribute('data-status')).toBe('pending')
    expect(screen.getByRole('img', { name: zh['blocked'] })).toBeTruthy()
  })

  it('falls back to the owner id for the role when neither the catalog nor the saved name names the owner', () => {
    const idOnlyOwnerTask = (() => {
      const { ownerName: _ownerName, ...rest } = task
      return rest
    })()
    const b = bench({
      statuses: new Map([[WORKER, { running: true }]]),
      value: { ...team, tasks: [idOnlyOwnerTask] },
    })
    const view = render(<TeamDelegationStrip {...b.props} />)
    fireEvent.click(view.container.querySelector('[aria-expanded]')!)
    const row = view.container.querySelector('[data-team-strip-task]')!
    expect(row.textContent).toContain(WORKER)
    expect(row.textContent).not.toContain('worker/checker')
    expect(row.textContent).toContain(zh['owner.running'])
    // Without a catalog record the chat action stays hidden.
    expect(row.querySelectorAll('button')).toHaveLength(0)
  })

  it('disables the pause toggle while a save is in flight and reports thrown failures as alerts', async () => {
    const b = bench()
    const gate = Promise.withResolvers<string | null>()
    vi.mocked(b.props.pauseTeam).mockReturnValueOnce(gate.promise)
    render(<TeamDelegationStrip {...b.props} />)
    const toggle = () => screen.getByRole('button', { name: zh['pause.pause'] })
    fireEvent.click(toggle())
    expect((toggle() as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(toggle())
    expect(b.actions.pauseTeam).toHaveBeenCalledTimes(1)
    gate.resolve(null)
    await vi.waitFor(() => { expect((toggle() as HTMLButtonElement).disabled).toBe(false) })
    vi.mocked(b.props.pauseTeam).mockRejectedValueOnce(new Error('socket closed'))
    fireEvent.click(toggle())
    await vi.waitFor(() => {
      expect(screen.getByRole('alert').textContent).toBe(b.props.t('pause.failed', { message: 'socket closed' }))
    })
    vi.mocked(b.props.pauseTeam).mockRejectedValueOnce('hard refusal')
    fireEvent.click(toggle())
    await vi.waitFor(() => {
      expect(screen.getByRole('alert').textContent).toBe(b.props.t('pause.failed', { message: 'hard refusal' }))
    })
  })

  it('opens the existing chat only for continuable owners with the canonical resource address', () => {
    const b = bench({
      catalog: [
        { id: WORKER, createdAt: 1, mode: 'continuable', label: 'Worker', name: 'worker' },
        { id: ONESHOT, createdAt: 2, mode: 'one-shot', label: 'One shot' },
      ],
      value: { ...team, tasks: [
        task,
        { ...task, id: 'task-3' as TeamTaskId, subject: 'One-shot task', ownerId: ONESHOT, ownerName: 'oneshot' },
      ] },
    })
    render(<TeamDelegationStrip {...b.props} />)
    fireEvent.click(screen.getByRole('button', { expanded: false }))
    const chatButtons = screen.getAllByRole('button', { name: b.props.t('open.chat.owner', { name: 'worker' }) })
    expect(chatButtons).toHaveLength(1)
    fireEvent.click(chatButtons[0]!)
    expect(b.actions.openOwnerChat).toHaveBeenCalledWith({
      parentSessionId: SESSION, childSessionId: WORKER, mode: 'continuable',
    })
    expect(screen.queryByRole('button', { name: b.props.t('open.chat.owner', { name: 'oneshot' }) })).toBeNull()
    // Without a catalog record for the owner the chat action is hidden, not disabled.
    const noCatalog = bench()
    const noCatalogView = render(<TeamDelegationStrip {...noCatalog.props} />)
    fireEvent.click(noCatalogView.container.querySelector('[aria-expanded]')!)
    expect(noCatalogView.container.querySelector('[data-team-strip-task] button')).toBeNull()
  })

  it('hides the strip when Team is off, nothing is reportable, or the conversation is a child', () => {
    const off = bench({ value: { ...team, enabled: false } })
    const offView = render(<TeamDelegationStrip {...off.props} />)
    expect(offView.container.childElementCount).toBe(0)
    const empty = bench({ value: { enabled: true, tasks: [] } })
    const emptyView = render(<TeamDelegationStrip {...empty.props} />)
    expect(emptyView.container.childElementCount).toBe(0)
    const failed = bench({ value: { enabled: true, tasks: [], failure: 'invalid task' } })
    const failedView = render(<TeamDelegationStrip {...failed.props} />)
    expect(failedView.container.querySelector('[role="alert"]')!.textContent).toBe(failed.props.t('failure', { message: 'invalid task' }))
    const child = bench({ child: { parentSessionId: SESSION, childSessionId: WORKER, mode: 'continuable' } })
    const childView = render(<TeamDelegationStrip {...child.props} />)
    expect(childView.container.childElementCount).toBe(0)
    const listedChild = bench({ sessionId: WORKER, childOrigin: true })
    const listedChildView = render(<TeamDelegationStrip {...listedChild.props} />)
    expect(listedChildView.container.childElementCount).toBe(0)
  })

  it('keeps the failure beside live tasks and updates with the projection', () => {
    const b = bench({ value: { ...team, failure: 'invalid task' } })
    const view = render(<TeamDelegationStrip {...b.props} />)
    fireEvent.click(view.container.querySelector('[aria-expanded]')!)
    expect(view.container.querySelector('[role="alert"]')!.textContent).toBe(b.props.t('failure', { message: 'invalid task' }))
    expect(view.container.querySelectorAll('[data-team-strip-task]')).toHaveLength(1)
    setProjection(b.sessions, { ...team, enabled: false, failure: 'invalid task' })
    expect(view.container.childElementCount).toBe(0)
  })

  it('uses translated English copy', () => {
    const b = bench({ value: { ...team, paused: true } })
    render(<TeamDelegationStrip {...b.props} t={makeTranslate(en)} />)
    expect(screen.getByRole('button', { name: en['pause.resume'] })).toBeTruthy()
    expect(document.querySelector('[data-team-paused]')!.textContent).toContain(en['pause.active'])
  })
})

it('starts compact and toggles the task list without pausing the team', () => {
  const b = bench()
  render(<TeamDelegationStrip {...b.props} />)
  const header = screen.getByRole('button', { expanded: false })
  expect(header.textContent).toContain(b.props.t('progress.active', { count: 1 }))
  expect(screen.queryByRole('list')).toBeNull()
  fireEvent.click(header)
  expect(screen.getByRole('list').textContent).toContain(task.subject)
  fireEvent.click(header)
  expect(screen.queryByRole('list')).toBeNull()
  expect(b.actions.pauseTeam).not.toHaveBeenCalled()
})

it('allows resuming a paused team without tasks', () => {
  const b = bench({ value: { enabled: true, paused: true, tasks: [] } })
  render(<TeamDelegationStrip {...b.props} />)
  fireEvent.click(screen.getByRole('button', { name: zh['pause.resume'] }))
  expect(b.actions.pauseTeam).toHaveBeenCalledWith(false)
})

describe('TeamDelegationStrip plans', () => {
  it('heads the first task of a plan with the request text and the step count', () => {
    const PLAN = 'plan-1' as TeamPlanId
    const first: TeamTask = { ...unownedTask, status: 'pending', ready: true, planId: PLAN }
    const second: TeamTask = { ...first, id: 'task-2' as TeamTaskId, subject: 'Second step', ready: false }
    const b = bench({
      value: {
        enabled: true, tasks: [first, second],
        plans: [{
          id: PLAN, sourceMessageId: 'message-1' as TeamPlanView['sourceMessageId'], request: 'Prepare the runtime',
          goal: 'Ship the runtime', criteria: 'The owner accepts the runtime', tasks: [first, second], completed: 0,
        }],
      },
    })
    const view = render(<TeamDelegationStrip {...b.props} />)
    fireEvent.click(view.container.querySelector('[aria-expanded]')!)
    const heading = view.container.querySelector('[data-team-strip-plan="plan-1"]')
    expect(heading?.textContent).toContain('Prepare the runtime')
    expect(heading?.textContent).toContain(zh['plan.steps'].replace('{done}', '0').replace('{total}', '2'))
    expect(view.container.querySelectorAll('[data-team-strip-plan]')).toHaveLength(1)
    expect(view.container.querySelector('[data-team-strip-task]')?.previousElementSibling).toBe(heading)
  })
})

/** One pending step of a plan, ready to be listed. */
function planStep(id: string, planId: string, subject: string): TeamTask {
  return { ...unownedTask, id: id as TeamTaskId, subject, status: 'pending', ready: true, planId: planId as TeamPlanId }
}

/** One published plan view over its tasks. */
function planView(id: string, tasks: readonly TeamTask[]): TeamPlanView {
  return { id: id as TeamPlanId, sourceMessageId: 'message-1' as TeamPlanView['sourceMessageId'], request: 'Request ' + id, goal: 'g', criteria: 'c', tasks, completed: 0 }
}

describe('TeamDelegationStrip plans', () => {
  it('keeps each plan together when priority order interleaves the tasks of two plans', () => {
    const b1 = planStep('task-1', 'plan-b', 'B1')
    const a1 = planStep('task-2', 'plan-a', 'A1')
    const a2 = planStep('task-3', 'plan-a', 'A2')
    const b2 = planStep('task-4', 'plan-b', 'B2')
    const { planId: _planId, ...loose } = planStep('task-5', 'plan-b', 'Loose')
    const b = bench({
      value: { enabled: true, tasks: [b1, a1, a2, loose, b2], plans: [planView('plan-a', [a1, a2]), planView('plan-b', [b1, b2])] },
    })
    const view = render(<TeamDelegationStrip {...b.props} />)
    fireEvent.click(view.container.querySelector('[aria-expanded]')!)
    const headings = [...view.container.querySelectorAll('[data-team-strip-plan]')].map(node => node.getAttribute('data-team-strip-plan'))
    expect(headings).toEqual(['plan-b', 'plan-a'])
    expect([...view.container.querySelectorAll('[data-team-strip-task]')].map(node => node.getAttribute('data-team-strip-task')))
      .toEqual(['task-1', 'task-4', 'task-2', 'task-3', 'task-5'])
  })
})

describe('TeamDelegationStrip actions', () => {
  it('reports enqueue failures, retries with the same request, and guards closing while busy', async () => {
    const b = bench({ coordinator: true, value: { enabled: true, tasks: [] } })
    const enqueue = vi.mocked(b.actions.enqueue)
    enqueue.mockResolvedValueOnce('goal refused')
    render(<TeamDelegationStrip {...b.props} />)
    fireEvent.click(screen.getByRole('button', { name: zh['queue.add'] }))
    fireEvent.change(screen.getByLabelText(zh['queue.goal']), { target: { value: 'Compare' } })
    fireEvent.change(screen.getByLabelText(zh['queue.criteria']), { target: { value: 'Include delivery' } })
    const save = () => { fireEvent.click(screen.getByRole('button', { name: zh['queue.save'] })) }
    save()
    expect((await screen.findByRole('alert')).textContent).toBe('goal refused')
    enqueue.mockRejectedValueOnce('plain refusal')
    save()
    await vi.waitFor(() => { expect(screen.getByRole('alert').textContent).toBe('plain refusal') })

    const gate = Promise.withResolvers<string | null>()
    enqueue.mockReturnValueOnce(gate.promise)
    save()
    await vi.waitFor(() => { expect(screen.getByRole('button', { name: zh['queue.save'] }).hasAttribute('disabled')).toBe(true) })
    fireEvent.click(screen.getByRole('button', { name: zh['disable.close'] }))
    expect(screen.getByRole('dialog')).toBeTruthy()
    gate.resolve(null)
    await vi.waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
    expect(enqueue.mock.calls[0]).toEqual(enqueue.mock.calls[1])
    expect(enqueue.mock.calls[1]).toEqual(enqueue.mock.calls[2])
  })

  it('edits waiting priorities from the strip and reports both failure forms', async () => {
    const pending = { ...task, id: 'task-2' as TeamTaskId, subject: 'Waiting task', status: 'pending' as const, ready: true }
    const withPriority = { ...unownedTask, id: 'task-3' as TeamTaskId, subject: 'Priority task', status: 'pending' as const, ready: true, priority: 'high' as const }
    const b = bench({
      coordinator: true,
      value: { enabled: true, tasks: [task, pending, withPriority] },
    })
    const prioritize = vi.mocked(b.actions.prioritize)
    const view = render(<TeamDelegationStrip {...b.props} />)
    fireEvent.click(view.container.querySelector('[aria-expanded]')!)
    const selects = screen.getAllByRole('combobox', { name: new RegExp(zh['queue.priority'], 'u') })
    expect(selects).toHaveLength(2)
    fireEvent.change(selects[0]!, { target: { value: 'high' } })
    await vi.waitFor(() => { expect(prioritize).toHaveBeenNthCalledWith(1, pending, 'high') })
    await vi.waitFor(() => { expect(selects[0]!.hasAttribute('disabled')).toBe(false) })

    prioritize.mockRejectedValueOnce(new Error('refused'))
    fireEvent.change(selects[0]!, { target: { value: 'low' } })
    await vi.waitFor(() => { expect(screen.getByRole('alert').textContent).toBe('refused') })

    prioritize.mockRejectedValueOnce('plain refusal')
    fireEvent.change(selects[0]!, { target: { value: 'normal' } })
    await vi.waitFor(() => { expect(screen.getByRole('alert').textContent).toBe('plain refusal') })
    expect(prioritize).toHaveBeenNthCalledWith(2, pending, 'low')
    expect(prioritize).toHaveBeenNthCalledWith(3, pending, 'normal')
  })

  it('keeps the priority selector absent for a non-coordinator projection', () => {
    const pending = { ...task, id: 'task-2' as TeamTaskId, subject: 'Waiting task', status: 'pending' as const, ready: true }
    const b = bench({ value: { enabled: true, tasks: [pending] } })
    const view = render(<TeamDelegationStrip {...b.props} />)
    fireEvent.click(view.container.querySelector('[aria-expanded]')!)
    expect(screen.queryByRole('combobox', { name: new RegExp(zh['queue.priority'], 'u') })).toBeNull()
  })
})

it('closes the add-goal dialog on request while idle', () => {
  const b = bench({ coordinator: true, value: { enabled: true, tasks: [] } })
  render(<TeamDelegationStrip {...b.props} />)
  fireEvent.click(screen.getByRole('button', { name: zh['queue.add'] }))
  expect(screen.getByRole('dialog')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: zh['disable.close'] }))
  expect(screen.queryByRole('dialog')).toBeNull()
})
