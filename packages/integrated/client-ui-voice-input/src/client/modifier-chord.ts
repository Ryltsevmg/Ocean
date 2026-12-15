/** Physical left-and-right Option/Alt push-to-talk gestures for the Client window. */
import type { DictationHold } from './dictation.ts'

/**
 * Choose the shortcut label from the browser platform.
 * @returns whether to label the physical Alt keys as Option.
 */
export function isMacPlatform(): boolean {
  return typeof navigator !== 'undefined' && /mac/iu.test(navigator.platform)
}

type ChordEvent = Pick<KeyboardEvent, 'code' | 'repeat' | 'defaultPrevented' | 'metaKey' | 'shiftKey'
  | 'ctrlKey' | 'isComposing' | 'getModifierState' | 'preventDefault'>
type AltCode = 'AltLeft' | 'AltRight'

/** Starts at most one recording per press and evaluates the input context at each edge. */
export interface ModifierChordHandlers<E extends ChordEvent> {
  readonly start: () => DictationHold | undefined
  readonly blocked: (event: E) => boolean
  readonly mac: boolean
}

/**
 * Track physical keys independently of the DOM so a cancelled press cannot release a later recording.
 * @param handlers - admission, destination and platform for this chord.
 * @returns key edges and an explicit cancellation for focus loss or disposal.
 */
export function createModifierChord<E extends ChordEvent>(handlers: ModifierChordHandlers<E>): {
  down(this: void, event: E): void
  up(this: void, event: E): void
  cancel(this: void): void
} {
  const held = new Set<AltCode>()
  let active: DictationHold | undefined

  function cancel(): void {
    held.clear()
    const hold = active
    active = undefined
    hold?.cancel()
  }

  function conflicts(event: E, rightAlt: boolean): boolean {
    // AltGraph may report Ctrl even when physical Ctrl is not down.
    const altGraph = rightAlt && !handlers.mac && event.getModifierState('AltGraph')
    return event.metaKey || event.shiftKey || event.ctrlKey && !altGraph || event.isComposing
  }

  return {
    down(event: E): void {
      const code = event.code
      if (code !== 'AltLeft' && code !== 'AltRight') { if (held.size > 0) cancel(); return }
      if (event.defaultPrevented || handlers.blocked(event) || conflicts(event, code === 'AltRight' || held.has('AltRight'))) {
        cancel()
        return
      }
      if (event.repeat || held.has(code)) return
      held.add(code)
      if (held.size !== 2) return
      active = handlers.start()
      if (active) event.preventDefault()
    },
    up(event: E): void {
      const code = event.code
      if (code !== 'AltLeft' && code !== 'AltRight' || !held.delete(code) || !active) return
      const hold = active
      active = undefined
      if (event.defaultPrevented || handlers.blocked(event) || conflicts(event, code === 'AltRight' || held.has('AltRight'))) {
        held.clear(); hold.cancel(); return
      }
      event.preventDefault()
      hold.finish()
    },
    cancel,
  }
}

/**
 * Install the window listeners and cancel owned audio when input leaves the window.
 * @param handlers - admission and recording ownership for this window.
 * @returns disposer that removes every listener and cancels any held recording.
 */
export function installModifierChord(handlers: {
  readonly start: () => DictationHold | undefined
  readonly blocked: (event: Event) => boolean
}): () => void {
  const chord = createModifierChord<KeyboardEvent>({ ...handlers, mac: isMacPlatform() })
  const hidden = (): void => { if (document.hidden) chord.cancel() }
  // A modal or terminal can consume keyup before it reaches the window.
  const focus = (event: FocusEvent): void => { if (handlers.blocked(event)) chord.cancel() }
  const onKeyDown = (event: KeyboardEvent): void => { chord.down(event) }
  const onKeyUp = (event: KeyboardEvent): void => { chord.up(event) }
  window.addEventListener('keydown', onKeyDown)
  window.addEventListener('keyup', onKeyUp)
  window.addEventListener('blur', chord.cancel)
  document.addEventListener('focusin', focus, true)
  document.addEventListener('visibilitychange', hidden)
  return () => {
    window.removeEventListener('keydown', onKeyDown)
    window.removeEventListener('keyup', onKeyUp)
    window.removeEventListener('blur', chord.cancel)
    document.removeEventListener('focusin', focus, true)
    document.removeEventListener('visibilitychange', hidden)
    chord.cancel()
  }
}
