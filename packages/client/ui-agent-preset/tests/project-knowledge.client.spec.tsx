// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { WorkspaceId, WorkspaceKnowledge, WorkspaceTeamRevision } from '@ocean/ocean-api-remotes/client'
import { ProjectKnowledge } from '../src/client/ProjectKnowledge.tsx'
import { en } from '../src/client/locales.ts'

type Props = Parameters<typeof ProjectKnowledge>[0]
const workspaceId = 'project' as WorkspaceId
const revision = 'rev-1' as WorkspaceTeamRevision
const first = { kind: 'rule' as const, text: 'Keep tests green', source: 'handbook', confirmedAt: '2026-01-02T03:04:05.000Z' }
const second = { kind: 'decision' as const, text: 'Use React', source: 'design', confirmedAt: '2026-02-03T04:05:06.000Z' }
const knowledge: WorkspaceKnowledge = { revision, entries: [first, second] }

afterEach(cleanup)

function mount(options: {
  read?: boolean
  write?: boolean
  loadKnowledge?: Props['loadKnowledge']
  changeKnowledge?: Props['changeKnowledge']
} = {}) {
  const loadKnowledge = options.loadKnowledge ?? vi.fn(async () => knowledge)
  const changeKnowledge = options.changeKnowledge ?? vi.fn(async () => knowledge)
  const t: Props['t'] = key => (en as Record<string, string>)[key] ?? key
  const props: Props = {
    workspaceId, title: 'Project', t, loadKnowledge, changeKnowledge,
    useWorkspaceAccess: (_id, action) => action === 'workspace/getKnowledge'
      ? options.read ?? true
      : action === 'workspace/changeKnowledge' ? options.write ?? true : false,
  }
  render(<ProjectKnowledge {...props} />)
  return { loadKnowledge, changeKnowledge }
}

const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }))
const clickAll = (name: string | RegExp, index: number) => fireEvent.click(screen.getAllByRole('button', { name })[index]!)

