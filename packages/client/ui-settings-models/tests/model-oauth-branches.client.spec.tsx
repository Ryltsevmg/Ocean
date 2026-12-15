// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { RemoteError } from '@ocean/ocean-client-test-runtime'
import { ModelOAuth } from '../src/client/ModelOAuth.tsx'
import { en } from '../src/client/locales.ts'
import type { ModelsOperations } from '../src/client/operations.ts'

afterEach(cleanup)

type Api = NonNullable<ModelsOperations['oauth']>
type Frame = Record<string, unknown>

const t = (key: keyof typeof en) => en[key]

function api(overrides: Partial<Api> = {}): Api {
  return {
    status: async () => ({ ok: true, value: 'signed-out' }),
    signOut: async () => ({ ok: true, value: undefined }),
    login: () => ({
      dispose: vi.fn(), end: vi.fn(), send: vi.fn(),
      async *[Symbol.asyncIterator]() { throw new Error('unused') },
    }),
    ...overrides,
  }
}

function stream(iterate: () => AsyncIterable<Frame>, send: (value: unknown) => void = vi.fn()) {
  const dispose = vi.fn()
  return {
    dispose,
    end: vi.fn(),
    send: vi.fn(send),
    async *[Symbol.asyncIterator]() { yield* iterate() },
  }
}

const flush = async (): Promise<void> => {
  await act(async () => { for (let index = 0; index < 8; index += 1) await Promise.resolve() })
}

it.each([
  () => api({ status: async () => ({ ok: false, error: { message: 'offline' } } as never) }),
  () => api({ status: async () => { throw new Error('offline') } }),
])('reports a failed OAuth status read as an alert', async (makeApi) => {
  render(<ModelOAuth provider="openai" api={makeApi()} t={t} disabled={false} keyOverrides={false} onBusyChange={vi.fn()} />)
  expect((await screen.findByRole('alert')).textContent).toBe(en.oauthFailure)
})

it('ignores late status outcomes after unmount', async () => {
  const success = Promise.withResolvers<{ ok: true; value: 'signed-out' }>()
  const failing = Promise.withResolvers<{ ok: true; value: 'signed-out' }>()
  const first = render(<ModelOAuth provider="openai" api={api({ status: () => success.promise })}
    t={t} disabled={false} keyOverrides={false} onBusyChange={vi.fn()} />)
  first.unmount()
  await act(async () => { success.resolve({ ok: true, value: 'signed-out' }); await success.promise })
  const second = render(<ModelOAuth provider="openai" api={api({ status: () => failing.promise })}
    t={t} disabled={false} keyOverrides={false} onBusyChange={vi.fn()} />)
  second.unmount()
  await act(async () => { failing.reject(new Error('late')); await failing.promise.catch(() => {}) })
})

it('keeps a notice URL across empty notices and replaces it with a later URL', async () => {
  const gates = Array.from({ length: 4 }, () => Promise.withResolvers<undefined>())
  const dispose = vi.fn()
  const login = () => ({
    dispose, end: vi.fn(), send: vi.fn(),
    async *[Symbol.asyncIterator]() {
      yield { kind: 'notice', message: 'No link yet' }
      await gates[0]!.promise
      yield { kind: 'notice', message: 'First', url: 'https://first.test' }
      await gates[1]!.promise
      yield { kind: 'notice', message: 'Second' }
      await gates[2]!.promise
      yield { kind: 'notice', message: 'Third', url: 'https://third.test' }
      await gates[3]!.promise
      yield { kind: 'failed' }
    },
  })
  render(<ModelOAuth provider="openai" api={api({ login: login as never })} t={t} disabled={false} keyOverrides={false}
    onBusyChange={vi.fn()} />)
  fireEvent.click(await screen.findByText(en.oauthSignIn))
  await screen.findByText('No link yet')
  expect(screen.queryByRole('link')).toBeNull()
  await act(async () => { gates[0]!.resolve(undefined); await Promise.resolve() })
  expect((await screen.findByRole('link')).getAttribute('href')).toBe('https://first.test')
  await act(async () => { gates[1]!.resolve(undefined); await Promise.resolve() })
  expect(screen.getByText('First')).toBeTruthy()
  expect(screen.queryByText('Second')).toBeNull()
  expect(screen.getByRole('link').getAttribute('href')).toBe('https://first.test')
  await act(async () => { gates[2]!.resolve(undefined); await Promise.resolve() })
  expect((await screen.findByText('Third')).textContent).toBe('Third')
  expect(screen.getByRole('link').getAttribute('href')).toBe('https://third.test')
  await act(async () => { gates[3]!.resolve(undefined); await Promise.resolve() })
  expect((await screen.findByRole('alert')).textContent).toBe(en.oauthFailure)
})

