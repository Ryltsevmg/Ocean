// @vitest-environment jsdom
import type { ReactElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

afterEach(cleanup)

interface PanelView {
  status: null | {
    revision: string
    enabled: boolean
    writable: boolean
    blocked: boolean
    configuration: { endpoint: string; tokenFile: string; browser: string; allowedOrigins: string[] }
    connection: string
    relay: { state: string; paired: boolean; pairedOffline: boolean; observedAt: number }
  }
  busy: boolean
  confirming: boolean
  error: string | null
  saved: boolean
  testing: boolean
  connecting: boolean
  connectState: null | { key: string; endpoint?: string; port?: number; candidates?: { port: number; instanceId: string }[] }
  installState: null | { key?: string; pending?: boolean; code?: string }
}

interface PanelProps {
  useSetup: () => PanelView
  t: (key: string) => string
  refresh: () => void
  edit: (field: string, value: boolean) => void
  requestSave: () => void
  cancelSave: () => void
  confirmSave: () => void
  testConnection: () => void
  connect: (port?: number) => void
  install: () => void
}

function view(overrides: Partial<PanelView> = {}): PanelView {
  return {
    status: {
      revision: 'one', enabled: false, writable: true, blocked: false,
      configuration: { endpoint: 'http://127.0.0.1:19988', tokenFile: '/token', browser: 'chrome-test', allowedOrigins: ['https://example.com'] },
      connection: 'not-tested',
      relay: { state: 'disabled', paired: false, pairedOffline: false, observedAt: 1 },
    },
    busy: false, confirming: false, error: null, saved: false, testing: false, connecting: false,
    connectState: null, installState: null,
    ...overrides,
  }
}

function props(current: PanelView): PanelProps {
  return {
    useSetup: () => current,
    t: key => key,
    refresh: vi.fn(),
    edit: vi.fn(),
    requestSave: vi.fn(),
    cancelSave: vi.fn(),
    confirmSave: vi.fn(),
    testConnection: vi.fn(),
    connect: vi.fn(),
    install: vi.fn(),
  }
}

async function panelComponent(): Promise<(props: PanelProps) => ReactElement> {
  const specifier = '../src/client-panel.jsx'
  const module = await import(specifier) as { SetupPanel: (props: PanelProps) => ReactElement }
  return module.SetupPanel
}

describe('browser setup panel rendering', () => {
  it('shows loading and read-error states and offers an explicit reload', async () => {
    const SetupPanel = await panelComponent()
    const loading = props(view({ status: null }))
    const first = render(<SetupPanel {...loading} />)
    expect(first.getByText('loading')).toBeDefined()
    expect(loading.refresh).toHaveBeenCalledTimes(1)
    first.unmount()

    const failed = props(view({ status: null, error: 'read' }))
    render(<SetupPanel {...failed} />)
    expect(screen.getByRole('alert').textContent).toContain('readError')
    fireEvent.click(screen.getByRole('button', { name: 'refresh' }))
    expect(failed.refresh).toHaveBeenCalledTimes(2)
  })

  it('renders the saved configuration, installs, connects and confirms a disconnect', async () => {
    const SetupPanel = await panelComponent()
    const current = view({ status: { ...view().status!, enabled: true, relay: { state: 'connected', paired: true, pairedOffline: false, observedAt: 2 } } })
    const p = props(current)
    render(<SetupPanel {...p} />)
    expect(screen.getByRole('status', { name: 'statusLabel' }).textContent).toContain('relayPaired')
    fireEvent.click(screen.getByRole('button', { name: 'install' }))
    expect(p.install).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: 'connect' }))
    expect(p.connect).toHaveBeenCalledWith()
    fireEvent.click(screen.getByRole('button', { name: 'disconnect' }))
    expect(p.edit).toHaveBeenCalledWith('enabled', false)
    expect(p.requestSave).toHaveBeenCalledTimes(1)
  })

  it('requires explicit confirmation and renders blocked and save failure alerts', async () => {
    const SetupPanel = await panelComponent()
    const confirming = props(view({ confirming: true }))
    const first = render(<SetupPanel {...confirming} />)
    expect(screen.getByRole('alertdialog', { name: 'confirm' })).toBeDefined()
    fireEvent.click(screen.getByRole('button', { name: 'confirmSave' }))
    fireEvent.click(screen.getByRole('button', { name: 'cancel' }))
    expect(confirming.confirmSave).toHaveBeenCalledTimes(1)
    expect(confirming.cancelSave).toHaveBeenCalledTimes(1)
    first.unmount()

    const blocked = view({
      status: { ...view().status!, blocked: true, writable: false },
      error: 'save', saved: true,
    })
    render(<SetupPanel {...props(blocked)} />)
    const alerts = screen.getAllByRole('alert').map(alert => alert.textContent)
    expect(alerts.some(text => text?.includes('blocked'))).toBe(true)
    expect(screen.getByText('readOnly')).toBeDefined()
    expect(alerts.some(text => text?.includes('saveError'))).toBe(true)
    expect(screen.getByRole('status', { name: 'statusLabel' }).textContent).toContain('saved')
  })

  it('renders install and connection outcomes, disables while pending, and selects an ambiguous relay', async () => {
    const SetupPanel = await panelComponent()
    const current = view({
      installState: { key: 'installOpenFailed', code: 'BROWSE_INSTALL_OPEN_FAILED' },
      connectState: {
        key: 'connectAmbiguous',
        candidates: [{ port: 20_001, instanceId: 'first' }, { port: 20_002, instanceId: 'second' }],
      },
    })
    const p = props(current)
    const first = render(<SetupPanel {...p} />)
    expect(screen.getByText(/installOpenFailed/)).toBeDefined()
    expect(screen.getByText(/BROWSE_INSTALL_OPEN_FAILED/)).toBeDefined()
    expect(screen.getByRole('status', { name: 'connectStatusLabel' }).textContent).toContain('connectAmbiguous')
    fireEvent.click(screen.getAllByRole('button', { name: 'connectSelect' })[1]!)
    expect(p.connect).toHaveBeenCalledWith(20_002)
    first.unmount()

    render(<SetupPanel {...props(view({ connecting: true, installState: { pending: true } }))} />)
    expect(screen.getByRole('button', { name: 'connecting' }).hasAttribute('disabled')).toBe(true)
    expect(screen.getByRole('button', { name: 'install' }).hasAttribute('disabled')).toBe(true)
    cleanup()

    render(<SetupPanel {...props(view({
      installState: { key: 'installOpened' },
      connectState: { key: 'connectPaired', endpoint: 'http://127.0.0.1:20001' },
      status: { ...view().status!, enabled: true, blocked: true },
    }))} />)
    expect(screen.getByText(/installOpened/)).toBeDefined()
    expect(screen.getByRole('status', { name: 'connectStatusLabel' }).textContent).toContain('http://127.0.0.1:20001')
    expect(screen.getByRole('button', { name: 'connect' }).hasAttribute('disabled')).toBe(true)
  })
})

