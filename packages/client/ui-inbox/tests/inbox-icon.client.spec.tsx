// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { render } from '@testing-library/react'
import { allowAllAccess, contextMenuHook } from '@ocean/ocean-client-test-runtime'
import { InboxIcon } from '../src/client/InboxIcon.tsx'

describe('InboxIcon', () => {
  it('renders the attention glyph at the requested edge without reading application state', () => {
    const unread = (): never => { throw new Error('The sidebar icon must not read application state') }
    const { container } = render(<InboxIcon
      size={22}
      active={false}
      usePanelInfo={unread}
      useSessions={unread}
      useWorkspaces={unread}
      useContextMenu={contextMenuHook()}
      useResource={unread}
      useSessionStatus={unread}
      useSessionRetainInfo={unread}
      {...allowAllAccess}
    />)
    expect(container.querySelector('svg')?.getAttribute('width')).toBe('22')
  })
})
