// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { DesktopBrowserBridge, DesktopBrowserLeaseId, DesktopBrowserProfileResult } from '../src/types.ts'
import { BrowserPasswords, type BrowserProfileProps } from '../src/client/browser/view/BrowserPasswords.tsx'
import { browserProfiles, BrowserSettings } from '../src/client/browser/view/BrowserSettings.tsx'
import { BrowserSiteData } from '../src/client/browser/view/BrowserSiteData.tsx'
import { en } from '../src/client/locales.ts'

const origin = 'https://accounts.example.test'
const t: BrowserProfileProps['t'] = key => Object.hasOwn(en, key) ? en[key as keyof typeof en] : key

afterEach(cleanup)

it('offers to save an entered login, fills the selected account and confirms before deletion', async () => {
  const run = vi.fn<BrowserProfileProps['run']>(async () => ({ status: 'ok', accounts: [] }))
  const view = render(<BrowserPasswords t={t} origin={origin} run={run} />)
  await view.findByText(en['passwords.empty'])
  run.mockResolvedValueOnce({ status: 'ok', accounts: ['alice'] })
  fireEvent.click(view.getByRole('button', { name: en['passwords.save'] }))
  await view.findByText(en['passwords.saved'])
  expect(run).toHaveBeenLastCalledWith({ action: 'save-login', origin })
  run.mockResolvedValueOnce({ status: 'ok' })
  fireEvent.click(view.getByRole('button', { name: en['passwords.fill'] }))
  await view.findByText(en['passwords.filled'])
  expect(run).toHaveBeenLastCalledWith({ action: 'fill-login', origin, username: 'alice' })
  fireEvent.click(view.getByRole('button', { name: en['passwords.remove'] }))
  expect(run).toHaveBeenCalledTimes(3)
  fireEvent.click(view.getByRole('button', { name: en['passwords.confirm'] }))
  await view.findByText(en['passwords.removed'])
  expect(run).toHaveBeenLastCalledWith({ action: 'remove-login', origin, username: 'alice' })
  expect(view.queryByText('alice')).toBeNull()
})

it('keeps a late account list from a previous page out of the active password panel', async () => {
  const first = Promise.withResolvers<DesktopBrowserProfileResult>()
  const run = vi.fn<BrowserProfileProps['run']>().mockReturnValueOnce(first.promise).mockResolvedValueOnce({ status: 'ok' })
  const view = render(<BrowserPasswords key={origin} t={t} origin={origin} run={run} />)
  const next = 'https://another.example.test'
  view.rerender(<BrowserPasswords key={next} t={t} origin={next} run={run} />)
  await view.findByText(en['passwords.empty'])
  await act(async () => { first.resolve({ status: 'ok', accounts: ['previous-account'] }); await first.promise })
  expect(view.queryByText('previous-account')).toBeNull()
  expect(view.getByText(next)).toBeTruthy()
})

it('reports a missing sign-in form for a password-only account and allows another attempt', async () => {
  const run = vi.fn<BrowserProfileProps['run']>()
    .mockResolvedValueOnce({ status: 'ok', accounts: [''] })
    .mockResolvedValueOnce({ status: 'form' })
    .mockResolvedValueOnce({ status: 'ok' })
  const view = render(<BrowserPasswords t={t} origin={origin} run={run} />)
  await view.findByText(en['passwords.unnamed'])
  const fill = view.getByRole('button', { name: en['passwords.fill'] })
  fireEvent.click(fill)
  await view.findByText(en['passwords.form'])
  fireEvent.click(fill)
  await view.findByText(en['passwords.filled'])
  expect(run).toHaveBeenLastCalledWith({ action: 'fill-login', origin, username: '' })
})

it('only enables password operations on a private HTTPS page with protected storage', async () => {
  const run = vi.fn<BrowserProfileProps['run']>(async () => ({ status: 'unavailable' }))
  const view = render(<BrowserPasswords t={t} origin={undefined} run={run} />)
  expect(view.getByText(en['passwords.open'])).toBeTruthy()
  expect(run).not.toHaveBeenCalled()
  view.rerender(<BrowserPasswords key={origin} t={t} origin={origin} run={run} />)
  await view.findByText(en['passwords.unavailable'])
  expect((view.getByRole('button') as HTMLButtonElement).disabled).toBe(true)
})