describe('browser setup client plugin', () => {
  afterEach(() => {
    Reflect.deleteProperty(globalThis, 'oceanDesktop')
  })

  function fakeClientContext(localeRegister: ReturnType<typeof vi.fn>) {
    const disposers: (() => unknown)[] = []
    const on = vi.fn()
    const injected: [string, () => unknown][] = []
    const registered: Record<string, unknown>[] = []
    const rpc = { call: vi.fn(async () => ({ ok: true, value: null })) }
    const ctx = {
      effect(fn: () => unknown) {
        const cleanup = fn()
        if (typeof cleanup === 'function') disposers.push(cleanup as () => unknown)
        return cleanup
      },
      locale: {
        register: localeRegister,
        bind: (namespace: string) => (key: string) => `${namespace}:${key}`,
      },
      get(name: string) {
        return name === 'connection' ? { rpc } : undefined
      },
      on,
      slots: {
        inject(slot: string, setup: () => unknown) {
          injected.push([slot, setup])
          return setup()
        },
        register(spec: Record<string, unknown>) {
          registered.push(spec)
          return spec
        },
      },
    }
    const dispose = async (): Promise<void> => {
      for (const cleanup of disposers.splice(0).reverse()) await cleanup()
    }
    return { ctx, dispose, on, injected, registered, rpc }
  }

  it('mounts the settings section, registers copy and styles, and removes them on disposal', async () => {
    const localeDispose = vi.fn()
    const localeRegister = vi.fn(() => localeDispose)
    const fake = fakeClientContext(localeRegister)
    const specifier = '../src/client.jsx'
    const client = await import(specifier) as { apply: (ctx: unknown) => void; inject: string[] }
    expect(client.inject).toEqual(['slots', 'locale', 'connection'])
    client.apply(fake.ctx)

    expect(localeRegister).toHaveBeenCalledTimes(1)
    const style = document.head.querySelector('style[data-plugin="@ocean/ocean-browser-control"]')
    expect(style?.textContent).toContain('oceanBrowserPanel')
    expect(fake.injected[0]?.[0]).toBe('settings.section')
    expect(fake.registered[0]).toMatchObject({
      name: 'settings.section', id: 'browser', locale: 'browserControl.setup', order: 14,
    })
    expect((fake.registered[0]?.label as () => string)()).toBe('browserControl.setup:nav')
    const injected = (fake.registered[0]?.inject as () => Record<string, unknown>)()
    expect(Object.keys(injected).sort()).toEqual([
      'cancelSave', 'confirmSave', 'connect', 'edit', 'install', 'refresh', 'requestSave', 'testConnection', 'useSetup',
    ])
    expect(fake.on).toHaveBeenCalledWith('connection/reset', expect.any(Function))

    await fake.dispose()
    expect(localeDispose).toHaveBeenCalledTimes(1)
    expect(document.head.querySelector('style[data-plugin="@ocean/ocean-browser-control"]')).toBeNull()
  })

  it('uses the embedded browser-control slot when the Desktop shell supplies a browser', async () => {
    Reflect.set(globalThis, 'oceanDesktop', { protocolVersion: 1, browser: {} })
    const fake = fakeClientContext(vi.fn(() => vi.fn()))
    const specifier = '../src/client.jsx'
    const client = await import(specifier) as { apply: (ctx: unknown) => void }
    client.apply(fake.ctx)
    expect(fake.injected[0]?.[0]).toBe('settings.browser.control')
    expect(fake.registered[0]).toMatchObject({
      name: 'settings.browser.control', id: '@ocean/ocean-browser-control',
    })
    await fake.dispose()
  })
})
