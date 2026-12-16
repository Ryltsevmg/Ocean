/** Frame-free icon for the sidebar's inbox entry. */
import type { ReactNode } from 'react'
import { IconAlarmClockOutlineRegular } from '@ocean/ocean-client-ui-primitives'
import type { PropsRuntime } from '@ocean/ocean-client-ui-slots'
import type {} from '@ocean/ocean-client-ui-sidebar/client'

/**
 * Render the attention glyph at the edge the sidebar requests.
 * @param props - sidebar icon share.
 * @returns decorative clock icon.
 */
export function InboxIcon({ size }: PropsRuntime<'sidebar.panellist'>): ReactNode {
  return <IconAlarmClockOutlineRegular size={size} />
}
