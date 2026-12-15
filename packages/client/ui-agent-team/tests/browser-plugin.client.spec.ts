import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import type { TeamPullRequest, TeamSpecialistRequest, TeamTaskId } from '@ocean/ocean-agent-team/client'
import { SessionId } from '@ocean/ocean-session/types'
import { RemoteError, TestRemote } from '@ocean/ocean-client-test-runtime'
import { TeamModeToggle, type TeamModeToggleInjected } from '../src/client/TeamModeToggle.tsx'
import { LocaleRuntime } from '@ocean/ocean-client-locale/client'
import { SlotRegistry } from '@ocean/ocean-client-ui-renderer/client'
import { TeamBoard } from '../src/client/TeamBoard.tsx'
import { TeamCommandRow } from '../src/client/TeamCommandRow.tsx'
import { TeamDelegationStrip } from '../src/client/TeamDelegationStrip.tsx'
import { TeamDisableConfirmation, type TeamDisableConfirmationInjected } from '../src/client/TeamDisableConfirmation.tsx'
import { apply, inject } from '../src/client/index.ts'
import { apply as nodeApply } from '../src/index.ts'

async function bench() {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  ctx.provide('locale', new LocaleRuntime(ctx))
  const openResource = vi.fn()
  ctx.provide('sidebarRight', { openResource })
  await ctx.plugin(SlotRegistry).await()
  const collapseHeader = ctx.slots.register({
    name: 'root',
    children: {
      'conversation.session.header.actions.subagent.footer': { kind: 'list', scope: 'session' },
      'conversation.input.model': { kind: 'single', scope: 'session' },
      'conversation.input.dock': { kind: 'list', scope: 'session' },
      'shell.overlay': { kind: 'list', scope: 'root' },
    },
  } as never, () => null)
  const fiber = ctx.plugin({ inject: [...inject], apply })
  await fiber.await()
  const entry = () => ctx.slots.entries('conversation.session.header.actions.subagent.footer')
    .find(candidate => candidate.component === TeamBoard)
  return { ctx, fiber, entry, collapseHeader, openResource }
}

