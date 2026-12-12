/** New tab label and fallback card artwork. */
import { IconPlusOutlineRegular } from '@ocean/ocean-client-ui-primitives'
import type { ReactNode } from 'react'
import type { IconProps } from '@ocean/ocean-client-ui-primitives'
import type { PropsRuntime } from '@ocean/ocean-client-ui-slots'
import css from './GuideBody.module.css'

/**
 * The cube: an isometric box — hexagonal silhouette, the top face's two edges,
 * and the front seam — in straight strokes with softly rounded joins, on
 * `currentColor`. The guide body draws it in a capsule whose type registered
 * no glyph of its own.
 * @param props - rendered size and class.
 * @returns the cube glyph.
 */
export function CubeGlyph({ size = 16, className }: IconProps): ReactNode {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true" className={className}>
      <path d="M7.99998 2.5L12.9 5.2V10.8L7.99998 13.5L3.09998 10.8V5.2L7.99998 2.5Z" stroke="currentColor" strokeLinejoin="round" />
      <path d="M3.09998 5.19995L7.99998 7.89995M7.99998 7.89995L12.9 5.19995M7.99998 7.89995V13.5" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

/**
 * The title as the chip and a floating panel's header show it.
 * @param props - the tab information hook.
 * @returns the plus sign followed by the tab's title text.
 */
export function GuideTitle({ useTabInfo }: PropsRuntime<'sidebar.right.pane.tab.title'>): ReactNode {
  const { tab } = useTabInfo()
  return (
    <>
      <IconPlusOutlineRegular className={css.titleIcon} />
      {tab.title}
    </>
  )
}
