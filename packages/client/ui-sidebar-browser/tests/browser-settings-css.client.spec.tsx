// @vitest-environment jsdom
/** Browser settings inputs render with the fallback class when the CSS module omits a field export. */
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { DesktopBrowserBridge, DesktopBrowserLeaseId } from '../src/types.ts'
import { BrowserSettings } from '../src/client/browser/view/BrowserSettings.tsx'
import { en } from '../src/client/locales.ts'

vi.mock('../src/client/browser/view/BrowserSettings.module.css', () => ({
  default: new Proxy<Record<string, string | undefined>>({ field: undefined }, {
    get: (target, key) => typeof key === 'string' && key in target ? target[key] : 'class',
  }),
}))

const LEASE = 'lease-1' as DesktopBrowserLeaseId
const t = (key: string) => (en as Record<string, string>)[key] ?? key
const desktop = {
  acquire: async () => ({ lease: LEASE, partition: 'persist:test' }),
  release: async () => {},
  runProfile: async (_lease: DesktopBrowserLeaseId, request: { action: string; operation?: string }) => {
    if (request.action === 'manage' && request.operation === 'sites') return { status: 'ok', sites: ['example.test'] }
    if (request.action === 'manage' && request.operation === 'vault') return { status: 'ok' }
    return { status: 'ok' }
  },
  onOpenRequested: vi.fn(), onHandoff: vi.fn(), bindAgent: vi.fn(), resumeAgent: vi.fn(), unbindAgent: vi.fn(),
} as unknown as DesktopBrowserBridge

afterEach(() => {
  cleanup()
  localStorage.clear()
})

it('renders profile creation, account search, and site search inputs without a CSS field class', async () => {
  const view = render(<BrowserSettings t={t as never} desktop={desktop} active="profile:default" projects={[]} />)
  await view.findByText('example.test')
  fireEvent.click(view.getByRole('button', { name: en['profile.create'] }))
  expect(view.getByLabelText(en['profile.new'])).toBeTruthy()
  fireEvent.click(view.getByRole('button', { name: en['profile.accounts'], expanded: false }))
  await view.findByText(en['passwords.empty'])
  expect(view.getByLabelText(en['profile.search'])).toBeTruthy()
  expect(view.getByLabelText(en['profile.searchSites'])).toBeTruthy()
  await waitFor(() => { expect(view.getByRole('button', { name: en['profile.accounts'] })).toBeTruthy() })
})
