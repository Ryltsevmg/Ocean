// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { WorkspaceId, WorkspaceTeamRevision } from '@ocean/ocean-api-remotes/client'
import { projectTeamActions, type ProjectTeam } from '../src/client/team-settings.ts'
import { ProjectTeamEditor } from '../src/client/ProjectTeamEditor.tsx'
import { en } from '../src/client/locales.ts'

afterEach(cleanup)
const workspaceId = 'project' as WorkspaceId
const revision = 'first' as WorkspaceTeamRevision
const route = { provider: 'local', model: 'one' }
const fallback = { ...route, reasoningEffort: 'low' }
const denied = { ok: false, error: { code: 'gateway/bad-request', message: 'offline' } }
const success = (value: unknown) => ({ ok: true, value })
const request = { workspaceId, expectedRevision: null, policy: null }

function host() {
  const roster = vi.fn(async () => success({ presets: [
    { id: 'teamwork-engineer', name: 'Engineer', hidden: true },
    { id: 'teamwork-qa', hidden: true },
    { id: 'other', hidden: true },
    { id: 'teamwork-coordinator' },
    { id: 'teamwork-invalid', hidden: true, broken: 'missing' },
  ] }))
  const read = vi.fn(async () => success(null))
  const write = vi.fn(async () => success(null))
  const catalog = vi.fn(async () => success({
    groups: [{ id: 'local', name: 'Local', models: [
      { id: 'one', name: 'One', reasoning: { efforts: [{ id: 'low', name: 'Low' }] } },
      { id: 'two', name: 'Two' }, { id: 'forbidden', name: 'Other' },
    ] }],
    failures: [{ id: 'missing' }],
  }))
  const selection = { enabled: true, allowedModels: [route, { ...route, model: 'two' }, { ...route, provider: 'missing' }] }
  const actions = projectTeamActions({
    remote: {
      workspace: { getTeamSettings: read, setTeamSettings: write, getKnowledge: read, changeKnowledge: write },
      session: { modelCatalog: catalog },
      agentPresets: { list: roster },
    },
    configForms: {
      get: (ns: string) => ({ getSnapshot: () => ({ value: ns === 'subagent' ? { maxActiveSubagents: 2 } : selection }) }),
    },
    locale: { bind: () => (key: keyof typeof en) => en[key] },
  } as never)
  return { read, write, roster, catalog, selection, ...actions }
}

it('intersects the approved routes with available models and their adapter-specific efforts', async () => {
  const h = host()
  const project = await h.loadTeam(workspaceId)
  expect(project.specialists.map(row => row.preset)).toEqual(['teamwork-engineer', 'teamwork-qa'])
  expect(project.profiles.map(row => row.route)).toEqual([route, fallback, { ...route, model: 'two' }])
  expect(project.unavailable).toBe(true)
  h.selection.enabled = false
  expect((await h.loadTeam(workspaceId)).profiles).toEqual([])
  expect(h.catalog).toHaveBeenCalledOnce()
  await h.saveTeam(request)
  expect(h.write).toHaveBeenCalledWith(request)
})

it('surfaces unavailable project data, conflicting revisions and write refusals', async () => {
  const h = host()
  for (const method of [h.read, h.roster, h.catalog]) {
    method.mockRejectedValueOnce(new Error('offline'))
    await expect(h.loadTeam(workspaceId)).rejects.toThrow('offline')
    method.mockResolvedValueOnce(denied as never)
    await expect(h.loadTeam(workspaceId)).rejects.toThrow('offline')
  }
  h.write.mockResolvedValueOnce(denied as never)
  await expect(h.saveTeam(request)).rejects.toThrow('offline')
  h.write.mockResolvedValueOnce({ ok: false, error: { code: 'workspace/team-conflict' } } as never)
  await expect(h.saveTeam(request)).rejects.toThrow(en.teamConflict)
})

it('keeps project memory failures distinct from policy changes', async () => {
  const h = host()
  const change = { workspaceId, expectedRevision: revision, index: 0, input: null }
  h.read.mockResolvedValueOnce(denied as never)
  await expect(h.loadKnowledge(workspaceId)).rejects.toThrow('offline')
  expect(await h.loadKnowledge(workspaceId)).toBeNull()
  h.write.mockResolvedValueOnce(denied as never)
  await expect(h.changeKnowledge(change)).rejects.toThrow(en.noteInvalid)
  h.write.mockResolvedValueOnce({ ok: false, error: { code: 'workspace/team-conflict' } } as never)
  await expect(h.changeKnowledge(change)).rejects.toThrow(en.noteConflict)
  h.write.mockResolvedValueOnce({ ok: false, error: { code: 'gateway/unavailable', message: 'offline' } } as never)
  await expect(h.changeKnowledge(change)).rejects.toThrow('offline')
  const empty = { revision, entries: [] }
  h.write.mockResolvedValueOnce(success(empty))
  expect(await h.changeKnowledge(change)).toEqual(empty)
  expect(h.write).toHaveBeenCalledWith(change)
})

