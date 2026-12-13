// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ModelOAuth } from '../src/client/ModelOAuth.tsx'
import { en } from '../src/client/locales.ts'
import type { ModelsOperations } from '../src/client/operations.ts'

afterEach(cleanup)

function fixture() {
  const submitted = Promise.withResolvers<string>()
  const dispose = vi.fn(() => { submitted.resolve('') })
  const api: NonNullable<ModelsOperations['oauth']> = {
    status: async () => ({ ok: true, value: 'signed-out' }),
    signOut: async () => ({ ok: true, value: undefined }),
    login: () => ({
      dispose,
      end: vi.fn(),
      send: ({ value }) => { submitted.resolve(value) },
      async *[Symbol.asyncIterator]() {
        yield { kind: 'notice', message: 'Verify', url: 'https://example.test', code: 'ABC' }
        yield { kind: 'text', message: 'Paste code', id: 1 }
        yield { kind: await submitted.promise === 'sample' ? 'authorized' : 'cancelled' }
      },
    }),
  }
  return { api, dispose }
}

it('opens a private login, masks the reply and offers local sign-out', async () => {
  const { api } = fixture()
  render(<ModelOAuth provider="example" api={api} t={key => en[key]} disabled={false}
    subscription keyOverrides={false} onBusyChange={vi.fn()} />)
  fireEvent.click(await screen.findByText(en.oauthSignIn))
  expect(screen.queryByText(en.oauthSubscription)).toBeNull()
  expect((await screen.findByRole('link')).getAttribute('href')).toBe('https://example.test')
  expect(screen.getByText('ABC')).toBeTruthy()
  const input = await screen.findByLabelText('Paste code')
  expect(input.getAttribute('type')).toBe('password')
  fireEvent.change(input, { target: { value: 'sample' } })
  fireEvent.click(screen.getByText(en.oauthSubmit))
  expect(await screen.findByText(en.oauthSubscription)).toBeTruthy()
  fireEvent.click(await screen.findByText(en.oauthSignOut))
  await screen.findByText(en.oauthSignIn)
  expect(screen.queryByText(en.oauthSubscription)).toBeNull()
})

it('explains key precedence and cancels a running login on close', async () => {
  const { api, dispose } = fixture()
  const view = (keyOverrides: boolean) => <ModelOAuth provider="example" api={api} t={key => en[key]}
    disabled={false} keyOverrides={keyOverrides} onBusyChange={vi.fn()} />
  const mounted = render(view(true))
  expect(await screen.findByText(en.oauthOverride)).toBeTruthy()
  expect(screen.getByText(en.oauthSignIn).hasAttribute('disabled')).toBe(true)
  mounted.rerender(view(false))
  fireEvent.click(screen.getByText(en.oauthSignIn))
  await screen.findByLabelText('Paste code')
  mounted.unmount()
  expect(dispose).toHaveBeenCalledOnce()
})

it('shows subscription access only for the active OAuth method', async () => {
  const { api } = fixture()
  api.status = async () => ({ ok: true, value: 'signed-in' })
  const view = (subscription: boolean, keyOverrides: boolean) => <ModelOAuth provider="example" api={api} t={key => en[key]}
    disabled={false} subscription={subscription} keyOverrides={keyOverrides} onBusyChange={vi.fn()} />
  const mounted = render(view(false, false))
  await screen.findByText(en.oauthSignedIn)
  expect(screen.queryByText(en.oauthSubscription)).toBeNull()
  mounted.rerender(view(true, true))
  expect(screen.queryByText(en.oauthSubscription)).toBeNull()
  mounted.rerender(view(true, false))
  expect(screen.getByText(en.oauthSubscription)).toBeTruthy()
})
