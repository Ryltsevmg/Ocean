// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { createSnapshotStore } from '@ocean/ocean-client-store'
import type { ShortcutCatalogEntry, ShortcutCommandId } from '@ocean/ocean-client-shortcuts/client'
import { allowAllAccess, bindSnapshotSelector, contextMenuHook, makeTranslate } from '@ocean/ocean-client-test-runtime'
import { CommandPalette, type CommandPaletteProps } from '../src/client/Palette.tsx'
import { createPaletteStore } from '../src/client/palette-store.ts'
import { en } from '../src/client/locales.ts'

afterEach(cleanup)

type CatalogStore = ReturnType<typeof createSnapshotStore<readonly ShortcutCatalogEntry[]>>

const catalog = (): CatalogStore => createSnapshotStore<readonly ShortcutCatalogEntry[]>([
  { id: 'shortcuts.open' as ShortcutCommandId, label: 'Open shortcuts', aliases: ['keyboard shortcuts'], keys: ['⌘', '/'], aria: 'Meta+/',
    binding: null, modified: false, conflicts: [], issue: null },
  { id: 'settings.open' as ShortcutCommandId, label: 'Open settings', aliases: ['preferences', 'options'], keys: [],
    aria: undefined, binding: null, modified: false, conflicts: [], issue: null },
  { id: 'session.new' as ShortcutCommandId, label: 'New session', aliases: ['create session'], keys: ['⌘', 'N'], aria: 'Meta+N',
    binding: null, modified: false, conflicts: [], issue: null },
])

function mount() {
  const store = createPaletteStore().create()
  const rows = catalog()
  const invoke = vi.fn<CommandPaletteProps['invoke']>()
  const unread = (): never => { throw new Error('The palette reads only its catalog') }
  const props: CommandPaletteProps = {
    useStore: bindSnapshotSelector(store.store), actions: store.actions,
    useCatalog: bindSnapshotSelector(rows), invoke, t: makeTranslate(en),
    usePanelInfo: unread, useSessions: unread, useSessionStatus: unread, useSessionRetainInfo: unread,
    useWorkspaces: unread, useContextMenu: contextMenuHook(), useResource: unread, ...allowAllAccess,
  }
  const view = render(<CommandPalette {...props} />)
  return { store, rows, invoke, view }
}

describe('CommandPalette', () => {
  it('filters by label and alias, navigates, runs the selected command, and closes', () => {
    const h = mount()
    expect(screen.queryByRole('dialog')).toBeNull()
    act(() => { h.store.actions.open() })
    const search = screen.getByRole('searchbox')
    expect(document.activeElement).toBe(search)
    expect(screen.getAllByRole('option')).toHaveLength(3)

    fireEvent.change(search, { target: { value: 'preferences' } })
    expect(screen.getAllByRole('option')).toHaveLength(1)
    fireEvent.keyDown(search, { key: 'Enter' })
    expect(h.invoke).toHaveBeenCalledWith('settings.open', expect.objectContaining({ source: 'menu', region: 'page', modal: null }))
    expect(h.store.store.getSnapshot().open).toBe(false)

    act(() => { h.store.actions.open() })
    const reopened = screen.getByRole('searchbox')
    fireEvent.keyDown(reopened, { key: 'ArrowDown' })
    expect(screen.getAllByRole('option')[1]!.getAttribute('aria-selected')).toBe('true')
    fireEvent.keyDown(reopened, { key: 'ArrowUp' })
    expect(screen.getAllByRole('option')[0]!.getAttribute('aria-selected')).toBe('true')
    fireEvent.keyDown(reopened, { key: 'ArrowUp' })
    expect(screen.getAllByRole('option')[2]!.getAttribute('aria-selected')).toBe('true')
    fireEvent.keyDown(reopened, { key: 'Enter' })
    expect(h.invoke).toHaveBeenLastCalledWith('session.new', expect.any(Object))
    h.view.unmount()
  })

  it('runs a clicked command, closes from the button and Escape, and reports an empty search', () => {
    const h = mount()
    act(() => { h.store.actions.open() })
    fireEvent.click(screen.getByRole('button', { name: /^New session/ }))
    expect(h.invoke).toHaveBeenCalledWith('session.new', expect.any(Object))
    act(() => { h.store.actions.open() })
    fireEvent.click(screen.getByRole('button', { name: en['palette.close'] }))
    expect(h.store.store.getSnapshot().open).toBe(false)
    act(() => { h.store.actions.open() })
    const search = screen.getByRole('searchbox')
    fireEvent.keyDown(search, { key: 'Escape' })
    expect(h.store.store.getSnapshot().open).toBe(false)

    h.invoke.mockClear()
    act(() => { h.store.actions.open() })
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'zzz' } })
    expect(screen.getByRole('status').textContent).toBe(en['palette.empty'])
    fireEvent.keyDown(screen.getByRole('searchbox'), { key: 'ArrowDown' })
    fireEvent.keyDown(screen.getByRole('searchbox'), { key: 'Enter' })
    expect(h.invoke).not.toHaveBeenCalled()
    h.view.unmount()
  })
})
