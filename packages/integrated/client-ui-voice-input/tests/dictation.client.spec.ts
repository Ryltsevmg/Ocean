// @vitest-environment jsdom
/** Keyboard dictation routes one chord to one visible composer and yields to blocking surfaces. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createDictation, dictationBlocked, type DictationHold, type DictationTarget } from '../src/client/dictation.ts'

afterEach(() => {
  document.body.replaceChildren()
  vi.restoreAllMocks()
  Reflect.deleteProperty(document, 'hidden')
})

/** One client rect as a DOMRectList, which has no constructor. */
function clientRects(width: number, height: number): DOMRectList {
  const rect = new DOMRect(0, 0, width, height)
  return Object.assign([rect], { item: (index: number) => index === 0 ? rect : null })
}

/** A keyboard event whose composed path is fixed; jsdom computes none. */
function pathEvent(...path: EventTarget[]): Event {
  const event = new Event('keydown')
  event.composedPath = () => path
  return event
}

/** Give an element a non-empty client rect so visibility checks pass. */
function show(element: HTMLElement): HTMLElement {
  vi.spyOn(element, 'getClientRects').mockReturnValue(clientRects(10, 10))
  return element
}

/** Append a visible element to a parent. */
function visible(parent: HTMLElement = document.body, tag = 'div'): HTMLElement {
  const element = document.createElement(tag)
  parent.append(element)
  return show(element)
}

function hold() {
  return { finish: vi.fn<() => void>(), cancel: vi.fn<() => void>() }
}

function target(anchor: () => HTMLElement | null, start?: () => DictationHold | undefined): {
  target: DictationTarget
  hold: DictationHold
} {
  const started = hold()
  const mock = vi.fn<DictationTarget['start']>(start ?? (() => started))
  return { target: { anchor, start: mock }, hold: started }
}

/** Trust a focused element to own document focus. */
function focus(element: HTMLElement): void {
  element.focus()
  expect(document.activeElement).toBe(element)
}

function unfocused(): void {
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  expect(document.hidden).toBe(false)
}

describe('dictationBlocked', () => {
  it('is false only for a focused, visible page with no blocking surface', () => {
    unfocused()
    expect(dictationBlocked(document)).toBe(false)
    expect(dictationBlocked(document, new Event('keydown'))).toBe(false)
  })

  it('blocks while the document is hidden or unfocused', () => {
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    Object.defineProperty(document, 'hidden', { configurable: true, value: true })
    expect(dictationBlocked(document)).toBe(true)
    Reflect.deleteProperty(document, 'hidden')
    vi.spyOn(document, 'hasFocus').mockReturnValue(false)
    expect(dictationBlocked(document)).toBe(true)
  })

  it('blocks when the focused control or the event path belongs to a terminal', () => {
    unfocused()
    const terminal = document.createElement('div')
    terminal.dataset.terminal = ''
    const button = document.createElement('button')
    terminal.append(button)
    document.body.append(terminal)
    focus(button)
    expect(dictationBlocked(document)).toBe(true)
    button.blur()

    const regular = document.createElement('span')
    document.body.append(regular)
    expect(dictationBlocked(document, pathEvent(regular))).toBe(false)
    expect(dictationBlocked(document, pathEvent(regular, terminal))).toBe(true)
    expect(dictationBlocked(document, pathEvent())).toBe(false)
  })

  it('blocks behind a visible modal but not behind a hidden one', () => {
    unfocused()
    const modal = visible()
    modal.setAttribute('role', 'dialog')
    modal.setAttribute('aria-modal', 'true')
    expect(dictationBlocked(document)).toBe(true)

    modal.style.display = 'none'
    expect(dictationBlocked(document)).toBe(false)
    modal.style.display = ''
    modal.remove()
    expect(dictationBlocked(document)).toBe(false)
  })
})

