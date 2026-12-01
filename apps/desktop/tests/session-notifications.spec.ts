import { afterEach, expect, it, vi } from 'vitest'
import { createSessionNotifications } from '../src/session-notifications.ts'
import { resolveDesktopLocale } from '../src/locale.ts'

type Show = Parameters<typeof createSessionNotifications>[0]['show']

afterEach(() => { vi.useRealTimers() })

function fixture() {
  const notices: Array<{ title: string; body: string; click: () => void; closed: () => void; close: ReturnType<typeof vi.fn> }> = []
  const focus = vi.fn()
  let focused = false
  const notifications = createSessionNotifications({
    locale: resolveDesktopLocale('en'), isFocused: () => focused, focus,
    clock: { setTimeout: (callback, delay) => setTimeout(callback, delay), clearTimeout: (timer) => { clearTimeout(timer) } },
    show: (copy, click, closed) => {
      const notice = { ...copy, click, closed, close: vi.fn() }
      notices.push(notice)
      return notice
    },
  })
  return { notifications, notices, focus, setFocused: (value: boolean) => { focused = value } }
}

it('keeps baselines silent and notifies distinct new requests once', () => {
  const f = fixture()
  f.notifications.accept({ type: 'added', item: { id: 'before', kind: 'approval' } })
  f.notifications.accept({ type: 'baseline', items: [{ id: 'existing', kind: 'approval' }] })
  f.notifications.accept({ type: 'added', item: { id: 'existing', kind: 'approval' } })
  expect(f.notices).toHaveLength(0)
  f.notifications.accept({ type: 'added', item: { id: 'new', kind: 'question' } })
  f.notifications.accept({ type: 'added', item: { id: 'new', kind: 'question' } })
  expect(f.notices).toHaveLength(1)
  expect(f.notices[0]).toMatchObject({ title: 'Ocean', body: 'A question is waiting.' })
  f.notifications.dispose()
})

it('keeps expired notifications clickable and releases them on disposal', () => {
  vi.useFakeTimers()
  const f = fixture()
  f.notifications.accept({ type: 'baseline', items: [] })
  f.notifications.accept({ type: 'added', item: { id: 'secret', kind: 'approval' } })
  f.notices[0]!.click()
  expect(f.focus).toHaveBeenCalledTimes(1)
  vi.advanceTimersByTime(600_000)
  expect(f.notices[0]!.close).not.toHaveBeenCalled()
  f.notices[0]!.click()
  expect(f.focus).toHaveBeenCalledTimes(2)
  f.notifications.accept({ type: 'added', item: { id: 'secret', kind: 'approval' } })
  expect(f.notices).toHaveLength(2)
  f.notifications.accept({ type: 'removed', id: 'secret' })
  f.notifications.dispose()
  expect(f.notices[0]!.close).toHaveBeenCalledOnce()
  expect(f.notices[1]!.close).toHaveBeenCalledOnce()
  f.notices[0]!.click()
  expect(f.focus).toHaveBeenCalledTimes(2)
  expect(vi.getTimerCount()).toBe(0)
})

it('resets silently on reconnect, closes removed notices and ignores callbacks after disposal', () => {
  vi.useFakeTimers()
  const f = fixture()
  f.notifications.accept({ type: 'baseline', items: [] })
  f.notifications.accept({ type: 'added', item: { id: 'a', kind: 'question' } })
  f.notifications.accept({ type: 'removed', id: 'a' })
  expect(f.notices[0]!.close).toHaveBeenCalledOnce()
  f.notifications.reset()
  f.notifications.accept({ type: 'added', item: { id: 'b', kind: 'question' } })
  f.notifications.accept({ type: 'baseline', items: [{ id: 'b', kind: 'question' }] })
  f.notifications.accept({ type: 'added', item: { id: 'b', kind: 'question' } })
  expect(f.notices).toHaveLength(1)
  f.notifications.dispose()
  f.notifications.dispose()
  f.notices[0]!.click()
  f.notifications.accept({ type: 'added', item: { id: 'c', kind: 'approval' } })
  expect(f.focus).not.toHaveBeenCalled()
  expect(vi.getTimerCount()).toBe(0)
})

it('maps plan reviews to question copy and never includes request IDs', () => {
  const f = fixture()
  f.notifications.accept({ type: 'baseline', items: [] })
  f.notifications.accept({ type: 'added', item: { id: '/private/secret', kind: 'plan-review' } })
  expect(f.notices[0]).toMatchObject({ title: 'Ocean', body: 'A question is waiting.' })
  expect(JSON.stringify({ title: f.notices[0]!.title, body: f.notices[0]!.body })).not.toContain('secret')
  f.notifications.dispose()
})

