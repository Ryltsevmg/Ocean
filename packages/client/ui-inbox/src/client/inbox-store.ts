/** Declared inbox preference store persisted to this device's local storage. */
import { defineStore, type EngineStoreHandle } from '@ocean/ocean-client-store'
import type { SessionId } from '@ocean/ocean-session/types'
import {
  EMPTY_INBOX_STATE, loadInboxState, reopenSession, saveInboxState, settleSession, snoozeSession,
  type InboxLocalState, type InboxStorage,
} from './inbox-state.ts'

/** State held by the inbox entry store. */
export interface InboxStoreState {
  local: InboxLocalState
}

function browserStorage(): InboxStorage | undefined {
  return typeof localStorage === 'undefined' ? undefined : localStorage
}

/**
 * Create the inbox store handle with local-storage persistence.
 * @param storage - storage seam; defaults to the browser's local storage.
 * @returns the entry store handle.
 */
export function createInboxStore(storage: InboxStorage | undefined = browserStorage()): EngineStoreHandle<InboxStoreState, {
  settle: (state: InboxStoreState, id: SessionId) => void
  reopen: (state: InboxStoreState, id: SessionId) => void
  snooze: (state: InboxStoreState, id: SessionId, until: number) => void
}> {
  const persist = (state: InboxStoreState): void => { saveInboxState(storage, state.local) }
  return defineStore({
    init: (): InboxStoreState => ({ local: loadInboxState(storage) }),
    actions: {
      settle: (state, id) => { state.local = settleSession(state.local, id); persist(state) },
      reopen: (state, id) => { state.local = reopenSession(state.local, id); persist(state) },
      snooze: (state, id, until) => { state.local = snoozeSession(state.local, id, until); persist(state) },
    },
  })
}

/** Framework-bound selectors and actions for the inbox page. */
export type InboxStoreProps = ReturnType<typeof createInboxStore>
export { EMPTY_INBOX_STATE }
