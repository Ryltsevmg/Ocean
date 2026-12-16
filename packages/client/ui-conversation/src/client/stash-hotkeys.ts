/** Prompt-stash toggle contributed to the window shortcut catalog. */
import type { ShortcutCommandId, Shortcuts } from '@ocean/ocean-client-shortcuts/client'
import type { SessionId } from '@ocean/ocean-session/types'

/**
 * Register the stash/restore shortcut.
 * @param shortcuts - window shortcut registry.
 * @param t - composer label lookup.
 * @param mainSessionId - current main Session, or none.
 * @param toggle - stash the current draft or restore the newest one.
 * @returns disposer removing the command.
 */
export function registerStashHotkey(
  shortcuts: Pick<Shortcuts, 'register'>,
  t: (key: 'stash.toggle') => string,
  mainSessionId: () => SessionId | undefined,
  toggle: (sessionId: SessionId) => void,
): () => void {
  return shortcuts.register({
    id: 'composer.stash' as ShortcutCommandId, label: () => t('stash.toggle'),
    aliases: ['stash draft', 'restore stashed draft'],
    defaults: {
      'desktop:macos': { code: 'KeyS', modifiers: ['primary'] },
      'desktop:windows': { code: 'KeyS', modifiers: ['primary'] },
      'desktop:linux': { code: 'KeyS', modifiers: ['primary'] },
      'web:macos': { code: 'KeyS', modifiers: ['primary'] },
      'web:windows': { code: 'KeyS', modifiers: ['primary'] },
    },
    regions: ['page', 'editable', 'terminal'], modals: [],
    resolve: () => {
      const sessionId = mainSessionId()
      return sessionId === undefined ? { status: 'pass' } : { status: 'handled', run: () => { toggle(sessionId) } }
    },
  })
}