it('releases an expired toast when the stream resets', () => {
  vi.useFakeTimers()
  const f = fixture()
  f.notifications.accept({ type: 'baseline', items: [] })
  f.notifications.accept({ type: 'added', item: { id: 'a', kind: 'approval' } })
  vi.advanceTimersByTime(600_000)
  f.notifications.reset()
  expect(f.notices[0]!.close).toHaveBeenCalledOnce()
  f.notices[0]!.click()
  expect(f.focus).not.toHaveBeenCalled()
  f.notifications.dispose()
  expect(vi.getTimerCount()).toBe(0)
})

it('does not let a closed old toast invalidate a replacement', () => {
  vi.useFakeTimers()
  const f = fixture()
  f.notifications.accept({ type: 'baseline', items: [] })
  f.notifications.accept({ type: 'added', item: { id: 'a', kind: 'approval' } })
  vi.advanceTimersByTime(600_000)
  f.notifications.accept({ type: 'added', item: { id: 'a', kind: 'approval' } })
  f.notices[0]!.closed()
  f.notices[0]!.click()
  expect(f.focus).not.toHaveBeenCalled()
  f.notifications.accept({ type: 'removed', id: 'a' })
  expect(f.notices[1]!.close).toHaveBeenCalledOnce()
  f.notifications.dispose()
})

it('contains native display failures and accepts subsequent requests', () => {
  vi.useFakeTimers()
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const focus = vi.fn()
  const show = vi.fn<Show>().mockImplementationOnce(() => { throw new Error('native unavailable') })
    .mockReturnValue({ close: vi.fn() })
  const consumer = createSessionNotifications({ locale: resolveDesktopLocale('en'), isFocused: () => false,
    show, focus, clock: { setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: (timer) => { clearTimeout(timer) } } })
  consumer.accept({ type: 'baseline', items: [] })
  expect(() => { consumer.accept({ type: 'added', item: { id: 'a', kind: 'approval' } }) }).not.toThrow()
  consumer.accept({ type: 'added', item: { id: 'b', kind: 'question' } })
  expect(show).toHaveBeenCalledTimes(2)
  expect(warning).toHaveBeenCalledWith('desktop: notification unavailable')
  warning.mockRestore()
  consumer.dispose()
  expect(vi.getTimerCount()).toBe(0)
})

it('cleans all entries when a native close fails', () => {
  vi.useFakeTimers()
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const close = vi.fn()
  const show = vi.fn<Show>().mockReturnValueOnce({ close: () => { throw new Error('native unavailable') } })
    .mockReturnValueOnce({ close })
  const consumer = createSessionNotifications({ locale: resolveDesktopLocale('en'), isFocused: () => false,
    show, focus: vi.fn(), clock: { setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: (timer) => { clearTimeout(timer) } } })
  consumer.accept({ type: 'baseline', items: [] })
  consumer.accept({ type: 'added', item: { id: 'a', kind: 'approval' } })
  consumer.accept({ type: 'added', item: { id: 'b', kind: 'question' } })
  expect(() => { consumer.dispose() }).not.toThrow()
  expect(vi.getTimerCount()).toBe(0)
  expect(close).toHaveBeenCalledOnce()
  expect(warning).toHaveBeenCalledWith('desktop: notification cleanup failed')
  warning.mockRestore()
})

it('uses complete locale-owned copy in every supported language', () => {
  for (const language of ['en', 'zh', 'ja', 'es', 'fr', 'de', 'ru', 'pt', 'ko']) {
    const messages = resolveDesktopLocale(language).messages
    expect(messages.sessionNotificationTitle).toBe('Ocean')
    expect(messages.sessionNotificationApproval).toBeTruthy()
    expect(messages.sessionNotificationQuestion).toBeTruthy()
  }
})

it('ignores foreground requests rather than showing them later', () => {
  const f = fixture()
  f.notifications.accept({ type: 'baseline', items: [] })
  f.setFocused(true)
  f.notifications.accept({ type: 'added', item: { id: 'a', kind: 'approval' } })
  f.setFocused(false)
  f.notifications.accept({ type: 'added', item: { id: 'a', kind: 'approval' } })
  expect(f.notices).toHaveLength(0)
  f.notifications.dispose()
})