describe('ProjectKnowledge', () => {
  it('renders nothing without read access', () => {
    mount({ read: false })
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('loads notes after confirmation, blocks closing while busy, and recovers from errors', async () => {
    const pending = Promise.withResolvers<WorkspaceKnowledge | null>()
    const loadKnowledge = vi.fn()
      .mockImplementationOnce(() => pending.promise)
      .mockRejectedValueOnce('plain failure')
      .mockResolvedValueOnce(knowledge)
    mount({ loadKnowledge })

    click(en.memory)
    expect(loadKnowledge).toHaveBeenCalledExactlyOnceWith(workspaceId)
    expect(screen.getByRole('status').textContent).toBe(en.projectLoading)
    click(en.close)
    expect(screen.getByRole('dialog')).toBeTruthy()
    pending.reject(new Error('offline'))
    await screen.findByText('offline')
    expect(screen.getByRole('alert').textContent).toBe('offline')
    click(en.close)
    expect(screen.queryByRole('dialog')).toBeNull()

    click(en.memory)
    await screen.findByText('plain failure')
    expect(screen.getByRole('alert').textContent).toBe('plain failure')
    click(en.noteReload)
    await screen.findByText(second.text)
    expect(loadKnowledge).toHaveBeenCalledTimes(3)
    click(en.close)
  })

  it('adds a note through kind, text, and source edits, then cancels a draft', async () => {
    const pending = Promise.withResolvers<WorkspaceKnowledge>()
    const changeKnowledge = vi.fn(async () => pending.promise)
    mount({ changeKnowledge })
    click(en.memory)
    await screen.findByText(first.text)
    click(en.noteAdd)
    const confirm = screen.getByRole<HTMLButtonElement>('button', { name: en.noteConfirm })
    expect(confirm.disabled).toBe(true)
    expect(screen.getByRole('button', { name: en.decision }).getAttribute('aria-pressed')).toBe('true')
    click(en.rule)
    expect(screen.getByRole('button', { name: en.rule }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByRole('button', { name: en.decision }).getAttribute('aria-pressed')).toBe('false')
    fireEvent.change(screen.getByLabelText(en.noteSource), { target: { value: 'handbook' } })
    expect(screen.getByRole<HTMLButtonElement>('button', { name: en.noteConfirm }).disabled).toBe(true)
    fireEvent.change(screen.getByLabelText(en.noteText), { target: { value: 'New rule' } })
    expect(screen.getByRole<HTMLButtonElement>('button', { name: en.noteConfirm }).disabled).toBe(false)
    click(en.noteConfirm)
    expect(screen.getByRole('button', { name: en.noteConfirm }).hasAttribute('disabled')).toBe(true)
    expect(changeKnowledge).toHaveBeenCalledExactlyOnceWith({
      workspaceId, expectedRevision: revision, index: 2,
      input: { kind: 'rule', text: 'New rule', source: 'handbook' },
    })
    pending.resolve({ revision, entries: [first, second, {
      kind: 'rule', text: 'New rule', source: 'handbook', confirmedAt: '2026-03-04T05:06:07.000Z',
    }] })
    await screen.findByText('New rule')
    expect(screen.getByRole('dialog')).toBeTruthy()

    click(en.noteAdd)
    click(en.noteCancel)
    expect(screen.queryByLabelText(en.noteText)).toBeNull()
    expect(screen.getByText(first.text)).toBeTruthy()
  })

  it('edits an existing note and removes one through a removal draft', async () => {
    const updated: WorkspaceKnowledge = {
      revision: 'rev-2' as WorkspaceTeamRevision,
      entries: [{ ...first, text: 'Edited rule', source: 'edited' }, second],
    }
    const afterDelete: WorkspaceKnowledge = { revision: 'rev-3' as WorkspaceTeamRevision, entries: [second] }
    const changeKnowledge = vi.fn()
      .mockResolvedValueOnce(updated)
      .mockResolvedValueOnce(afterDelete)
    const loadKnowledge = vi.fn(async () => knowledge)
    mount({ loadKnowledge, changeKnowledge })
    click(en.memory)
    await screen.findByText(first.text)
    clickAll(en.noteEdit, 0)
    expect(screen.getByLabelText<HTMLInputElement>(en.noteText).value).toBe(first.text)
    fireEvent.change(screen.getByLabelText(en.noteText), { target: { value: 'Edited rule' } })
    fireEvent.change(screen.getByLabelText(en.noteSource), { target: { value: 'edited' } })
    click(en.noteConfirm)
    await waitFor(() => { expect(changeKnowledge).toHaveBeenNthCalledWith(1, {
      workspaceId, expectedRevision: revision, index: 0, input: { kind: 'rule', text: 'Edited rule', source: 'edited' },
    }) })
    await screen.findByText('Edited rule')

    clickAll(en.noteDelete, 0)
    expect(screen.getByText('Edited rule')).toBeTruthy()
    expect(screen.queryByText(second.text)).toBeNull()
    expect(screen.getByRole('button', { name: en.noteRemove })).toBeTruthy()
    click(en.noteRemove)
    await waitFor(() => { expect(changeKnowledge).toHaveBeenNthCalledWith(2, {
      workspaceId, expectedRevision: 'rev-2', index: 0, input: null,
    }) })
    await screen.findByText(second.text)
    expect(screen.queryByText('Edited rule')).toBeNull()
    click(en.close)
  })

  it('keeps notes read-only without write access and stops adding at the entry limit', async () => {
    mount({ write: false })
    click(en.memory)
    await screen.findByText(first.text)
    expect(screen.getByRole<HTMLButtonElement>('button', { name: en.noteAdd }).disabled).toBe(true)
    for (const button of screen.getAllByRole<HTMLButtonElement>('button', { name: en.noteEdit })) expect(button.disabled).toBe(true)
    for (const button of screen.getAllByRole<HTMLButtonElement>('button', { name: en.noteDelete })) expect(button.disabled).toBe(true)
    click(en.close)

    cleanup()
    const entries = Array.from({ length: 24 }, (_, index) => ({
      ...first, text: `Note ${index}`, source: `source-${index}`,
    }))
    mount({ loadKnowledge: vi.fn(async () => ({ revision, entries })) })
    click(en.memory)
    await screen.findByText('Note 23')
    expect(screen.getByRole<HTMLButtonElement>('button', { name: en.noteAdd }).disabled).toBe(true)
  })
})

it('adds the first note against a missing saved revision', async () => {
  const changeKnowledge = vi.fn(async () => knowledge)
  mount({ loadKnowledge: vi.fn(async () => null), changeKnowledge })
  click(en.memory)
  await screen.findByRole('button', { name: en.noteAdd })
  click(en.noteAdd)
  fireEvent.change(screen.getByLabelText(en.noteSource), { target: { value: 'handbook' } })
  fireEvent.change(screen.getByLabelText(en.noteText), { target: { value: 'First note' } })
  click(en.noteConfirm)
  await waitFor(() => { expect(changeKnowledge).toHaveBeenCalledExactlyOnceWith({
    workspaceId, expectedRevision: null, index: 0, input: { kind: 'decision', text: 'First note', source: 'handbook' },
  }) })
  click(en.close)
})
