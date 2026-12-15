// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  DesktopBrowserBridge, DesktopBrowserLeaseId, DesktopBrowserProfileRequest, DesktopBrowserProfileResult,
} from '../src/types.ts'
import { BrowserSettings } from '../src/client/browser/view/BrowserSettings.tsx'
import { en } from '../src/client/locales.ts'

const storage = 'ocean.browser.profiles.v1'
const LEASE = 'lease-1' as DesktopBrowserLeaseId
const t = (key: string) => (en as Record<string, string>)[key] ?? key
type Handler = (request: DesktopBrowserProfileRequest) => Promise<DesktopBrowserProfileResult>

afterEach(() => {
  cleanup()
  localStorage.clear()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function stubDesktop(handler: Handler) {
  const runProfile = vi.fn((_lease: DesktopBrowserLeaseId, request: DesktopBrowserProfileRequest) => handler(request))
  const release = vi.fn(async () => {})
  const acquire = vi.fn(async () => ({ lease: LEASE, partition: 'persist:test' }))
  const desktop = {
    acquire, release, runProfile,
    onOpenRequested: vi.fn(), onHandoff: vi.fn(), bindAgent: vi.fn(), resumeAgent: vi.fn(), unbindAgent: vi.fn(),
  } as unknown as DesktopBrowserBridge
  return { desktop, acquire, release, runProfile }
}

function mount(desktop: DesktopBrowserBridge, active = 'profile:default', projects: readonly string[] = []) {
  return render(<BrowserSettings t={t as never} desktop={desktop} active={active} projects={projects} />)
}

describe('BrowserSettings profile selection', () => {
  it('saves choices, validates new names, and reports storage failures', async () => {
    const { desktop, runProfile } = stubDesktop(async () => ({ status: 'ok', sites: [] }))
    const view = mount(desktop)
    await waitFor(() => { expect(runProfile).toHaveBeenCalledWith(LEASE, { action: 'manage', operation: 'sites' }) })

    fireEvent.click(view.getByRole('button', { name: en['profile.project'] }))
    expect(localStorage.getItem(storage)).toBe(JSON.stringify({ selected: 'project', names: [] }))
    expect(view.getByText(en['profile.reload'])).toBeTruthy()
    fireEvent.click(view.getByRole('button', { name: en['profile.shared'] }))
    expect(localStorage.getItem(storage)).toBe(JSON.stringify({ selected: 'profile:default', names: [] }))

    fireEvent.click(view.getByRole('button', { name: en['profile.create'] }))
    const name = view.getByLabelText(en['profile.new'])
    const form = name.closest('form')!
    fireEvent.submit(form)
    expect(localStorage.getItem(storage)).toBe(JSON.stringify({ selected: 'profile:default', names: [] }))
    fireEvent.change(name, { target: { value: 'Shared' } })
    fireEvent.submit(form)
    expect(localStorage.getItem(storage)).toBe(JSON.stringify({ selected: 'profile:default', names: [] }))
    fireEvent.change(name, { target: { value: ' Work ' } })
    fireEvent.click(view.getByRole('button', { name: en['profile.add'] }))
    expect(view.getByRole('button', { name: 'Work' }).getAttribute('aria-pressed')).toBe('true')
    expect(localStorage.getItem(storage)).toBe(JSON.stringify({ selected: 'profile:user:Work', names: ['Work'] }))

    vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => { throw new Error('denied') })
    fireEvent.click(view.getByRole('button', { name: en['profile.shared'] }))
    expect(view.getByRole('alert').textContent).toBe(en['passwords.failed'])
  })

  it('lists project scopes for the active project profile and reloads for a pending switch', async () => {
    localStorage.setItem(storage, JSON.stringify({ selected: 'project', names: [] }))
    const { desktop, acquire } = stubDesktop(async () => ({ status: 'ok', sites: [] }))
    const view = mount(desktop, 'project', ['/repo', '/work'])
    await waitFor(() => { expect(acquire).toHaveBeenCalledWith('cwd:/repo') })
    const work = view.getByRole('button', { name: '/work' })
    expect(work.getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(work)
    expect(work.getAttribute('aria-pressed')).toBe('true')
    await waitFor(() => { expect(acquire).toHaveBeenLastCalledWith('cwd:/work') })

    const reload = vi.fn()
    const original = globalThis.location
    Object.defineProperty(globalThis, 'location', { value: { reload }, configurable: true })
    try {
      view.rerender(<BrowserSettings t={t} desktop={desktop} active="profile:default" projects={['/repo', '/work']} />)
      fireEvent.click(view.getByRole('button', { name: en['profile.reload'] }))
      expect(reload).toHaveBeenCalledOnce()
    } finally {
      Object.defineProperty(globalThis, 'location', { value: original, configurable: true })
    }
  })

  it('restores saved named profiles and their selected entry', async () => {
    localStorage.setItem(storage, JSON.stringify({ selected: 'profile:user:Work', names: ['Work'] }))
    const { desktop } = stubDesktop(async () => ({ status: 'ok', sites: [] }))
    const view = mount(desktop, 'profile:user:Work')
    expect(view.getByRole('button', { name: 'Work' }).getAttribute('aria-pressed')).toBe('true')
  })

  it('skips profile data when no project path is available', async () => {
    localStorage.setItem(storage, JSON.stringify({ selected: 'project', names: [] }))
    const { desktop, runProfile } = stubDesktop(async () => ({ status: 'ok', sites: [] }))
    mount(desktop, 'project', [])
    await act(async () => { await Promise.resolve() })
    expect(runProfile).not.toHaveBeenCalled()
  })
})

describe('BrowserSettings profile data', () => {
  it('filters sites and imports passwords across changed and imported outcomes', async () => {
    let forgets = 0
    let imports = 0
    const { desktop, runProfile } = stubDesktop(async (request) => {
      if (request.action === 'manage' && request.operation === 'sites') {
        return forgets === 0
          ? { status: 'ok', sites: ['example.test', 'other.test'] }
          : { status: 'ok', sites: ['refreshed.test'] }
      }
      if (request.action === 'forget-site') { forgets += 1; return { status: 'ok' } }
      if (request.action === 'manage' && request.operation === 'import') {
        imports += 1
        return imports === 1 ? { status: 'changed' } : { status: 'ok', imported: 2 }
      }
      return { status: 'ok' }
    })
    const view = mount(desktop)
    await view.findByText('example.test')
    const siteSearch = view.getByLabelText(en['profile.searchSites'])
    fireEvent.change(siteSearch, { target: { value: 'missing' } })
    expect(view.getByText(en['profile.noResults'])).toBeTruthy()
    fireEvent.change(siteSearch, { target: { value: 'example' } })
    expect(view.queryByText('other.test')).toBeNull()
    fireEvent.change(siteSearch, { target: { value: '' } })

    fireEvent.click(view.getAllByRole('button', { name: en['passwords.remove'] })[0]!)
    fireEvent.click(view.getByRole('button', { name: en['passwords.confirm'] }))
    await view.findByText('refreshed.test')
    expect(runProfile).toHaveBeenCalledWith(LEASE, { action: 'forget-site', domain: 'example.test' })
    expect(runProfile).toHaveBeenCalledWith(LEASE, { action: 'manage', operation: 'sites' })

    fireEvent.click(view.getByRole('button', { name: en['profile.chooseFile'] }))
    await waitFor(() => { expect(imports).toBe(1) })
    expect(view.queryByRole('alert')).toBeNull()
    fireEvent.click(view.getByRole('button', { name: en['profile.chooseFile'] }))
    await view.findByText(`${en['profile.added']} 2`)
  })

  it('shows empty site, account, and activity states and toggles agent access', async () => {
    const { desktop, runProfile } = stubDesktop(async (request) => {
      if (request.action === 'manage' && request.operation === 'sites') return { status: 'ok', sites: [], blocked: true }
      if (request.action === 'manage' && request.operation === 'vault') return { status: 'ok' }
      if (request.action === 'manage' && request.operation === 'allow') return { status: 'ok', blocked: false }
      if (request.action === 'manage' && request.operation === 'block') return { status: 'ok', blocked: true }
      return { status: 'ok' }
    })
    const view = mount(desktop)
    await view.findByText(en['profile.empty'])
    const toggle = view.getByRole('switch', { checked: false })
    fireEvent.click(toggle)
    await waitFor(() => { expect(runProfile).toHaveBeenCalledWith(LEASE, { action: 'manage', operation: 'allow' }) })
    view.getByRole('switch', { checked: true })
    fireEvent.click(toggle)
    await waitFor(() => { expect(runProfile).toHaveBeenLastCalledWith(LEASE, { action: 'manage', operation: 'block' }) })

    fireEvent.click(view.getByRole('button', { name: en['profile.accounts'], expanded: false }))
    await view.findByText(en['passwords.empty'])
    fireEvent.click(view.getByRole('button', { name: en['profile.activity'], expanded: false }))
    await view.findByText(en['profile.noResults'])
  })

  it('filters and removes saved accounts, lists activity actions, and clears the activity log', async () => {
    const origin = 'https://login.example.test'
    const other = 'https://other.example.test'
    let vaultCalls = 0
    const { desktop, runProfile } = stubDesktop(async (request) => {
      if (request.action === 'manage' && request.operation === 'sites') return { status: 'ok', sites: [] }
      if (request.action === 'manage' && request.operation === 'vault') {
        vaultCalls += 1
        return vaultCalls === 1
          ? { status: 'ok', logins: [{ origin, username: 'alice' }, { origin: other, username: '' }] }
          : {
            status: 'ok',
            activity: [
              { origin, time: 1000, action: 'fill-login' },
              { origin: other, time: 2000, action: 'save-login' },
              { origin, time: 3000, action: 'remove-login' },
            ],
          }
      }
      if (request.action === 'forget-account') return { status: 'ok' }
      if (request.action === 'manage' && request.operation === 'clear-log') return { status: 'ok', activity: [] }
      return { status: 'ok' }
    })
    const view = mount(desktop)
    await view.findByText(en['profile.empty'])

    fireEvent.click(view.getByRole('button', { name: en['profile.accounts'], expanded: false }))
    await view.findByText(/alice/)
    expect(view.getByText(new RegExp(en['passwords.unnamed']))).toBeTruthy()
    const search = view.getByLabelText(en['profile.search'])
    fireEvent.change(search, { target: { value: 'missing' } })
    expect(view.getByText(en['profile.noResults'])).toBeTruthy()
    fireEvent.change(search, { target: { value: 'alice' } })
    expect(view.getByText(/alice/)).toBeTruthy()
    fireEvent.change(search, { target: { value: '' } })

    const accountRemoves = view.getAllByRole('button', { name: en['passwords.remove'] })
    fireEvent.click(accountRemoves[0]!)
    fireEvent.click(view.getByRole('button', { name: en['passwords.confirm'] }))
    await waitFor(() => { expect(runProfile).toHaveBeenCalledWith(LEASE, { action: 'forget-account', origin, username: 'alice' }) })

    fireEvent.click(view.getByRole('button', { name: en['profile.activity'], expanded: false }))
    await view.findByText(en['passwords.filled'])
    expect(view.getByText(en['passwords.saved'])).toBeTruthy()
    expect(view.getByText(en['passwords.removed'])).toBeTruthy()

    const activitySearch = view.getByLabelText(en['profile.search'])
    fireEvent.change(activitySearch, { target: { value: 'missing' } })
    expect(view.queryAllByRole('button', { name: en['passwords.remove'] })).toHaveLength(0)
    expect(view.getByText(en['profile.noResults'])).toBeTruthy()
    fireEvent.change(activitySearch, { target: { value: '' } })
    expect(view.getAllByRole('button', { name: en['passwords.remove'] })).toHaveLength(1)

    const activityRemoves = view.getAllByRole('button', { name: en['passwords.remove'] })
    fireEvent.click(activityRemoves.at(-1)!)
    fireEvent.click(view.getByRole('button', { name: en['passwords.confirm'] }))
    await waitFor(() => { expect(runProfile).toHaveBeenCalledWith(LEASE, { action: 'manage', operation: 'clear-log' }) })
    await view.findByText(en['profile.noResults'])
  })

  it.each([
    ['initial sites failure', async (request: DesktopBrowserProfileRequest) => {
      if (request.action === 'manage' && request.operation === 'sites') return { status: 'failed' } as const
      return { status: 'ok' } as const
    }],
    ['vault failure', async (request: DesktopBrowserProfileRequest) => {
      if (request.action === 'manage' && request.operation === 'vault') return { status: 'failed' } as const
      return { status: 'ok', sites: [] } as const
    }],
    ['import failure', async (request: DesktopBrowserProfileRequest) => {
      if (request.action === 'manage' && request.operation === 'import') return { status: 'failed' } as const
      return { status: 'ok', sites: [] } as const
    }],
    ['forget-site failure', async (request: DesktopBrowserProfileRequest) => {
      if (request.action === 'forget-site') return { status: 'failed' } as const
      return { status: 'ok', sites: ['example.test'] } as const
    }],
  ])('reports %s as a localized alert', async (name, handler) => {
    const { desktop } = stubDesktop(handler)
    const view = mount(desktop)
    if (name === 'vault failure') {
      await view.findByText(en['profile.empty'])
      fireEvent.click(view.getByRole('button', { name: en['profile.accounts'], expanded: false }))
    } else if (name === 'import failure') {
      await view.findByText(en['profile.empty'])
      fireEvent.click(view.getByRole('button', { name: en['profile.chooseFile'] }))
    } else if (name === 'forget-site failure') {
      await view.findByText('example.test')
      fireEvent.click(view.getByRole('button', { name: en['passwords.remove'] }))
      fireEvent.click(view.getByRole('button', { name: en['passwords.confirm'] }))
    }
    expect((await view.findByRole('alert')).textContent).toBe(en['passwords.failed'])
  })

  it('reports a thrown profile operation as a failure', async () => {
    const { desktop } = stubDesktop(async () => { throw new Error('denied') })
    const view = mount(desktop)
    expect((await view.findByRole('alert')).textContent).toBe(en['passwords.failed'])
  })

  it('reports a changed refresh after deleting a site', async () => {
    let calls = 0
    const { desktop } = stubDesktop(async (request) => {
      if (request.action === 'manage' && request.operation === 'sites') {
        calls += 1
        return calls === 1 ? { status: 'ok', sites: ['example.test'] } : { status: 'changed' }
      }
      if (request.action === 'forget-site') return { status: 'ok' }
      return { status: 'ok' }
    })
    const view = mount(desktop)
    await view.findByText('example.test')
    fireEvent.click(view.getByRole('button', { name: en['passwords.remove'] }))
    fireEvent.click(view.getByRole('button', { name: en['passwords.confirm'] }))
    expect((await view.findByRole('alert')).textContent).toBe(en['passwords.changed'])
  })
})