it('offers select options and withdraws prompts by id', async () => {
  const answer = Promise.withResolvers<undefined>()
  const sent: unknown[] = []
  const selectStream = stream(() => (async function* () {
    yield { kind: 'select', id: 7, message: 'Choose method', options: [
      { id: 'key', label: 'API key' }, { id: 'browser', label: 'Browser' },
    ] }
    await answer.promise
    yield { kind: 'authorized' }
  })(), (value) => { sent.push(value); answer.resolve(undefined) })
  const first = render(<ModelOAuth provider="openai" api={api({ login: () => selectStream as never })}
    t={t} disabled={false} keyOverrides={false} onBusyChange={vi.fn()} />)
  fireEvent.click(await screen.findByText(en.oauthSignIn))
  fireEvent.click(await screen.findByRole('button', { name: 'Browser' }))
  await screen.findByText(en.oauthSignedIn)
  expect(sent).toEqual([{ id: 7, value: 'browser' }])
  first.unmount()
  cleanup()

  const step1 = Promise.withResolvers<undefined>()
  const step2 = Promise.withResolvers<undefined>()
  const step3 = Promise.withResolvers<undefined>()
  const withdrawStream = stream(() => (async function* () {
    yield { kind: 'text', id: 5, message: 'Paste code', placeholder: 'code' }
    await step1.promise
    yield { kind: 'withdraw', id: 4 }
    await step2.promise
    yield { kind: 'withdraw', id: 5 }
    await step3.promise
    yield { kind: 'cancelled' }
  })())
  render(<ModelOAuth provider="openai" api={api({ login: () => withdrawStream as never })}
    t={t} disabled={false} keyOverrides={false} onBusyChange={vi.fn()} />)
  fireEvent.click(await screen.findByText(en.oauthSignIn))
  const input = await screen.findByLabelText('Paste code')
  fireEvent.change(input, { target: { value: 'abc' } })
  await act(async () => { step1.resolve(undefined); await Promise.resolve() })
  expect(screen.getByLabelText('Paste code')).toBeTruthy()
  expect(screen.getByLabelText<HTMLInputElement>('Paste code').value).toBe('')
  await act(async () => { step2.resolve(undefined); await Promise.resolve() })
  expect(screen.queryByLabelText('Paste code')).toBeNull()
  await act(async () => { step3.resolve(undefined); await Promise.resolve() })
  expect(await screen.findByText(en.oauthSignIn)).toBeTruthy()
})

it('cancels an active login through stream disposal and reports failed frames', async () => {
  const dispose = vi.fn()
  const login = () => ({
    dispose, end: vi.fn(), send: vi.fn(),
    async *[Symbol.asyncIterator]() {
      yield { kind: 'text', id: 1, message: 'Paste code' }
      await new Promise(() => {})
    },
  })
  const view = render(<ModelOAuth provider="openai" api={api({ login: login as never })} t={t} disabled={false}
    keyOverrides={false} onBusyChange={vi.fn()} />)
  fireEvent.click(await screen.findByText(en.oauthSignIn))
  await screen.findByLabelText('Paste code')
  fireEvent.click(screen.getByRole('button', { name: en.oauthCancel }))
  expect(dispose).toHaveBeenCalledOnce()
  view.unmount()
  cleanup()

  const failedStream = stream(() => (async function* () { yield { kind: 'failed' } })())
  render(<ModelOAuth provider="openai" api={api({ login: () => failedStream as never })}
    t={t} disabled={false} keyOverrides={false} onBusyChange={vi.fn()} />)
  fireEvent.click(await screen.findByText(en.oauthSignIn))
  expect((await screen.findByRole('alert')).textContent).toBe(en.oauthFailure)
})

it('reports a rejected reply when send throws and clears the prompt', async () => {
  const dispose = vi.fn()
  const login = () => ({
    dispose, end: vi.fn(), send: () => { throw new Error('closed') },
    async *[Symbol.asyncIterator]() {
      yield { kind: 'text', id: 1, message: 'Paste code' }
      await new Promise(() => {})
    },
  })
  render(<ModelOAuth provider="openai" api={api({ login: login as never })} t={t} disabled={false}
    keyOverrides={false} onBusyChange={vi.fn()} />)
  fireEvent.click(await screen.findByText(en.oauthSignIn))
  const input = await screen.findByLabelText('Paste code')
  fireEvent.change(input, { target: { value: 'abc' } })
  fireEvent.click(screen.getByRole('button', { name: en.oauthSubmit }))
  expect((await screen.findByRole('alert')).textContent).toBe(en.oauthFailure)
  expect(dispose).toHaveBeenCalledOnce()
  expect(screen.queryByLabelText('Paste code')).toBeNull()
})

