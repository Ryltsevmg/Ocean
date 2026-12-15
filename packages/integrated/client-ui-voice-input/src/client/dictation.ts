/** Routes a keyboard gesture to one visible composer without broadcasting recording commands. */

/** The recording started by this press, if any. Both operations are safe after it ends. */
export interface DictationHold {
  readonly finish: () => void
  readonly cancel: () => void
}

/** A mounted composer, with an anchor that follows its collapsed or expanded toolbar. */
export interface DictationTarget {
  readonly anchor: () => HTMLElement | null
  readonly start: () => DictationHold | undefined
}

const COMPOSER = '[data-composer-card]'
const INTERACTIVE = 'input, textarea, select, button, a[href], [contenteditable]:not([contenteditable="false"]), [role="textbox"], [role="combobox"]'
const TERMINAL = '.xterm, [data-terminal]'
const MODAL = '[role="dialog"][aria-modal="true"], [role="alertdialog"][aria-modal="true"], dialog[open]'

function visible(element: HTMLElement): boolean {
  if (!element.isConnected || !Array.from(element.getClientRects()).some(rect => rect.width > 0 && rect.height > 0)) return false
  const view = element.ownerDocument.defaultView
  if (!view || view.getComputedStyle(element).visibility !== 'visible') return false
  for (let current: HTMLElement | null = element; current; current = current.parentElement) {
    if (current.matches('[hidden], [inert], [aria-hidden="true"]')) return false
    const style = view.getComputedStyle(current)
    if (style.display === 'none' || style.contentVisibility === 'hidden' || style.opacity === '0') return false
  }
  return true
}

/**
 * Decide whether the window or another input surface owns this keyboard event.
 * @param document - document that contains the composer and possible blocking surfaces.
 * @param event - the input whose original target also needs to be checked, if available.
 * @returns whether dictation must not start or finish with transcription.
 */
export function dictationBlocked(document: Document, event?: Event): boolean {
  if (document.hidden || !document.hasFocus()) return true
  const Element = document.defaultView?.Element
  if (document.activeElement?.closest(TERMINAL) || (Element && event?.composedPath().some(
    target => target instanceof Element && target.matches(TERMINAL),
  ))) return true
  return Array.from(document.querySelectorAll<HTMLElement>(MODAL)).some(visible)
}

/**
 * Create one registry per Client plugin mount.
 * @returns registration and targeted start operations; registration returns its own disposer.
 */
export function createDictation(): {
  register(target: DictationTarget): () => void
  start(document: Document): DictationHold | undefined
} {
  const targets = new Set<DictationTarget>()
  return {
    register(target: DictationTarget): () => void {
      targets.add(target)
      return () => { targets.delete(target) }
    },
    start(document: Document): DictationHold | undefined {
      const candidates = [...targets].flatMap((target) => {
        const anchor = target.anchor()
        return anchor?.ownerDocument === document && visible(anchor) ? [{ target, anchor }] : []
      })
      const focus = document.activeElement
      const focused = focus?.closest(COMPOSER)
      if (!focused && focus?.closest(INTERACTIVE)) return
      const eligible = focused ? candidates.filter(({ anchor }) => anchor.closest(COMPOSER) === focused) : candidates
      if (eligible.length !== 1) return
      const only = eligible[0]
      /* v8 ignore next -- the length check guarantees an element at index 0; this guard is defensive. */
      if (!only) return
      const target = only.target
      const hold = target.start()
      if (!hold) return
      return {
        cancel: hold.cancel,
        finish: () => {
          const anchor = target.anchor()
          if (targets.has(target) && anchor && visible(anchor)) hold.finish()
          else hold.cancel()
        },
      }
    },
  }
}
