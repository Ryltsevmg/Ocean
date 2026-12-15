// @vitest-environment jsdom
/** Guards for a login action bound to a missing or already-aborted controller. */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { en } from '../src/client/locales.ts'
import type { ModelsOperations } from '../src/client/operations.ts'

type Api = NonNullable<ModelsOperations['oauth']>
const refState = vi.hoisted(() => ({
  mode: 'normal' as 'normal' | 'fresh' | 'aborted',
  aborted: undefined as AbortController | undefined,
  count: 0,
}))

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>()
  return {
    ...actual,
    useRef: <T,>(initial: T): { current: T } => {
      if (refState.mode === 'normal') return actual.useRef(initial)
      const index = refState.count++ % 2
      if (index === 0 || refState.mode === 'fresh') return { current: initial }
      const aborted = refState.aborted!
      return {
        get current() { return aborted as unknown as T },
        set current(_value: T) { /* keep the aborted controller in place */ },
      }
    },
  }
})

const { ModelOAuth } = await import('../src/client/ModelOAuth.tsx')
const t = (key: keyof typeof en) => en[key]

afterEach(() => {
  cleanup()
  refState.mode = 'normal'
  refState.aborted = undefined
})

describe('ModelOAuth controller guards', () => {
  it('returns without signing in when no controller ref is available', async () => {
    refState.mode = 'fresh'
    refState.count = 0
    const login = vi.fn()
    const busy = vi.fn()
    const api = {
      status: async () => ({ ok: true, value: 'signed-out' }),
      signOut: async () => ({ ok: true, value: undefined }),
      login,
    } as unknown as Api
    render(<ModelOAuth provider="openai" api={api} t={t} disabled={false}
      keyOverrides={false} onBusyChange={busy} />)
    fireEvent.click(await screen.findByRole('button', { name: en.oauthSignIn }))
    expect(login).not.toHaveBeenCalled()
    expect(busy).not.toHaveBeenCalled()
  })

  it('returns without signing in when the controller is already aborted', async () => {
    refState.mode = 'aborted'
    refState.count = 0
    const aborted = new AbortController()
    aborted.abort()
    refState.aborted = aborted
    const login = vi.fn()
    const busy = vi.fn()
    const api = {
      status: async () => ({ ok: true, value: 'signed-out' }),
      signOut: async () => ({ ok: true, value: undefined }),
      login,
    } as unknown as Api
    render(<ModelOAuth provider="openai" api={api} t={t} disabled={false}
      keyOverrides={false} onBusyChange={busy} />)
    fireEvent.click(await screen.findByRole('button', { name: en.oauthSignIn }))
    expect(login).not.toHaveBeenCalled()
    expect(busy).not.toHaveBeenCalled()
  })
})