it('reports login exceptions and ignores a late exception after abort', async () => {
  const made = vi.fn()
  const throwing = api({ login: () => {
    made()
    return {
      dispose: vi.fn(), end: vi.fn(), send: vi.fn(),
      async *[Symbol.asyncIterator]() { throw new Error('boom') },
    }
  } })
  const busy = vi.fn<(value: boolean) => void>()
  render(<ModelOAuth provider="openai" api={throwing} t={t} disabled={false}
    keyOverrides={false} onBusyChange={busy} />)
  fireEvent.click(await screen.findByText(en.oauthSignIn))
  expect((await screen.findByRole('alert')).textContent).toBe(en.oauthFailure)
  expect(busy.mock.calls.map(([value]) => value)).toEqual([true, false])

  cleanup()
  const gate = Promise.withResolvers<undefined>()
  const late = api({ login: () => ({
    dispose: vi.fn(), end: vi.fn(), send: vi.fn(),
    async *[Symbol.asyncIterator]() { await gate.promise; throw new Error('late') },
  }) })
  const view = render(<ModelOAuth provider="openai" api={late} t={t} disabled={false}
    keyOverrides={false} onBusyChange={vi.fn()} />)
  fireEvent.click(await screen.findByText(en.oauthSignIn))
  await flush()
  view.unmount()
  await act(async () => { gate.resolve(undefined); await gate.promise; await Promise.resolve() })
})

it('reports sign-out failures and ignores a sign-out reply after unmount', async () => {
  let fail = true
  const signOut = vi.fn(async () => fail
    ? { ok: false as const, error: new RemoteError('gateway/internal', 'refused', {}) }
    : { ok: true as const, value: undefined })
  render(<ModelOAuth provider="openai" api={api({ status: async () => ({ ok: true, value: 'signed-in' }), signOut })}
    t={t} disabled={false} keyOverrides={false} onBusyChange={vi.fn()} />)
  fireEvent.click(await screen.findByText(en.oauthSignOut))
  expect((await screen.findByRole('alert')).textContent).toBe(en.oauthFailure)
  cleanup()

  fail = false
  const gate = Promise.withResolvers<undefined>()
  const deferred = vi.fn(async () => { await gate.promise; return { ok: true as const, value: undefined } })
  const view = render(<ModelOAuth provider="openai" api={api({ status: async () => ({ ok: true, value: 'signed-in' }), signOut: deferred })}
    t={t} disabled={false} keyOverrides={false} onBusyChange={vi.fn()} />)
  fireEvent.click(await screen.findByText(en.oauthSignOut))
  view.unmount()
  await act(async () => { gate.resolve(undefined); await gate.promise })
})

it('shows the key limit control only when no sign-out is pending', async () => {
  const signOutGate = Promise.withResolvers<undefined>()
  const readLimit = vi.fn(async () => ({ remaining: 5, limit: 10 }))
  render(<ModelOAuth provider="openai" api={api({
    status: async () => ({ ok: true, value: 'signed-in' }),
    signOut: async () => { await signOutGate.promise; return { ok: false as const, error: new RemoteError('gateway/internal', 'late', {}) } },
  })} t={t} disabled={false} readLimit={readLimit} keyOverrides={false} onBusyChange={vi.fn()} />)
  expect(await screen.findByRole('button', { name: en.checkQuota })).toBeTruthy()
  fireEvent.click(screen.getByText(en.oauthSignOut))
  expect(await screen.findByText(en.oauthSignOut)).toBeTruthy()
  expect(screen.queryByRole('button', { name: en.checkQuota })).toBeNull()
  await act(async () => { signOutGate.resolve(undefined); await signOutGate.promise })
})

it('hides the sign-in control for anthropic while signed out', async () => {
  render(<ModelOAuth provider="anthropic" api={api()} t={t} disabled={false}
    keyOverrides={false} onBusyChange={vi.fn()} />)
  await flush()
  expect(screen.queryByRole('button')).toBeNull()
})

it('targets a named account and labels the ChatGPT login provider', async () => {
  const status = vi.fn(async () => ({ ok: true as const, value: 'signed-out' as const }))
  render(<ModelOAuth provider="openai-codex" account="work" api={api({ status })} t={t} disabled={false}
    keyOverrides={false} onBusyChange={vi.fn()} />)
  expect(await screen.findByRole('button', { name: en.chatgptLogin })).toBeTruthy()
  expect(status).toHaveBeenCalledExactlyOnceWith({ provider: 'openai-codex', account: 'work' })
})
