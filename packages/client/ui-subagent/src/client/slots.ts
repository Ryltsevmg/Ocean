/** Extension position below the root conversation's subagent catalog. */

import type { SubagentAddress } from '@ocean/ocean-subagent/client'

declare module '@ocean/ocean-client-ui-slots' {
  interface SlotMap {
    /** Content below the root Session's subagent tree. */
    'conversation.session.header.actions.subagent.footer': {
      kind: 'list'
      scope: 'session'
      owner: {
        /** Open a member chat beside the Lead and dismiss the catalog. */
        openOwnerChat: (address: SubagentAddress) => void
      }
    }
  }
}

export {}
