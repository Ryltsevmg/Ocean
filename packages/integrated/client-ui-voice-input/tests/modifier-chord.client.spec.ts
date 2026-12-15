// @vitest-environment jsdom
/** Physical Alt chord handling admits valid presses, cancels conflicts, and follows window focus. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createModifierChord, installModifierChord, isMacPlatform } from '../src/client/modifier-chord.ts'

type TestEvent = {
  code: string
  repeat: boolean
  defaultPrevented: boolean
  metaKey: boolean
  shiftKey: boolean
  ctrlKey: boolean
  isComposing: boolean
  getModifierState(key: string): boolean
  preventDefault(): void
}

function makeEvent(overrides: Partial<Omit<TestEvent, 'getModifierState' | 'preventDefault'>> & { altGraph?: boolean } = {}) {
  const { altGraph = false, ...rest } = overrides
  const preventDefault = vi.fn()
  const event: TestEvent = {
    code: 'AltLeft', repeat: false, defaultPrevented: false, metaKey: false, shiftKey: false, ctrlKey: false, isComposing: false,
    getModifierState: key => key === 'AltGraph' && altGraph, preventDefault, ...rest,
  }
  return { event, preventDefault }
}

function setup(options: { mac?: boolean; active?: boolean } = {}) {
  const hold = { finish: vi.fn(), cancel: vi.fn() }
  const start = vi.fn<() => typeof hold | undefined>(() => options.active === false ? undefined : hold)
  const blocked = vi.fn<(event: TestEvent) => boolean>(() => false)
  const chord = createModifierChord<TestEvent>({ start, blocked, mac: options.mac ?? false })
  return { chord, start, blocked, hold }
}

afterEach(() => {
  Reflect.deleteProperty(document, 'hidden')
  vi.restoreAllMocks()
})

describe('isMacPlatform', () => {
  it('recognizes macOS platforms', () => {
    vi.spyOn(window.navigator, 'platform', 'get').mockReturnValue('MacIntel')
    expect(isMacPlatform()).toBe(true)
    vi.spyOn(window.navigator, 'platform', 'get').mockReturnValue('Linux x86_64')
    expect(isMacPlatform()).toBe(false)
  })
})

describe('createModifierChord', () => {
  it('starts when both Alt keys are held and finishes when either is released', () => {
    const h = setup()
    const downLeft = makeEvent({ code: 'AltLeft' })
    h.chord.down(downLeft.event)
    expect(h.start).not.toHaveBeenCalled()
    expect(downLeft.preventDefault).not.toHaveBeenCalled()

    const downRight = makeEvent({ code: 'AltRight' })
    h.chord.down(downRight.event)
    expect(h.start).toHaveBeenCalledOnce()
    expect(downRight.preventDefault).toHaveBeenCalledOnce()

    const upLeft = makeEvent({ code: 'AltLeft' })
    h.chord.up(upLeft.event)
    expect(h.hold.finish).toHaveBeenCalledOnce()
    expect(upLeft.preventDefault).toHaveBeenCalledOnce()

    const upRight = makeEvent({ code: 'AltRight' })
    h.chord.up(upRight.event)
    expect(h.hold.finish).toHaveBeenCalledOnce()
    expect(upRight.preventDefault).not.toHaveBeenCalled()
  })

  it('ignores repeated and already-held Alt keys', () => {
    const h = setup()
    h.chord.down(makeEvent({ code: 'AltLeft' }).event)
    h.chord.down(makeEvent({ code: 'AltLeft' }).event)
    expect(h.start).not.toHaveBeenCalled()
    h.chord.down(makeEvent({ code: 'AltRight', repeat: true }).event)
    expect(h.start).not.toHaveBeenCalled()
    h.chord.down(makeEvent({ code: 'AltRight' }).event)
    expect(h.start).toHaveBeenCalledOnce()
  })

  it('clears a partial press when a non-Alt key arrives', () => {
    const h = setup()
    h.chord.down(makeEvent({ code: 'KeyA' }).event)
    h.chord.down(makeEvent({ code: 'AltLeft' }).event)
    h.chord.down(makeEvent({ code: 'KeyA' }).event)
    h.chord.down(makeEvent({ code: 'AltRight' }).event)
    expect(h.start).not.toHaveBeenCalled()
  })

  it('cancels a first Alt key that is already conflicting', () => {
    const h = setup()
    const down = makeEvent({ code: 'AltLeft', metaKey: true })
    h.chord.down(down.event)
    expect(h.start).not.toHaveBeenCalled()
    h.chord.down(makeEvent({ code: 'AltRight' }).event)
    expect(h.start).not.toHaveBeenCalled()
  })

  it.each([
    ['metaKey', { metaKey: true }],
    ['shiftKey', { shiftKey: true }],
    ['ctrlKey', { ctrlKey: true }],
    ['composition', { isComposing: true }],
  ] as const)('rejects %s as a chord conflict', (_name, conflict) => {
    const h = setup()
    h.chord.down(makeEvent({ code: 'AltLeft' }).event)
    const down = makeEvent({ code: 'AltRight', ...conflict })
    h.chord.down(down.event)
    expect(h.start).not.toHaveBeenCalled()
    expect(down.preventDefault).not.toHaveBeenCalled()
  })

  it('allows AltGraph-reported Ctrl on non-macOS but not on macOS', () => {
    const desktop = setup()
    desktop.chord.down(makeEvent({ code: 'AltLeft' }).event)
    desktop.chord.down(makeEvent({ code: 'AltRight', ctrlKey: true, altGraph: true }).event)
    expect(desktop.start).toHaveBeenCalledOnce()

    const mac = setup({ mac: true })
    mac.chord.down(makeEvent({ code: 'AltLeft' }).event)
    mac.chord.down(makeEvent({ code: 'AltRight', ctrlKey: true, altGraph: true }).event)
    expect(mac.start).not.toHaveBeenCalled()
  })

  it('ignores a prevented keydown and one blocked by its input context', () => {
    const prevented = setup()
    const down = makeEvent({ code: 'AltLeft', defaultPrevented: true })
    prevented.chord.down(down.event)
    expect(prevented.start).not.toHaveBeenCalled()

    const blocked = setup()
    blocked.blocked.mockReturnValue(true)
    blocked.chord.down(makeEvent({ code: 'AltLeft' }).event)
    blocked.chord.down(makeEvent({ code: 'AltRight' }).event)
    expect(blocked.start).not.toHaveBeenCalled()
  })

  it('does not prevent the default when no recording starts', () => {
    const h = setup({ active: false })
    h.chord.down(makeEvent({ code: 'AltLeft' }).event)
    const down = makeEvent({ code: 'AltRight' })
    h.chord.down(down.event)
    expect(h.start).toHaveBeenCalledOnce()
    expect(down.preventDefault).not.toHaveBeenCalled()
  })

  it('ignores releases that do not complete an active chord', () => {
    const h = setup()
    h.chord.up(makeEvent({ code: 'KeyA' }).event)
    h.chord.down(makeEvent({ code: 'AltLeft' }).event)
    h.chord.up(makeEvent({ code: 'AltRight' }).event)
    h.chord.up(makeEvent({ code: 'AltLeft' }).event)
    expect(h.start).not.toHaveBeenCalled()
    expect(h.hold.finish).not.toHaveBeenCalled()
  })

  it.each([
    ['prevented', { defaultPrevented: true }],
    ['blocked', { blocked: true }],
    ['metaKey', { metaKey: true }],
    ['ctrlKey', { ctrlKey: true }],
  ] as const)('cancels instead of finishing a %s release', (_name, kind) => {
    const h = setup()
    h.chord.down(makeEvent({ code: 'AltLeft' }).event)
    h.chord.down(makeEvent({ code: 'AltRight' }).event)
    expect(h.start).toHaveBeenCalledOnce()
    if ('blocked' in kind) h.blocked.mockReturnValue(true)
    const up = makeEvent({ code: 'AltRight', ...kind })
    h.chord.up(up.event)
    expect(h.hold.cancel).toHaveBeenCalledOnce()
    expect(h.hold.finish).not.toHaveBeenCalled()
    expect(up.preventDefault).not.toHaveBeenCalled()
  })

  it('cancels any active recording and clears held keys', () => {
    const h = setup()
    h.chord.cancel()
    h.chord.down(makeEvent({ code: 'AltLeft' }).event)
    h.chord.down(makeEvent({ code: 'AltRight' }).event)
    h.chord.cancel()
    expect(h.hold.cancel).toHaveBeenCalledOnce()
    h.chord.up(makeEvent({ code: 'AltRight' }).event)
    expect(h.hold.finish).not.toHaveBeenCalled()
  })
})

describe('installModifierChord', () => {
  it('routes window keyboard, focus, visibility and blur edges and cancels on disposal', () => {
    const hold = { finish: vi.fn(), cancel: vi.fn() }
    const start = vi.fn(() => hold)
    let blocked = false
    const handlersBlocked = vi.fn(() => blocked)
    const dispose = installModifierChord({ start, blocked: handlersBlocked })
    try {
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'AltLeft' }))
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'AltRight' }))
      expect(start).toHaveBeenCalledOnce()
      window.dispatchEvent(new KeyboardEvent('keyup', { code: 'AltRight' }))
      expect(hold.finish).toHaveBeenCalledOnce()

      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'AltLeft' }))
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'AltRight' }))
      blocked = false
      document.body.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
      expect(hold.cancel).not.toHaveBeenCalled()
      blocked = true
      document.body.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
      expect(hold.cancel).toHaveBeenCalledOnce()
      blocked = false

      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'AltLeft' }))
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'AltRight' }))
      Object.defineProperty(document, 'hidden', { configurable: true, value: false })
      document.dispatchEvent(new Event('visibilitychange'))
      expect(hold.cancel).toHaveBeenCalledOnce()
      Object.defineProperty(document, 'hidden', { configurable: true, value: true })
      document.dispatchEvent(new Event('visibilitychange'))
      expect(hold.cancel).toHaveBeenCalledTimes(2)
      Reflect.deleteProperty(document, 'hidden')

      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'AltLeft' }))
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'AltRight' }))
      window.dispatchEvent(new Event('blur'))
      expect(hold.cancel).toHaveBeenCalledTimes(3)

      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'AltLeft' }))
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'AltRight' }))
      const starts = start.mock.calls.length
      dispose()
      expect(hold.cancel).toHaveBeenCalledTimes(4)
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'AltLeft' }))
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'AltRight' }))
      expect(start).toHaveBeenCalledTimes(starts)
    } finally {
      dispose()
    }
  })
})
