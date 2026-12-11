import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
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
    const setPaused = vi.fn<Context['remote']['agentTeams']['setPaused']>()
    const updateTask = vi.fn<Context['remote']['agentTeams']['updateTask']>()
    const getDraft = vi.fn<Context['remote']['agentTeams']['getDraft']>()
    new TestRemote(b.ctx, { agentTeams: { setEnabled, setPaused, updateTask, getDraft } })
    await vi.waitFor(() => { expect(entry()).toBeDefined() })
    const boardEntry = b.entry()!
    expect(boardEntry).toMatchObject({ options: { id: 'agent-team' }, locale: 'agent-team' })
    const stripEntry = () => b.ctx.slots.entries('conversation.input.dock')
      .find(candidate => candidate.component === TeamDelegationStrip)
    expect(stripEntry()).toMatchObject({ options: { id: 'agent-team', order: 10 }, locale: 'agent-team' })
    const stripInjected = stripEntry()!.inject as (sessionId: SessionId) => Record<string, unknown>
    const stripValue: object = stripInjected(SessionId('chosen-session'))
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
    const boardInjected = boardEntry.inject as (sessionId: SessionId) => Record<string, unknown>
    const boardValue: object = boardInjected(SessionId('chosen-session'))
    const actions = boardValue as {
      reassignTask: (taskId: string, owner: string, expectedRevision: number) => Promise<string | null>
      editTaskCriterion: (taskId: string, description: string, expectedRevision: number) => Promise<string | null>
      readTaskDraft: (taskId: string) => Promise<unknown>
    }
    updateTask.mockResolvedValueOnce({ ok: true, value: { id: 'task-1' } as never })
    await expect(actions.reassignTask('task-1', 'child-2', 3)).resolves.toBeNull()
    expect(updateTask).toHaveBeenLastCalledWith('chosen-session', { taskId: 'task-1', expectedRevision: 3, action: 'reassign', owner: 'child-2' })
    updateTask.mockResolvedValueOnce({ ok: true, value: { id: 'task-1' } as never })
    await expect(actions.editTaskCriterion('task-1', 'new criterion', 4)).resolves.toBeNull()
    expect(updateTask).toHaveBeenLastCalledWith('chosen-session', { taskId: 'task-1', expectedRevision: 4, action: 'edit', description: 'new criterion' })
    updateTask.mockResolvedValueOnce({ ok: false, error: new RemoteError('gateway/internal', 'stale revision', {}) })
    await expect(actions.editTaskCriterion('task-1', 'new criterion', 4)).resolves.toBe('stale revision')
    getDraft.mockResolvedValueOnce({ ok: true, value: { taskId: 'task-1', taskRevision: 4, confirmed: false } as never })
    await expect(actions.readTaskDraft('task-1')).resolves.toEqual({ taskId: 'task-1', taskRevision: 4, confirmed: false })
    getDraft.mockResolvedValueOnce({ ok: false, error: new RemoteError('gateway/internal', 'read failed', {}) })
    await expect(actions.readTaskDraft('task-1')).resolves.toBeNull()
    const overlayEntry = () => b.ctx.slots.entries('shell.overlay').find(candidate => candidate.component === TeamDisableConfirmation)
    const overlayValue: object = overlayEntry()!.inject!()
    const overlay = overlayValue as TeamDisableConfirmationInjected
    const request = overlay.hooks.disableRequest
    expect(request.getSnapshot()).toBeNull()
    const beforeConfirmation = setEnabled.mock.calls.length
    const mode = (entry()!.inject as (sessionId: SessionId) => Record<string, unknown>)(SessionId('chosen-session')) as unknown as TeamModeToggleInjected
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
    new TestRemote(b.ctx, { agentTeams: { setEnabled, setPaused: vi.fn(), updateTask: vi.fn(), getDraft: vi.fn() } })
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
