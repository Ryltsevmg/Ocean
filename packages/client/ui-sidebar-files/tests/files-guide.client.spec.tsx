// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SessionId } from '@ocean/ocean-session/types'
import type { PaneId, TabId } from '@ocean/ocean-client-ui-dockkit'
import { RemoteError } from '@ocean/ocean-client-test-runtime'
import { sessionFileAddress } from '@ocean/ocean-util-workspace-path'
import { FilesGuide } from '../src/client/FilesGuide.tsx'
import { en } from '../src/client/locales.ts'

const SESSION = 'guide-session' as SessionId
type Props = Parameters<typeof FilesGuide>[0]
/** The props FilesGuide reads; the standing seats it never calls stay off the double. */
type Double = Pick<Props, 'useTabInfo' | 'useSessions' | 'sessionId' | 'useBrowser' | 'useCanOpen' | 'find' | 't' | 'title' | 'kind'>
type SessionList = Parameters<Parameters<Props['useSessions']>[0]>[0]
const t = (key: string, params?: Record<string, unknown>): string => {
  const template = (en as Record<string, string>)[key] ?? key
  return params === undefined ? template : template.replace(/\{(\w+)\}/g, (_match, name: string) => String(params[name]))
}

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

function mount(options: {
  browser?: boolean
  cwd?: string | undefined
  find?: Props['find']
  canOpen?: (address: string) => boolean
} = {}) {
  const actions = { bindCommands: vi.fn(() => () => {}), openResource: vi.fn(), openTab: vi.fn(), close: vi.fn() }
  const cwd = 'cwd' in options ? options.cwd : '/repo'
  const find = options.find ?? vi.fn(async () => ({
    ok: true as const, value: { matches: [], truncated: false, incomplete: false },
  }))
  const canOpen = vi.fn(options.canOpen ?? (() => true))
  const sessions: SessionList = {
    ids: [SESSION],
    byId: { [SESSION]: {
      id: SESSION, displayTitle: 'Workspace', ...cwd === undefined ? {} : { cwd }, running: false, retainedBy: {}, blank: false, updatedAt: 0,
    } },
    phase: 'ready', projectionsBySession: {},
  }
  const props: Double = {
    useTabInfo: () => ({
      sidebar: { expanded: true, fullscreen: false },
      panel: { id: 'pane-1' as PaneId, isFloating: false },
      tab: {
        id: 'guide' as TabId, kind: 'guide', contentId: 'guide', title: 'Workspace files', visible: true,
        navigation: { address: 'guide', params: undefined, revision: 0 }, signal: new AbortController().signal, actions,
      },
    }),
    useSessions: select => select(sessions),
    sessionId: SESSION,
    useBrowser: select => select(options.browser ?? false),
    useCanOpen: select => select(canOpen),
    find,
    t,
    title: 'Workspace files',
    kind: 'files',
  }
  const view = render(<FilesGuide {...(props as Props)} />)
  return { view, actions, find, canOpen }
}

describe('FilesGuide URLs and keyboard', () => {
  it.each([
    ['localhost:3000/path', 'http://localhost:3000/path'],
    ['127.0.0.1:8080', 'http://127.0.0.1:8080/'],
    ['[::1]:5173/x', 'http://[::1]:5173/x'],
    ['https://example.test/a?b=1', 'https://example.test/a?b=1'],
  ])('opens %s as a browser tab at %s', (query, url) => {
    const { view, actions } = mount({ browser: true })
    const input = view.getByRole('searchbox', { name: en['guide.search'] })
    fireEvent.change(input, { target: { value: query } })
    const allowed = fireEvent.keyDown(input, { key: 'Enter' })
    expect(allowed).toBe(false)
    expect(actions.openTab).toHaveBeenCalledExactlyOnceWith('browser', {
      replaceTab: true, revealIfOpened: false, params: { url },
    })
    expect(actions.close).toHaveBeenCalledOnce()
    expect(actions.openResource).not.toHaveBeenCalled()
  })

  it.each([
    'https://user@example.test/',
    'https://:pass@example.test/',
    'http://[',
    'ftp://example.test',
  ])('does not open %s as a browser target', (query) => {
    const { view, actions } = mount({ browser: true })
    const input = view.getByRole('searchbox', { name: en['guide.search'] })
    fireEvent.change(input, { target: { value: query } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(actions.openTab).not.toHaveBeenCalled()
    expect(actions.openResource).not.toHaveBeenCalled()
    expect(actions.close).not.toHaveBeenCalled()
  })

  it('ignores non-Enter keys and composition, and uses the plain search label without browser access', () => {
    const { view, actions } = mount({ browser: false })
    const input = view.getByRole('searchbox', { name: en['search.placeholder'] })
    fireEvent.change(input, { target: { value: 'https://example.test/' } })
    fireEvent.keyDown(input, { key: 'Escape' })
    fireEvent(input, new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true, cancelable: true }))
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(actions.openTab).not.toHaveBeenCalled()
    expect(actions.openResource).not.toHaveBeenCalled()
  })

  it('opens the files page from the folder shortcut', () => {
    const { view, actions } = mount()
    fireEvent.click(view.getByRole('button', { name: 'Workspace files' }))
    expect(actions.openTab).toHaveBeenCalledExactlyOnceWith('files', { replaceTab: true })
    expect(actions.close).toHaveBeenCalledOnce()
  })
})

