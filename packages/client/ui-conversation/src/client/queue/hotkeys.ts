/** Queue actions contributed to the window shortcut catalog. */
import type { ShortcutCommandId, Shortcuts } from '@ocean/ocean-client-shortcuts/client'
import type { SessionId } from '@ocean/ocean-session/types'
import type { QueueEditRequest } from './QueueDock.tsx'

/** Dependencies the queue hotkeys read at invocation time. */
export interface QueueHotkeyDeps {
  /** Main Session the queue actions address, or none while no Session is selected. */
  mainSessionId: () => SessionId | undefined
  /** Steer the addressed Session's oldest queued message. */
  steerOldest: (sessionId: SessionId) => void
  /** Ask the addressed Session's queue dock to open its last queued row. */
  requestEdit: (request: QueueEditRequest) => void
}

/**
 * Register the queue steering and edit-last commands.
 * @param shortcuts - window shortcut registry.
 * @param t - queue label lookup.
 * @param deps - current Session and queue operations.
 * @returns idempotent disposer removing both commands.
 */
export function registerQueueHotkeys(
  shortcuts: Pick<Shortcuts, 'register'>,
  t: (key: 'queue.steerOldest' | 'queue.editLast') => string,
  deps: QueueHotkeyDeps,
): () => void {
  let editSeq = 0
  const disposeSteer = shortcuts.register({
    id: 'queue.steerOldest' as ShortcutCommandId, label: () => t('queue.steerOldest'),
    aliases: ['send oldest queued now', 'steer oldest queued'],
    defaults: {
      'desktop:macos': { code: 'KeyR', modifiers: ['primary', 'shift'] },
      'desktop:windows': { code: 'KeyR', modifiers: ['primary', 'shift'] },
      'desktop:linux': { code: 'KeyR', modifiers: ['primary', 'shift'] },
      'web:macos': { code: 'KeyR', modifiers: ['primary', 'shift'] },
      'web:windows': { code: 'KeyR', modifiers: ['primary', 'shift'] },
    },
    regions: ['page', 'editable', 'terminal'], modals: [],
    resolve: () => {
      const sessionId = deps.mainSessionId()
      return sessionId === undefined ? { status: 'pass' }
        : { status: 'handled', run: () => { deps.steerOldest(sessionId) } }
    },
  })
  const disposeEdit = shortcuts.register({
    id: 'queue.editLast' as ShortcutCommandId, label: () => t('queue.editLast'),
    aliases: ['edit last queued', 'edit queued message'],
    defaults: {
      'desktop:macos': { code: 'KeyE', modifiers: ['primary', 'shift'] },
      'desktop:windows': { code: 'KeyE', modifiers: ['primary', 'shift'] },
      'desktop:linux': { code: 'KeyE', modifiers: ['primary', 'shift'] },
      'web:macos': { code: 'KeyE', modifiers: ['primary', 'shift'] },
      'web:windows': { code: 'KeyE', modifiers: ['primary', 'shift'] },
    },
    regions: ['page', 'editable', 'terminal'], modals: [],
    resolve: () => {
      const sessionId = deps.mainSessionId()
      if (sessionId === undefined) return { status: 'pass' }
      return { status: 'handled', run: () => {
        editSeq += 1
        deps.requestEdit({ sessionId, seq: editSeq })
      } }
    },
  })
  return () => { disposeSteer(); disposeEdit() }
}
