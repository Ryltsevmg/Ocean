// @vitest-environment jsdom
import { cleanup, fireEvent, render } from '@testing-library/react'
import { createPortal } from 'react-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LOGO_ARTWORK } from '../src/client/home-logo/artwork.ts'
import { PixelLogo } from '../src/client/home-logo/PixelLogo.tsx'
import { attachPixelLogo } from '../src/client/home-logo/renderer.ts'

vi.mock('../src/client/home-logo/renderer.ts', () => ({ attachPixelLogo: vi.fn() }))

const attach = vi.mocked(attachPixelLogo)

function handle() {
  const logo = { play: vi.fn(), dispose: vi.fn() }
  attach.mockReturnValueOnce(logo)
  return logo
}

afterEach(() => {
  vi.restoreAllMocks()
  cleanup()
  document.body.replaceChildren()
  attach.mockReset()
})

describe('pixel logo frame layer', () => {
  it('attaches the artwork to a canvas before its content and releases it on unmount', () => {
    const logo = handle()
    const view = render(<PixelLogo hero><p>content</p></PixelLogo>)
    const canvas = view.container.querySelector('canvas')
    expect(canvas?.getAttribute('aria-hidden')).toBe('true')
    expect(canvas?.nextElementSibling?.textContent).toBe('content')
    expect(attach).toHaveBeenCalledExactlyOnceWith(canvas, LOGO_ARTWORK, expect.stringContaining('logo-atlas'))
    view.rerender(<PixelLogo hero><p>updated</p></PixelLogo>)
    expect(attach).toHaveBeenCalledOnce()
    view.unmount()
    expect(logo.dispose).toHaveBeenCalledOnce()
  })

  it('wraps its content without decoration outside the blank home', () => {
    const logo = handle()
    const view = render(<PixelLogo hero><p>content</p></PixelLogo>)
    view.rerender(<PixelLogo hero={false}><p>content</p></PixelLogo>)
    expect(view.container.querySelector('canvas')).toBeNull()
    expect(view.getByText('content')).toBeTruthy()
    expect(logo.dispose).toHaveBeenCalledOnce()
    fireEvent.click(view.getByText('content'))
    expect(logo.play).not.toHaveBeenCalled()
  })

  it('plays only for primary clicks on blank space inside its own frame', () => {
    const logo = handle()
    const overlay = document.createElement('div')
    document.body.append(overlay)
    const view = render(
      <PixelLogo hero>
        <section data-testid="blank">
          <button type="button">control</button>
          <div data-composer-card=""><span>card</span></div>
          {createPortal(<span>overlay</span>, overlay)}
        </section>
      </PixelLogo>,
    )
    fireEvent.click(view.getByText('control'))
    fireEvent.click(view.getByText('card'))
    fireEvent.click(view.getByText('overlay'))
    fireEvent.click(view.getByTestId('blank'), { button: 2 })
    expect(logo.play).not.toHaveBeenCalled()
    fireEvent.click(view.getByTestId('blank'))
    expect(logo.play).toHaveBeenCalledOnce()
  })

  it('does not play when the click ends a text selection made inside its frame', () => {
    const logo = handle()
    const outside = document.createElement('p')
    outside.textContent = 'elsewhere'
    document.body.append(outside)
    const view = render(<PixelLogo hero><p data-testid="text">selectable headline</p></PixelLogo>)
    const text = view.getByTestId('text')
    const selection = window.getSelection()!
    selection.selectAllChildren(text)
    fireEvent.click(text)
    expect(logo.play).not.toHaveBeenCalled()
    // A selection left elsewhere in the document does not block playback.
    selection.selectAllChildren(outside)
    fireEvent.click(text)
    expect(logo.play).toHaveBeenCalledOnce()
    selection.removeAllRanges()
    fireEvent.click(text)
    expect(logo.play).toHaveBeenCalledTimes(2)
  })

  it('plays when the document exposes no selection', () => {
    const logo = handle()
    vi.spyOn(window, 'getSelection').mockReturnValue(null)
    const view = render(<PixelLogo hero><p data-testid="text">headline</p></PixelLogo>)
    fireEvent.click(view.getByTestId('text'))
    expect(logo.play).toHaveBeenCalledOnce()
  })
})