describe('task-board browser plugin', () => {
  it('registers a disposable root task-board section without navigation', async () => {
    const b = await bench()
    expect(inject).toEqual(['slots', 'locale', 'sidebarRight'])
    expect(b.entry()).toBeUndefined()
    expect(b.ctx.slots.entries('conversation.session.header.actions')).toHaveLength(0)
    const t = b.ctx.locale.bind('agent-team')
    expect(t('trigger')).toBe('Task board')
    await b.fiber.dispose()
    expect(b.entry()).toBeUndefined()
    expect(t('empty')).toBe('empty')
  })

  it('registers the board, strip, and mode switch when Agent Teams arrives and reports each execution outcome', async () => {
    const b = await bench()
    b.ctx.slots.register({
      name: 'conversation.input.model',
      children: { 'conversation.input.model.options': { kind: 'list', scope: 'session' } },
    } as never, () => null)
    const entry = () => b.ctx.slots.entries('conversation.input.model.options')
      .find(candidate => candidate.component === TeamModeToggle)
    expect(entry()).toBeUndefined()
    const setEnabled = vi.fn<Context['remote']['agentTeams']['setEnabled']>()
    const stopTeam = vi.fn<Context['remote']['agentTeams']['stopTeam']>()
    const setPaused = vi.fn<Context['remote']['agentTeams']['setPaused']>()
    const reconcileCommit = vi.fn<Context['remote']['agentTeams']['reconcileCommit']>()
    const launchSpecialist = vi.fn<Context['remote']['agentTeams']['launchSpecialist']>()
    const stopWriter = vi.fn<Context['remote']['agentTeams']['stopWriter']>()
    const pullRequest = vi.fn<Context['remote']['agentTeams']['pullRequest']>()
    const updateTask = vi.fn<Context['remote']['agentTeams']['updateTask']>()
    const getTaskHistory = vi.fn<Context['remote']['agentTeams']['getTaskHistory']>()
    const getRecovery = vi.fn<Context['remote']['agentTeams']['getRecovery']>()
    const getUsage = vi.fn<Context['remote']['agentTeams']['getUsage']>()
    const getDraft = vi.fn<Context['remote']['agentTeams']['getDraft']>()
    const enqueueTask = vi.fn()
    const getGoalReport = vi.fn()
    new TestRemote(b.ctx, {
      agentTeams: {
        setEnabled, stopTeam, setPaused, updateTask, getDraft, getTaskHistory, getRecovery, getUsage,
        reconcileCommit, launchSpecialist, stopWriter, pullRequest, enqueueTask, getGoalReport,
      },
    })
    await vi.waitFor(() => { expect(entry()).toBeDefined() })
    const boardEntry = b.entry()!
    expect(boardEntry).toMatchObject({ options: { id: 'agent-team' }, locale: 'agent-team' })
    const stripEntry = () => b.ctx.slots.entries('conversation.input.dock')
      .find(candidate => candidate.component === TeamDelegationStrip)
    expect(stripEntry()).toMatchObject({ options: { id: 'agent-team', order: 10 }, locale: 'agent-team' })
    const stripInjected = stripEntry()!.inject as (sessionId: SessionId) => Record<string, unknown>
    const stripValue: object = stripInjected(SessionId('chosen-session'))
    stopTeam.mockResolvedValueOnce({ ok: true, value: undefined })
    await expect((stripValue as { stopTeam: () => Promise<string | null> }).stopTeam()).resolves.toBeNull()
    expect(stopTeam).toHaveBeenCalledWith('chosen-session')
    stopTeam.mockResolvedValueOnce({ ok: false, error: new RemoteError('gateway/internal', 'stop failed', {}) })
    await expect((stripValue as { stopTeam: () => Promise<string | null> }).stopTeam()).resolves.toBe('stop failed')
    setPaused.mockResolvedValueOnce({ ok: true, value: { paused: true } })
    await expect((stripValue as { pauseTeam: (paused: boolean) => Promise<string | null> }).pauseTeam(true)).resolves.toBeNull()
    expect(setPaused).toHaveBeenLastCalledWith('chosen-session', { paused: true })
    setPaused.mockResolvedValueOnce({ ok: false, error: new RemoteError('gateway/internal', 'connection failed', {}) })
    await expect((stripValue as { pauseTeam: (paused: boolean) => Promise<string | null> }).pauseTeam(false)).resolves.toBe('connection failed')
    const ownerChat = stripValue as { openOwnerChat: (address: { parentSessionId: string; childSessionId: string; mode: 'continuable' }) => void }
    ownerChat.openOwnerChat({ parentSessionId: 'chosen-session', childSessionId: 'child-1', mode: 'continuable' })
    expect(b.openResource).toHaveBeenCalledWith(
      'dsh-resource://subagentchat/session/child-1?parent=chosen-session&mode=continuable',
      { kind: 'subagentchat', preferNewPane: true },
    )
    const strip = stripValue as {
      enqueue: (request: Record<string, unknown>) => Promise<string | null>
      prioritize: (task: { id: string; revision: number }, priority: string) => Promise<string | null>
    }
    const enqueueRequest = { subject: 'Goal', description: 'Details', priority: 'normal', operationId: 'op-1' }
    enqueueTask.mockResolvedValueOnce({ ok: true, value: { id: 'task-1' } })
    await expect(strip.enqueue(enqueueRequest)).resolves.toBeNull()
    expect(enqueueTask).toHaveBeenLastCalledWith('chosen-session', enqueueRequest)
    enqueueTask.mockResolvedValueOnce({ ok: false, error: new RemoteError('gateway/internal', 'enqueue failed', {}) })
    await expect(strip.enqueue(enqueueRequest)).resolves.toBe('enqueue failed')
    updateTask.mockResolvedValueOnce({ ok: true, value: { id: 'task-1' } as never })
    await expect(strip.prioritize({ id: 'task-1', revision: 2 }, 'high')).resolves.toBeNull()
    expect(updateTask).toHaveBeenLastCalledWith('chosen-session', {
      taskId: 'task-1', action: 'edit', priority: 'high', expectedRevision: 2,
    })
    updateTask.mockResolvedValueOnce({ ok: false, error: new RemoteError('gateway/internal', 'priority failed', {}) })
    await expect(strip.prioritize({ id: 'task-1', revision: 2 }, 'low')).resolves.toBe('priority failed')
    const boardInjected = boardEntry.inject as (sessionId: SessionId) => Record<string, unknown>
    const boardValue: object = boardInjected(SessionId('chosen-session'))
    const actions = boardValue as {
      reassignTask: (taskId: string, owner: string, expectedRevision: number) => Promise<string | null>
      editTaskCriterion: (taskId: string, description: string, expectedRevision: number) => Promise<string | null>
      pullRequest: (input: TeamPullRequest) => Promise<unknown>
      reconcileCommit: (id: TeamTaskId, revision: number) => Promise<string | null>
      launchSpecialist: (input: TeamSpecialistRequest) => Promise<string | null>
      stopWriter: (id: TeamTaskId, revision: number) => Promise<string | null>
      readHistory: (id: TeamTaskId) => Promise<unknown>
      readRecovery: () => Promise<unknown>
      readUsage: () => Promise<unknown>
      readTaskDraft: (taskId: string) => Promise<unknown>
      readGoalReport: () => Promise<unknown>
    }
    const target = { repository: 'org/repo', base: 'main', taskId: 'task-1' as TeamTaskId }
    reconcileCommit.mockResolvedValueOnce({ ok: true, value: undefined })
    await expect(actions.reconcileCommit(target.taskId, 4)).resolves.toBeNull()
    expect(reconcileCommit).toHaveBeenCalledExactlyOnceWith('chosen-session', target.taskId, 4)
    reconcileCommit.mockResolvedValueOnce({ ok: false, error: new RemoteError('gateway/internal', 'lost reply', {}) })
    await expect(actions.reconcileCommit(target.taskId, 4)).resolves.toBe('lost reply')
    const launchRequest: TeamSpecialistRequest = { taskId: target.taskId, action: 'review', expectedRevision: 4,
      expectedSha: 'b'.repeat(40), draftRevision: 1, assignmentRevision: 0 }
    launchSpecialist.mockResolvedValueOnce({ ok: true, value: SessionId('reviewer') })
    await expect(actions.launchSpecialist(launchRequest)).resolves.toBeNull()
    expect(launchSpecialist).toHaveBeenCalledExactlyOnceWith('chosen-session', launchRequest)
    launchSpecialist.mockResolvedValueOnce({ ok: false, error: new RemoteError('gateway/internal', 'lost reply', {}) })
    await expect(actions.launchSpecialist(launchRequest)).resolves.toBe('lost reply')
    stopWriter.mockResolvedValueOnce({ ok: true, value: undefined })
    await expect(actions.stopWriter(target.taskId, 4)).resolves.toBeNull()
    expect(stopWriter).toHaveBeenCalledExactlyOnceWith('chosen-session', target.taskId, 4)
    stopWriter.mockResolvedValueOnce({ ok: false, error: new RemoteError('gateway/internal', 'lost reply', {}) })
    await expect(actions.stopWriter(target.taskId, 4)).resolves.toBe('lost reply')
    const prInput = { ...target, action: 'refresh' as const, expectedRevision: 4, expectedSha: 'a'.repeat(40) }
    const pull = { ...target, headSha: prInput.expectedSha, taskRevision: 4, phase: 'published' as const }
    pullRequest.mockResolvedValueOnce({ ok: true, value: pull })
    await expect(actions.pullRequest(prInput)).resolves.toEqual(pull)
    expect(pullRequest).toHaveBeenCalledExactlyOnceWith('chosen-session', prInput)
    pullRequest.mockResolvedValueOnce({ ok: false, error: new RemoteError('gateway/internal', 'no response', {}) })
    await expect(actions.pullRequest(prInput)).resolves.toBe('no response')
    updateTask.mockResolvedValueOnce({ ok: true, value: { id: 'task-1' } as never })
    await expect(actions.reassignTask('task-1', 'child-2', 3)).resolves.toBeNull()
    expect(updateTask).toHaveBeenLastCalledWith('chosen-session', { taskId: 'task-1', expectedRevision: 3, action: 'reassign', owner: 'child-2' })
    updateTask.mockResolvedValueOnce({ ok: true, value: { id: 'task-1' } as never })
    await expect(actions.editTaskCriterion('task-1', 'new criterion', 4)).resolves.toBeNull()
    expect(updateTask).toHaveBeenLastCalledWith('chosen-session', { taskId: 'task-1', expectedRevision: 4, action: 'edit', description: 'new criterion' })
    updateTask.mockResolvedValueOnce({ ok: false, error: new RemoteError('gateway/internal', 'stale revision', {}) })
    await expect(actions.editTaskCriterion('task-1', 'new criterion', 4)).resolves.toBe('stale revision')
    const history = { confirmed: true, rows: [] }
    getTaskHistory.mockResolvedValueOnce({ ok: true, value: history })
    await expect(actions.readHistory(target.taskId)).resolves.toEqual(history)
    expect(getTaskHistory).toHaveBeenCalledWith('chosen-session', 'task-1')
    getTaskHistory.mockResolvedValueOnce({ ok: false, error: new RemoteError('gateway/internal', 'read failed', {}) })
    await expect(actions.readHistory(target.taskId)).resolves.toBeNull()
    const recovery = { paused: false, stopping: false, tasks: [], members: [] }
    getRecovery.mockResolvedValueOnce({ ok: true, value: recovery })
    await expect(actions.readRecovery()).resolves.toEqual(recovery)
    expect(getRecovery).toHaveBeenCalledWith('chosen-session')
    getRecovery.mockResolvedValueOnce({ ok: false, error: new RemoteError('gateway/internal', 'read failed', {}) })
    await expect(actions.readRecovery()).resolves.toBeNull()
    const usage = { requests: 0, knownTokens: 0, unknownRequests: 0, activeMs: 0, wallMs: 0, incomplete: false, members: [] }
    getUsage.mockResolvedValueOnce({ ok: true, value: usage })
    await expect(actions.readUsage()).resolves.toEqual(usage)
    expect(getUsage).toHaveBeenCalledWith('chosen-session')
    getUsage.mockResolvedValueOnce({ ok: false, error: new RemoteError('gateway/internal', 'read failed', {}) })
    await expect(actions.readUsage()).resolves.toBeNull()
    getDraft.mockResolvedValueOnce({ ok: true, value: { taskId: 'task-1', taskRevision: 4, confirmed: false } as never })
    await expect(actions.readTaskDraft('task-1')).resolves.toEqual({ taskId: 'task-1', taskRevision: 4, confirmed: false })
    getDraft.mockResolvedValueOnce({ ok: false, error: new RemoteError('gateway/internal', 'read failed', {}) })
    await expect(actions.readTaskDraft('task-1')).resolves.toBeNull()
    getGoalReport.mockResolvedValueOnce({ ok: true, value: { seq: 4 } })
    await expect(actions.readGoalReport()).resolves.toEqual({ seq: 4 })
    getGoalReport.mockResolvedValueOnce({ ok: true, value: null })
    await expect(actions.readGoalReport()).resolves.toBeNull()
    getGoalReport.mockResolvedValueOnce({ ok: true, value: undefined })
    await expect(actions.readGoalReport()).resolves.toBeNull()
    getGoalReport.mockResolvedValueOnce({ ok: false, error: new RemoteError('gateway/internal', 'read failed', {}) })
    await expect(actions.readGoalReport()).resolves.toBeNull()
    const overlayEntry = () => b.ctx.slots.entries('shell.overlay').find(candidate => candidate.component === TeamDisableConfirmation)
    const overlayValue: object = overlayEntry()!.inject!()
    const overlay = overlayValue as TeamDisableConfirmationInjected
    const request = overlay.hooks.disableRequest
    expect(request.getSnapshot()).toBeNull()
    const beforeConfirmation = setEnabled.mock.calls.length
    const injectMode = entry()!.inject as (sessionId: SessionId) => TeamModeToggleInjected & Record<string, unknown>
    const mode = injectMode(SessionId('chosen-session'))
    mode.requestDisableConfirmation()
    expect(request.getSnapshot()).toEqual({ sessionId: 'chosen-session' })
    expect(setEnabled).toHaveBeenCalledTimes(beforeConfirmation)
    overlay.cancelDisable(SessionId('other-session'))
    expect(request.getSnapshot()).toEqual({ sessionId: 'chosen-session' })
    setEnabled.mockResolvedValueOnce({ ok: true, value: undefined })
    await expect(overlay.disableTeam(SessionId('chosen-session'))).resolves.toBeNull()
    expect(setEnabled).toHaveBeenLastCalledWith('chosen-session', false)
    // The mode toggle and reassignment actions report each execution outcome too.
    setEnabled.mockResolvedValueOnce({ ok: false, error: new RemoteError('gateway/internal', 'mode refused', {}) })
    await expect(mode.selectTeamMode(false)).resolves.toBe('mode refused')
    expect(setEnabled).toHaveBeenLastCalledWith('chosen-session', false)
    updateTask.mockResolvedValueOnce({ ok: false, error: new RemoteError('gateway/internal', 'reassign refused', {}) })
    await expect(actions.reassignTask('task-1', 'child-2', 3)).resolves.toBe('reassign refused')
    expect(updateTask).toHaveBeenLastCalledWith('chosen-session', { taskId: 'task-1', expectedRevision: 3, action: 'reassign', owner: 'child-2' })
    overlay.cancelDisable(SessionId('chosen-session'))
    expect(request.getSnapshot()).toBeNull()
    mode.requestDisableConfirmation()
    await b.fiber.dispose()
    expect(entry()).toBeUndefined()
    expect(stripEntry()).toBeUndefined()
    expect(overlayEntry()).toBeUndefined()
    expect(request.getSnapshot()).toBeNull()
  })

  it('re-registers when the conversation header slot is declared again', async () => {
    const b = await bench()
    const setEnabled = vi.fn<Context['remote']['agentTeams']['setEnabled']>()
    new TestRemote(b.ctx, { agentTeams: { setEnabled, setPaused: vi.fn(), updateTask: vi.fn(), getDraft: vi.fn(), getUsage: vi.fn() } })
    await vi.waitFor(() => { expect(b.entry()).toBeDefined() })
    b.collapseHeader()
    expect(b.entry()).toBeUndefined()
    b.ctx.slots.register({
      name: 'root',
      children: { 'conversation.session.header.actions.subagent.footer': { kind: 'list', scope: 'session' } },
    } as never, () => null)
    await Promise.resolve()
    expect(b.entry()).toBeDefined()
    await b.fiber.dispose()
  })

  it('binds Team command receipts to the command slot lifetime without Remote services', async () => {
    const b = await bench()
    const entry = () => b.ctx.slots.entries('conversation.chat.commandview').find(value => value.component === TeamCommandRow)
    expect(entry()).toBeUndefined()
    b.collapseHeader()
    const registerParent = () => b.ctx.slots.register({
      name: 'root',
      children: { 'conversation.chat.commandview': { kind: 'keyed', scope: 'session' } },
    } as never, () => null)
    const collapse = registerParent()
    await vi.waitFor(() => { expect(entry()).toBeDefined() })
    expect(entry()).toMatchObject({ options: { key: 'team' }, locale: 'agent-team' })
    expect(entry()!.inject).toBeUndefined()
    collapse()
    expect(entry()).toBeUndefined()
    registerParent()
    await vi.waitFor(() => { expect(entry()).toBeDefined() })
    await b.fiber.dispose()
    expect(entry()).toBeUndefined()
  })

  it('keeps the node half inert', () => {
    expect(() => { nodeApply() }).not.toThrow()
  })
})
