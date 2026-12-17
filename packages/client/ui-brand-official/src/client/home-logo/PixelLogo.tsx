/** Home frame layer: a decorative canvas below the Conversation content, played by clicks on blank home space. */
import { useCallback, useRef, type MouseEvent, type ReactNode } from 'react'
import type { HeroFrameOwnerProps } from '@ocean/ocean-client-ui-conversation/client'
import atlasUrl from '../assets/logo-atlas.webp'
import { LOGO_ARTWORK } from './artwork.ts'
import { attachPixelLogo, type PixelLogoHandle } from './renderer.ts'
import css from './PixelLogo.module.css'

/** Interactive descendants whose clicks belong to the control, not to blank home space. */
const CONTROLS = 'button, a, input, textarea, select, label, [contenteditable], [role="button"], [role="dialog"], [role="menu"], [role="listbox"], [data-composer-card]'

/** Frame owner state and the wrapped content. */
export type PixelLogoProps = HeroFrameOwnerProps & { children: ReactNode }

/**
 * Classify a click that bubbled to the frame. React bubbles portaled overlays through their React parent, so a
 * target outside the frame's DOM subtree is excluded. A click that ends a text selection made inside the frame is
 * not a blank click; a selection elsewhere in the document does not block playback.
 * @param event - the click observed on the frame.
 * @returns whether the click is a primary click on blank home space.
 */
function isBlankClick(event: MouseEvent<HTMLDivElement>): boolean {
  // React reports element targets; text-node targets resolve to their parent element.
  const target = event.target as Element
  const frame = event.currentTarget
  const selection = window.getSelection()
  return event.button === 0
    && frame.contains(target)
    && target.closest(CONTROLS) === null
    && !(selection !== null && !selection.isCollapsed && frame.contains(selection.anchorNode))
}

/**
 * Wrap the Conversation scroll body; while the home is shown, paint the logo canvas below the Conversation content.
 * @param props - the home state and the wrapped scroll body.
 * @returns a layout-neutral frame around the children.
 */
export function PixelLogo({ hero, children }: PixelLogoProps) {
  const logo = useRef<PixelLogoHandle | undefined>(undefined)
  const canvasRef = useCallback((canvas: HTMLCanvasElement | null) => {
    logo.current?.dispose()
    logo.current = canvas === null ? undefined : attachPixelLogo(canvas, LOGO_ARTWORK, atlasUrl)
  }, [])
  const onClick = (event: MouseEvent<HTMLDivElement>): void => {
    if (logo.current !== undefined && isBlankClick(event)) logo.current.play()
  }
  return (
    <div className={css.layer} onClick={onClick}>
      {hero && <canvas ref={canvasRef} className={css.canvas} data-home-logo="" aria-hidden="true" />}
      {children}
    </div>
  )
}
