/** Read-only hit testing in the active local guest. No page text or form values cross into the draft. */
interface Guest extends HTMLElement {
  getURL(): string
  executeJavaScript(source: string, userGesture: boolean): Promise<unknown>
  capturePage(): Promise<{ toDataURL(): string }>
}

interface Hit {
  selector: string
  left: number
  top: number
  width: number
  height: number
}

// Serialized into the guest. Keep this function self-contained.
function hitTest(x: number, y: number): Hit | undefined {
  const element = document.elementFromPoint(x * innerWidth, y * innerHeight)
  if (!element) return
  const path: string[] = []
  for (let node: Element | null = element; node && path.length < 24; node = node.parentElement) {
    let index = 1
    for (let sibling = node.previousElementSibling; sibling; sibling = sibling.previousElementSibling) index++
    path.unshift(node.localName + ':nth-child(' + String(index) + ')')
  }
  const rect = element.getBoundingClientRect()
  const left = Math.max(0, rect.left / innerWidth)
  const top = Math.max(0, rect.top / innerHeight)
  return {
    selector: path.join(' > '), left, top,
    width: Math.min(1, rect.right / innerWidth) - left,
    height: Math.min(1, rect.bottom / innerHeight) - top,
  }
}

function validHit(value: unknown): value is Hit {
  if (typeof value !== 'object' || value === null || !('selector' in value)
    || typeof value.selector !== 'string' || value.selector.length > 1536
    || !/^[a-z][a-z0-9-]*:nth-child\([1-9]\d*\)(?: > [a-z][a-z0-9-]*:nth-child\([1-9]\d*\))*$/i.test(value.selector)) return false
  return 'left' in value && 'top' in value && 'width' in value && 'height' in value
    && [value.left, value.top, value.width, value.height].every(n => typeof n === 'number' && n >= 0 && n <= 1)
    && value.width !== 0 && value.height !== 0
}

/**
 * Bind a selection to a single guest and observed address.
 * @param viewportId - Container owned by the current tab.
 * @param url - Committed address at selection time.
 * @param x - Horizontal fraction of the viewport.
 * @param y - Vertical fraction of the viewport.
 * @returns Validated element geometry and a capture operation for this same guest.
 */
export async function selectElement(
  viewportId: string, url: string, x: number, y: number,
): Promise<Hit & { check(): void; capture(): Promise<File> }> {
  const guest = document.getElementById(viewportId)?.querySelector<Guest>('webview[data-sidebar-browser-frame]')
  if (!guest || ![x, y].every(n => n >= 0 && n < 1)) throw new Error('Missing browser target')
  const check = (): void => {
    if (!guest.isConnected || guest.parentElement?.id !== viewportId || guest.getURL() !== url) throw new Error('Browser target changed')
  }
  check()
  const result = await guest.executeJavaScript('(' + hitTest.toString() + ')(' + String(x) + ',' + String(y) + ')', false)
  check()
  if (!validHit(result)) throw new Error('Invalid browser target')
  return {
    ...result,
    check,
    async capture(): Promise<File> {
      check()
      const image = await guest.capturePage()
      check()
      const data = image.toDataURL()
      const prefix = 'data:image/png;base64,'
      if (!data.startsWith(prefix)) throw new Error('Invalid browser capture')
      const bytes = Uint8Array.from(atob(data.slice(prefix.length)), char => char.charCodeAt(0))
      if (!bytes.length) throw new Error('Empty browser capture')
      return new File([bytes], 'browser.png', { type: 'image/png' })
    },
  }
}
