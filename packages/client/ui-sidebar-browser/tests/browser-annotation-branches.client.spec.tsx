// @vitest-environment jsdom
/** Annotation failure, cancellation, and geometry branches without a native guest. */
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { en } from '../src/client/locales.ts'

const mocks = vi.hoisted(() => ({ selectElement: vi.fn() }))
vi.mock('../src/client/browser/electron/annotation.ts', () => ({ selectElement: mocks.selectElement }))

const { BrowserAnnotation } = await import('../src/client/browser/view/BrowserAnnotation.tsx')
const t = (key: string) => (en as Record<string, string>)[key] ?? key
const url = 'https://site.test/path?query=ignored#section'

afterEach(() => {
  cleanup()
  mocks.selectElement.mockReset()
})

function makeHit(over: Record<string, unknown> = {}) {
  const check = vi.fn()
  const capture = vi.fn(async () => new File(['x'], 'browser.png', { type: 'image/png' }))
  return { selector: 'button:nth-child(2)', left: 0.1, top: 0.2, width: 0.2, height: 0.1, check, capture, ...over }
}

function mount(overrides: {
  appendNote?: ((note: string, revision: number, image: File | undefined) => boolean) | undefined
  captureInsertion?: () => { draftRev: number; start: number; end: number }
  onClose?: () => void
} = {}) {
  const close = overrides.onClose ?? vi.fn()
  const inputActions = {
    appendNote: overrides.appendNote ?? vi.fn(() => true),
    captureInsertion: overrides.captureInsertion ?? (() => ({ draftRev: 4, start: 0, end: 0 })),
  }
  const view = render(<BrowserAnnotation viewportId="viewport" url={url} inputActions={inputActions as never}
    close={close} t={t as never} />)
  return { view, close, inputActions }
}

/** Narrow a React prop value to the click handler the component attached. */
function isClickHandler(value: unknown): value is () => void {
  return typeof value === 'function'
}

function reactClick(element: HTMLElement): void {
  const key = Object.keys(element).find(entry => entry.startsWith('__reactProps$'))
  if (key === undefined) throw new Error('no React props on element')
  const props: unknown = Reflect.get(element, key)
  const onClick: unknown = typeof props === 'object' && props !== null && 'onClick' in props ? Reflect.get(props, 'onClick') : undefined
  act(() => { if (isClickHandler(onClick)) onClick() })
}

describe('BrowserAnnotation branches', () => {
  it('ignores an add action while the comment is blank and reports an unaccepted note', async () => {
    mocks.selectElement.mockResolvedValue(makeHit())
    const appendNote = vi.fn(() => false)
    const { view, close } = mount({ appendNote })
    fireEvent.click(view.getByRole('button', { name: en['note.pick'] }))
    await view.findByRole('textbox', { name: en['note.comment'] })
    const add = view.getByRole('button', { name: en['note.add'] })
    reactClick(add)
    expect(appendNote).not.toHaveBeenCalled()
    expect(close).not.toHaveBeenCalled()
    fireEvent.change(view.getByRole('textbox', { name: en['note.comment'] }), { target: { value: 'Move it' } })
    fireEvent.click(add)
    expect((await view.findByRole('alert')).textContent).toBe(en['note.failed'])
    expect(appendNote).toHaveBeenCalledOnce()
  })

  it('stops after a capture when the annotation unmounts', async () => {
    const hit = makeHit()
    const capture = Promise.withResolvers<File>()
    hit.capture = vi.fn(() => capture.promise)
    mocks.selectElement.mockResolvedValue(hit)
    const { view, close } = mount()
    fireEvent.click(view.getByRole('button', { name: en['note.pick'] }))
    await view.findByRole('textbox', { name: en['note.comment'] })
    fireEvent.change(view.getByRole('textbox', { name: en['note.comment'] }), { target: { value: 'Move it' } })
    fireEvent.click(view.getByRole('checkbox'))
    fireEvent.click(view.getByRole('button', { name: en['note.add'] }))
    await waitFor(() => { expect(hit.capture).toHaveBeenCalledOnce() })
    view.unmount()
    await act(async () => { capture.resolve(new File(['x'], 'browser.png', { type: 'image/png' })); await capture.promise })
    expect(close).not.toHaveBeenCalled()
  })

  it('reports a screenshot capture failure', async () => {
    const hit = makeHit()
    hit.capture = vi.fn(async () => { throw new Error('capture failed') })
    mocks.selectElement.mockResolvedValue(hit)
    const { view, close } = mount()
    fireEvent.click(view.getByRole('button', { name: en['note.pick'] }))
    await view.findByRole('textbox', { name: en['note.comment'] })
    fireEvent.change(view.getByRole('textbox', { name: en['note.comment'] }), { target: { value: 'Move it' } })
    fireEvent.click(view.getByRole('checkbox'))
    fireEvent.click(view.getByRole('button', { name: en['note.add'] }))
    expect((await view.findByRole('alert')).textContent).toBe(en['note.failed'])
    expect(close).not.toHaveBeenCalled()
  })

  it('closes on Escape but ignores other keys', async () => {
    mocks.selectElement.mockResolvedValue(makeHit())
    const { view, close } = mount()
    const shield = view.getByRole('button', { name: en['note.pick'] })
    fireEvent.keyDown(shield, { key: 'a' })
    expect(close).not.toHaveBeenCalled()
    fireEvent.keyDown(shield, { key: 'Escape' })
    expect(close).toHaveBeenCalledOnce()
  })

  it('ignores a pick while busy and passes pointer coordinates', async () => {
    const gate = Promise.withResolvers<ReturnType<typeof makeHit>>()
    mocks.selectElement.mockReturnValue(gate.promise)
    const { view } = mount()
    const shield = view.getByRole('button', { name: en['note.pick'] })
    vi.spyOn(shield, 'getBoundingClientRect').mockReturnValue({
      left: 10, top: 20, width: 100, height: 50, right: 110, bottom: 70, x: 10, y: 20, toJSON: () => ({}),
    })
    fireEvent.click(shield, { detail: 1, clientX: 60, clientY: 45 })
    fireEvent.click(shield, { detail: 1, clientX: 80, clientY: 30 })
    expect(mocks.selectElement).toHaveBeenCalledOnce()
    expect(mocks.selectElement).toHaveBeenCalledWith('viewport', url, 0.5, 0.5)
    await act(async () => { gate.resolve(makeHit({ top: 0.8 })); await gate.promise })
    const note = view.container.querySelector('[class*="note"]') as HTMLElement
    expect(note.style.top).toBe('8px')
    await view.findByRole('textbox', { name: en['note.comment'] })
  })
})