describe('FilesGuide search', () => {
  it('debounces, filters directory matches, and opens an openable file', async () => {
    vi.useFakeTimers()
    const deferred = Promise.withResolvers<{
      ok: true
      value: { matches: { path: string; type: 'file' | 'directory' }[]; truncated: boolean; incomplete: boolean }
    }>()
    const find = vi.fn(() => deferred.promise)
    const { view, actions, canOpen } = mount({ find, canOpen: address => address.endsWith('/src/open.ts') })
    const input = view.getByRole('searchbox', { name: en['search.placeholder'] })
    fireEvent.change(input, { target: { value: 'open' } })
    expect(find).not.toHaveBeenCalled()
    expect(view.getByText(en.loading)).toBeTruthy()
    await act(async () => { await vi.advanceTimersByTimeAsync(200) })
    expect(find).toHaveBeenCalledExactlyOnceWith('/repo', 'open', expect.any(AbortSignal))
    await act(async () => {
      deferred.resolve({ ok: true, value: { matches: [
        { path: 'src/closed.ts', type: 'file' },
        { path: 'src/open.ts', type: 'file' },
        { path: 'src', type: 'directory' },
      ], truncated: false, incomplete: false } })
      await deferred.promise
    })
    const open = view.getByRole('button', { name: 'src/open.ts' })
    const closed = view.getByRole('button', { name: 'src/closed.ts' })
    expect(open.hasAttribute('disabled')).toBe(false)
    expect(closed.hasAttribute('disabled')).toBe(true)
    expect(canOpen).toHaveBeenCalledWith(sessionFileAddress(SESSION, 'src/closed.ts'))
    fireEvent.click(open)
    expect(actions.openResource).toHaveBeenCalledExactlyOnceWith(sessionFileAddress(SESSION, 'src/open.ts'), { replaceTab: true })
    expect(actions.close).toHaveBeenCalledOnce()

    // Trailing whitespace keeps the same query and current result.
    fireEvent.change(input, { target: { value: 'open ' } })
    expect(view.getByRole('button', { name: 'src/open.ts' })).toBeTruthy()
  })

  it('opens the first openable result on Enter and ignores a list with no openable file', async () => {
    vi.useFakeTimers()
    const find = vi.fn(async () => ({ ok: true as const, value: { matches: [
      { path: 'src/a.ts', type: 'file' as const }, { path: 'src/b.ts', type: 'file' as const },
    ], truncated: false, incomplete: false } }))
    const first = mount({ find, canOpen: address => address.endsWith('/src/b.ts') })
    const input = first.view.getByRole('searchbox', { name: en['search.placeholder'] })
    fireEvent.change(input, { target: { value: 'b' } })
    await act(async () => { await vi.advanceTimersByTimeAsync(200) })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(first.actions.openResource).toHaveBeenCalledExactlyOnceWith(sessionFileAddress(SESSION, 'src/b.ts'), { replaceTab: true })
    expect(first.actions.close).toHaveBeenCalledOnce()
    cleanup()

    const second = mount({ find, canOpen: () => false })
    const secondInput = second.view.getByRole('searchbox', { name: en['search.placeholder'] })
    fireEvent.change(secondInput, { target: { value: 'b' } })
    await act(async () => { await vi.advanceTimersByTimeAsync(200) })
    const allowed = fireEvent.keyDown(secondInput, { key: 'Enter' })
    expect(allowed).toBe(false)
    expect(second.actions.openResource).not.toHaveBeenCalled()
    expect(second.actions.close).not.toHaveBeenCalled()
  })

  it('reports refused and thrown searches, and skips searching without a cwd', async () => {
    vi.useFakeTimers()
    const refused = vi.fn(async () => ({ ok: false as const, error: new RemoteError('gateway/internal', 'boom', {}) }))
    const first = mount({ find: refused })
    const input = first.view.getByRole('searchbox', { name: en['search.placeholder'] })
    fireEvent.change(input, { target: { value: 'x' } })
    await act(async () => { await vi.advanceTimersByTimeAsync(200) })
    expect(first.view.getByRole('alert').textContent).toBe(t('search.failed', {
      message: t('error.unavailable', { message: 'boom' }),
    }))
    cleanup()

    const thrown = vi.fn(async () => { throw new Error('socket failed') })
    const second = mount({ find: thrown })
    fireEvent.change(second.view.getByRole('searchbox', { name: en['search.placeholder'] }), { target: { value: 'x' } })
    await act(async () => { await vi.advanceTimersByTimeAsync(200) })
    expect(second.view.getByRole('alert').textContent).toBe(t('search.failed', { message: 'Error: socket failed' }))
    cleanup()

    const empty = vi.fn(async () => ({ ok: true as const, value: { matches: [], truncated: false, incomplete: false } }))
    const third = mount({ find: empty })
    fireEvent.change(third.view.getByRole('searchbox', { name: en['search.placeholder'] }), { target: { value: 'x' } })
    await act(async () => { await vi.advanceTimersByTimeAsync(200) })
    expect(third.view.getByText(en['search.empty'])).toBeTruthy()
    cleanup()

    const missing = mount({ cwd: undefined, find: empty })
    fireEvent.change(missing.view.getByRole('searchbox', { name: en['search.placeholder'] }), { target: { value: 'x' } })
    await act(async () => { await vi.advanceTimersByTimeAsync(200) })
    expect(empty).toHaveBeenCalledTimes(1)
    expect(missing.view.queryByText(en.loading)).toBeNull()
  })

  it('drops a late answer after the query changes and stops its timer on unmount', async () => {
    vi.useFakeTimers()
    const first = Promise.withResolvers<{ ok: true; value: { matches: { path: string; type: 'file' }[]; truncated: boolean; incomplete: boolean } }>()
    const find = vi.fn<Props['find']>().mockReturnValueOnce(first.promise).mockResolvedValueOnce({
      ok: true, value: { matches: [], truncated: false, incomplete: false },
    })
    const { view, find: spy } = mount({ find })
    const input = view.getByRole('searchbox', { name: en['search.placeholder'] })
    fireEvent.change(input, { target: { value: 'old' } })
    await act(async () => { await vi.advanceTimersByTimeAsync(200) })
    expect(spy).toHaveBeenCalledTimes(1)
    fireEvent.change(input, { target: { value: 'new' } })
    await act(async () => {
      first.resolve({ ok: true, value: { matches: [{ path: 'old.ts', type: 'file' }], truncated: false, incomplete: false } })
      await first.promise
    })
    expect(view.queryByRole('button', { name: 'old.ts' })).toBeNull()
    await act(async () => { await vi.advanceTimersByTimeAsync(200) })
    expect(spy).toHaveBeenCalledTimes(2)
    expect(view.getByText(en['search.empty'])).toBeTruthy()
    view.unmount()
    await act(async () => { await vi.advanceTimersByTimeAsync(200) })
    expect(spy).toHaveBeenCalledTimes(2)
  })
})

it('ignores a rejected search after the query changes', async () => {
  vi.useFakeTimers()
  const late = Promise.withResolvers<never>()
  const find = vi.fn<Props['find']>()
    .mockReturnValueOnce(late.promise)
    .mockResolvedValueOnce({ ok: true, value: { matches: [], truncated: false, incomplete: false } })
  const { view } = mount({ find })
  const input = view.getByRole('searchbox', { name: en['search.placeholder'] })
  fireEvent.change(input, { target: { value: 'x' } })
  await act(async () => { await vi.advanceTimersByTimeAsync(200) })
  expect(find).toHaveBeenCalledTimes(1)
  fireEvent.change(input, { target: { value: 'y' } })
  await act(async () => {
    late.reject(new Error('late failure'))
    await late.promise.catch(() => {})
  })
  expect(view.queryByRole('alert')).toBeNull()
  await act(async () => { await vi.advanceTimersByTimeAsync(200) })
  expect(find).toHaveBeenCalledTimes(2)
  expect(view.getByText(en['search.empty'])).toBeTruthy()
})
