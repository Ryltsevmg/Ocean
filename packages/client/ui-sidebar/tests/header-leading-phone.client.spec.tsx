// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { PhoneNavigation } from '../src/client/HeaderLeadingControls.tsx'
import type { MainPanelId } from '@ocean/ocean-client-ui-layout/client'
import type { SidebarPanelMetadata } from '../src/client/contract/slots.ts'

type Props = Parameters<typeof PhoneNavigation>[0]
/** The props PhoneNavigation reads; the standing seats it never calls stay off the double. */
type Double = Pick<Props, 'usePanels' | 'usePanelInfo' | 'useRemoteAccess' | 'toggleSidebar' | 'startSession' | 'selectPanel' | 'showChat' | 't'>

const COPY: Record<string, string> = {
  'navigation.label': 'Navigation',
  'phone.chats': 'Chats',
  'phone.tasks': 'Tasks',
  'session.new.label': 'New session',
}
const schedule = { id: 'schedules' } as SidebarPanelMetadata

afterEach(() => {
  cleanup()
  delete document.documentElement.dataset.platform
  vi.unstubAllGlobals()
})

function mount({
  coarse = true,
  panels = [],
  active = null,
  canStart = true,
}: { coarse?: boolean; panels?: readonly SidebarPanelMetadata[]; active?: MainPanelId | null; canStart?: boolean } = {}) {
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: coarse })))
  const toggleSidebar = vi.fn()
  const startSession = vi.fn()
  const selectPanel = vi.fn()
  const showChat = vi.fn()
  const props: Double = {
    usePanels: select => select(panels),
    usePanelInfo: select => select({ activePanelId: active }),
    useRemoteAccess: () => canStart,
    toggleSidebar, startSession, selectPanel, showChat,
    t: key => COPY[key] ?? key,
  }
  render(<PhoneNavigation {...(props as Props)} />)
  return { toggleSidebar, startSession, selectPanel, showChat }
}

describe('PhoneNavigation', () => {
  it('renders nothing for fine pointers or the desktop platform', () => {
    mount({ coarse: false })
    expect(screen.queryByRole('navigation')).toBeNull()
    cleanup()
    document.documentElement.dataset.platform = 'darwin'
    mount()
    expect(screen.queryByRole('navigation')).toBeNull()
  })

  it('shows chats, new session, and the schedules panel on touch browsers and routes their actions', () => {
    const b = mount({ panels: [schedule], active: null })
    expect(screen.getByRole('navigation', { name: 'Navigation' })).toBeTruthy()
    const chats = screen.getByRole('button', { name: 'Chats' })
    expect(chats.getAttribute('aria-current')).toBe('page')
    fireEvent.click(chats)
    expect(b.toggleSidebar).toHaveBeenCalledOnce()

    const newSession = screen.getByRole('button', { name: 'New session' })
    fireEvent.click(newSession)
    expect(b.startSession).toHaveBeenCalledOnce()

    const tasks = screen.getByRole('button', { name: 'Tasks' })
    expect(tasks.getAttribute('aria-current')).toBeNull()
    fireEvent.click(tasks)
    expect(b.selectPanel).toHaveBeenCalledExactlyOnceWith('schedules')
  })

  it('routes the chats control to showChat and marks the active schedules panel', () => {
    const b = mount({ panels: [schedule], active: schedule.id })
    const chats = screen.getByRole('button', { name: 'Chats' })
    expect(chats.getAttribute('aria-current')).toBeNull()
    fireEvent.click(chats)
    expect(b.showChat).toHaveBeenCalledOnce()
    const tasks = screen.getByRole('button', { name: 'Tasks' })
    expect(tasks.getAttribute('aria-current')).toBe('page')
  })

  it('hides New Session and the schedules panel when access or the panel list excludes them', () => {
    mount({ canStart: false })
    expect(screen.getByRole('button', { name: 'Chats' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'New session' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Tasks' })).toBeNull()
  })
})