function show(data: ProjectTeam, readable = true, writable = true,
  extra: { openTeamChat?: (id: typeof workspaceId) => Promise<boolean>; canOpen?: boolean; closeSettings?: () => void } = {}) {
  const loadTeam = vi.fn(async () => data)
  const saveTeam = vi.fn(async () => {})
  const translations = new Map<string, string>(Object.entries(en))
  render(<ProjectTeamEditor {...{ workspaceId, loadTeam, saveTeam }} title="Project" t={key => translations.get(key) ?? key}
    {...extra}
    useWorkspaceAccess={(_id, action) => action === 'workspace/getTeamSettings' ? readable
      : action === 'session/openTeamChat' ? extra.canOpen ?? true : writable} />)
  return { loadTeam, saveTeam }
}
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }))
const choose = (name: string) => fireEvent.click(screen.getByRole('menuitem', { name }))
const data: ProjectTeam = {
  limit: 2, unavailable: true, specialists: [{ preset: 'teamwork-engineer', name: 'Engineer' }],
  saved: null, profiles: [{ name: 'One', route }, { name: 'Low', route: fallback }],
}

it('stages an authorized pairing, clears a redundant fallback and commits the exact limit', async () => {
  const { saveTeam } = show(data)
  click(en.teamSetup)
  click(en.close)
  const input = await screen.findByRole('spinbutton')
  fireEvent.change(input, { target: { value: '3' } })
  expect(screen.getByRole<HTMLButtonElement>('button', { name: en.teamSave }).disabled).toBe(true)
  fireEvent.change(input, { target: { value: '1' } })
  click(/^Primary/)
  fireEvent.keyDown(screen.getByRole('menuitem', { name: 'One' }), { key: 'Escape' })
  click(/^Primary/)
  choose('One')
  click(/^Fallback/)
  choose('Low')
  click(/^Primary/)
  choose('One')
  expect(screen.getByRole('button', { name: /Fallback.*Low/ })).toBeTruthy()
  click(/^Primary/)
  choose('Low')
  expect(screen.getByRole('button', { name: /Fallback.*None/ })).toBeTruthy()
  click(/^Primary/)
  choose(en.teamInherit)
  expect(screen.queryByRole('button', { name: /^Fallback/ })).toBeNull()
  click(/^Primary/)
  choose('One')
  click(/^Fallback/)
  choose('Low')
  click(/^Fallback/)
  choose(en.teamNone)
  click(/^Fallback/)
  choose('Low')
  click(en.teamSave)
  expect(saveTeam).toHaveBeenCalledWith({
    ...request, policy: { maxParallel: 1, roles: [{ preset: 'teamwork-engineer', primary: route, fallback }] },
  })
  await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
})

it('preserves a failed edit for reload and supports removal of unavailable profiles', async () => {
  const { loadTeam, saveTeam } = show({ ...data, unavailable: false, profiles: [], specialists: [{ preset: 'teamwork-new', name: 'New' }],
    saved: { revision, maxParallel: 1, roles: [{ preset: 'retired', primary: route }] } })
  loadTeam.mockRejectedValueOnce('offline')
  click(en.teamSetup)
  await screen.findByText('offline')
  click(en.projectRetry)
  fireEvent.click(await screen.findByRole('checkbox', { name: /retired/ }))
  fireEvent.click(screen.getByRole('checkbox', { name: 'New' }))
  saveTeam.mockRejectedValueOnce(new Error('conflict'))
  click(en.teamSave)
  await screen.findByText('conflict')
  expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'New' }).checked).toBe(true)
  click(en.teamReset)
  expect(saveTeam).toHaveBeenLastCalledWith({ ...request, expectedRevision: revision })
  await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
})

it('respects read and write permissions independently', async () => {
  show(data, false)
  expect(screen.queryByRole('button')).toBeNull()
  show({ ...data, limit: undefined }, true, false)
  click(en.teamSetup)
  expect((await screen.findByRole<HTMLInputElement>('spinbutton')).disabled).toBe(true)
  click(en.close)
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('starts the team chat from the editor and keeps failures visible', async () => {
  const closeSettings = vi.fn()
  const openTeamChat = vi.fn(async () => false)
  show(data, true, true, { openTeamChat, closeSettings })
  click(en.teamChat)
  await screen.findByText(en.teamChatPending)
  expect(closeSettings).not.toHaveBeenCalled()
  openTeamChat.mockResolvedValueOnce(true)
  click(en.teamChat)
  await waitFor(() => { expect(closeSettings).toHaveBeenCalledOnce() })
  openTeamChat.mockRejectedValueOnce(new Error('offline'))
  click(en.teamChat)
  await screen.findByText('offline')
})

it('hides the team chat entry without permission and works without a settings closer', async () => {
  show(data, true, true, { openTeamChat: vi.fn(async () => true), canOpen: false })
  expect(screen.queryByRole('button', { name: en.teamChat })).toBeNull()
  show(data, true, true, { openTeamChat: vi.fn(async () => true) })
  click(en.teamChat)
  await waitFor(() => { expect(screen.queryByRole('button', { name: en.teamChat })).not.toBeNull() })
})