describe('createDictation', () => {
  it('ignores anchors that are missing, detached, zero-sized, hidden, or in another document', () => {
    unfocused()
    const dictation = createDictation()

    const detached = show(document.createElement('div'))
    const zero = document.createElement('div')
    document.body.append(zero)
    vi.spyOn(zero, 'getClientRects').mockReturnValue(clientRects(0, 10))
    const noRect = document.createElement('div')
    document.body.append(noRect)
    const visibility = visible()
    visibility.style.visibility = 'hidden'
    const display = visible()
    display.style.display = 'none'
    const opacity = visible()
    opacity.style.opacity = '0'
    const hiddenParent = document.createElement('div')
    hiddenParent.hidden = true
    const hiddenChild = visible(hiddenParent)
    document.body.append(hiddenParent)
    const inertParent = document.createElement('div')
    inertParent.setAttribute('inert', '')
    const inertChild = visible(inertParent)
    document.body.append(inertParent)
    const ariaParent = document.createElement('div')
    ariaParent.setAttribute('aria-hidden', 'true')
    const ariaChild = visible(ariaParent)
    document.body.append(ariaParent)
    const contentVisibility = visible()
    const original = window.getComputedStyle.bind(window)
    vi.spyOn(window, 'getComputedStyle').mockImplementation((element, pseudo) => {
      const computed = original(element, pseudo)
      return element === contentVisibility
        ? new Proxy(computed, { get: (value, key): string | undefined => key === 'contentVisibility'
          ? 'hidden' : Reflect.get(value, key, value) as string | undefined })
        : computed
    })

    for (const anchor of [() => null, () => detached, () => zero, () => noRect, () => visibility,
      () => display, () => opacity, () => hiddenChild, () => inertChild, () => ariaChild, () => contentVisibility]) {
      const entry = target(anchor)
      dictation.register(entry.target)
      expect(dictation.start(document)).toBeUndefined()
      expect(entry.target.start).not.toHaveBeenCalled()
    }

    const orphan = document.implementation.createHTMLDocument('orphan')
    const orphanElement = orphan.createElement('div')
    orphan.body.append(orphanElement)
    show(orphanElement)
    const orphanDictation = createDictation()
    const orphanTarget = target(() => orphanElement)
    orphanDictation.register(orphanTarget.target)
    expect(orphanDictation.start(orphan)).toBeUndefined()
    expect(orphanTarget.target.start).not.toHaveBeenCalled()
  })

  it('starts the only focused composer target and cancels or finishes through the hold', () => {
    unfocused()
    const dictation = createDictation()
    const entry = target(() => anchor)
    const anchor = visible()
    const unregister = dictation.register(entry.target)
    const started = dictation.start(document)
    expect(entry.target.start).toHaveBeenCalledOnce()
    expect(started).toBeDefined()
    started!.cancel()
    expect(entry.hold.cancel).toHaveBeenCalledOnce()
    started!.finish()
    expect(entry.hold.finish).toHaveBeenCalledOnce()
    unregister()
    expect(dictation.start(document)).toBeUndefined()
  })

  it('selects the candidate inside the focused composer and ignores other composers', () => {
    unfocused()
    const composition = document.createElement('div')
    composition.dataset.composerCard = ''
    const insideButton = document.createElement('button')
    composition.append(insideButton)
    document.body.append(composition)
    const inside = visible(composition)
    const outside = visible()
    focus(insideButton)

    const dictation = createDictation()
    const own = target(() => inside)
    const other = target(() => outside)
    dictation.register(own.target)
    dictation.register(other.target)
    expect(dictation.start(document)).toBeDefined()
    expect(own.target.start).toHaveBeenCalledOnce()
    expect(other.target.start).not.toHaveBeenCalled()
  })

  it('yields to an interactive control outside a composer and refuses ambiguous targets', () => {
    unfocused()
    const input = document.createElement('input')
    document.body.append(input)
    focus(input)
    const dictation = createDictation()
    const only = target(() => visible())
    dictation.register(only.target)
    expect(dictation.start(document)).toBeUndefined()
    expect(only.target.start).not.toHaveBeenCalled()

    input.blur()
    const second = target(() => visible())
    dictation.register(second.target)
    expect(dictation.start(document)).toBeUndefined()
    expect(only.target.start).not.toHaveBeenCalled()
    expect(second.target.start).not.toHaveBeenCalled()
  })

  it('returns nothing when the target declines to start', () => {
    unfocused()
    const dictation = createDictation()
    const declining = target(() => visible(), () => undefined)
    dictation.register(declining.target)
    expect(dictation.start(document)).toBeUndefined()
    expect(declining.target.start).toHaveBeenCalledOnce()
  })

  it('cancels a hold whose composer disappears, detaches, or unregisters before finish', () => {
    unfocused()
    const dictation = createDictation()
    // Anchor returns null after start.
    let anchor: HTMLElement | null = visible()
    const clearing = target(() => anchor)
    const unregisterClearing = dictation.register(clearing.target)
    const clearingHold = dictation.start(document)!
    anchor = null
    clearingHold.finish()
    expect(clearing.hold.cancel).toHaveBeenCalledOnce()
    expect(clearing.hold.finish).not.toHaveBeenCalled()
    unregisterClearing()

    // Anchor detaches from the document after start.
    const detached = target(() => detachedAnchor)
    const detachedAnchor = visible()
    const unregisterDetached = dictation.register(detached.target)
    const detachedHold = dictation.start(document)!
    detachedAnchor.remove()
    detachedHold.finish()
    expect(detached.hold.cancel).toHaveBeenCalledOnce()
    unregisterDetached()

    // Target unregisters after start.
    const unregistered = target(() => visible())
    const unregister = dictation.register(unregistered.target)
    const unregisteredHold = dictation.start(document)!
    unregister()
    unregisteredHold.finish()
    expect(unregistered.hold.cancel).toHaveBeenCalledOnce()
    expect(unregistered.hold.finish).not.toHaveBeenCalled()
  })
})