it('clears site data only after confirmation and reports the outcome', async () => {
  const clear = Promise.withResolvers<DesktopBrowserProfileResult>()
  const run = vi.fn<BrowserProfileProps['run']>().mockResolvedValueOnce({ status: 'failed' }).mockReturnValueOnce(clear.promise)
  const view = render(<BrowserSiteData t={t} origin={undefined} run={run} />)
  expect(run).not.toHaveBeenCalled()
  const button = view.getByRole('button', { name: en['siteData.clear'] }) as HTMLButtonElement
  fireEvent.click(button)
  await view.findByRole('alert')
  fireEvent.click(button)
  expect(button.disabled).toBe(true)
  clear.resolve({ status: 'ok' })
  await waitFor(() => { expect(view.getByRole('status').textContent).toBe(en['siteData.cleared']) })
  expect(run).toHaveBeenLastCalledWith({ action: 'clear-site-data' })
})

it('asks the user to reopen the tab when its browser profile changes', async () => {
  const run = vi.fn<BrowserProfileProps['run']>().mockResolvedValue({ status: 'changed' })
  const view = render(<BrowserSiteData t={t} origin={undefined} run={run} />)
  fireEvent.click(view.getByRole('button', { name: en['siteData.clear'] }))
  expect((await view.findByRole('alert')).textContent).toBe('The browser profile changed. Close and reopen this tab to clear site data.')
  expect(view.queryByText(en['siteData.cleared'])).toBeNull()
})

const invalidProfiles = [null, [false], [''], ['x'.repeat(65)], ['QA', 3]].map(names => ({ names }))
it.each(invalidProfiles)('isolates projects on invalid names $names', ({ names }) => {
  const key = 'ocean.browser.profiles.v1'
  localStorage.setItem(key, JSON.stringify({ selected: 'profile:default', names }))
  try {
    expect(browserProfiles()).toEqual({ selected: 'project', names: [] })
  } finally { localStorage.removeItem(key) }
})

it('keeps profile changes pending until reload and separates vault and site filters', async () => {
  const lease = 'settings' as DesktopBrowserLeaseId
  const runProfile = vi.fn<DesktopBrowserBridge['runProfile']>()
    .mockResolvedValueOnce({ status: 'ok', sites: ['example.test'], blocked: false })
    .mockResolvedValueOnce({ status: 'ok', blocked: true })
    .mockResolvedValueOnce({ status: 'ok', logins: [{ origin, username: 'alice' }] })
  const desktop: DesktopBrowserBridge = {
    acquire: async () => ({ lease, partition: 'test' }), release: vi.fn(), runProfile,
    onOpenRequested: vi.fn(), onHandoff: vi.fn(), bindAgent: vi.fn(), resumeAgent: vi.fn(), unbindAgent: vi.fn(),
  }
  localStorage.removeItem('ocean.browser.profiles.v1')
  try {
    const view = render(<BrowserSettings t={t} desktop={desktop} active="profile:default" projects={[]} />)
    fireEvent.click(await view.findByRole('switch', { checked: true }))
    await view.findByRole('switch', { checked: false })
    expect(runProfile).toHaveBeenCalledWith(lease, { action: 'manage', operation: 'block' })
    expect(view.queryByText(/alice/)).toBeNull()
    const accounts = view.getByRole('button', { name: en['profile.accounts'], expanded: false })
    fireEvent.click(accounts)
    await view.findByText(/alice/)
    expect(accounts.getAttribute('aria-expanded')).toBe('true')
    fireEvent.change(view.getByLabelText(en['profile.search']), { target: { value: 'missing' } })
    expect(view.queryByText(/alice/)).toBeNull()
    expect(view.getByText('example.test')).toBeTruthy()
    fireEvent.click(accounts)
    expect(view.queryByLabelText(en['profile.search'])).toBeNull()
    fireEvent.click(view.getByText(en['passwords.remove']))
    expect(view.getByText(en['passwords.confirm'])).toBeTruthy()
    fireEvent.click(view.getByText(en['profile.create']))
    fireEvent.change(view.getByLabelText(en['profile.new']), { target: { value: ' Work ' } })
    fireEvent.click(view.getByText(en['profile.add']))
    expect(view.getByText('Work').getAttribute('aria-pressed')).toBe('true')
    expect(view.getByText(en['profile.reload'])).toBeTruthy()
    expect(view.queryByRole('switch')).toBeNull()
  } finally { localStorage.removeItem('ocean.browser.profiles.v1') }
})
