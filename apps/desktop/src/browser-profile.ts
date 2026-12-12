/** Human-initiated password actions for the main document of a private Sidebar guest. */
import type { WebContents } from 'electron'
import { z } from 'zod'
import type { DesktopBrowserProfileRequest, DesktopBrowserProfileResult } from '@ocean/ocean-client-ui-sidebar-browser/types'
import { BrowserPasswordStoreError, type BrowserPasswordStore } from './browser-password-store.ts'

const origin = z.string().max(2048)
const account = { origin, username: z.string().max(4096) }
const requestSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('manage'), operation: z.enum(['sites', 'vault', 'import', 'clear-log', 'allow', 'block']) }),
  z.strictObject({ action: z.literal('forget-account'), ...account }),
  z.strictObject({ action: z.literal('forget-site'), domain: z.string().min(1).max(253) }),
  z.strictObject({ action: z.literal('detect-login'), origin }),
  z.strictObject({ action: z.literal('clear-site-data') }),
  z.strictObject({ action: z.literal('list-logins'), origin }),
  z.strictObject({ action: z.literal('save-login'), origin }),
  z.strictObject({ action: z.literal('fill-login'), ...account }),
  z.strictObject({ action: z.literal('remove-login'), ...account }),
])

/** @param value - Untrusted IPC input. @returns a recognized profile operation or undefined. */
export function parseBrowserProfileRequest(value: unknown): DesktopBrowserProfileRequest | undefined {
  return requestSchema.safeParse(value).data
}

const login = z.strictObject({ username: account.username, password: z.string().min(1).max(64 * 1024) })
type Credentials = z.infer<typeof login>

// This function runs only in the isolated Chromium world of the top-level guest.
function useLoginForm(expectedOrigin: string, saved?: Credentials, activationId?: string, detectOnly = false): Credentials | boolean {
  if (location.origin !== expectedOrigin || window !== window.top) return false
  if (saved && navigation.activation?.entry.id !== activationId) return false
  const visible = (field: HTMLInputElement): boolean => field.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
  const writable = (field: HTMLInputElement): boolean => !field.readOnly && !field.matches(':disabled')
  const getPassword = (): HTMLInputElement | undefined => {
    const fields = Array.from(document.querySelectorAll<HTMLInputElement>('input[type="password"]'))
      .filter(field => visible(field) && writable(field))
    const password = fields[0]
    if (fields.length !== 1 || password === undefined) return undefined
    if (/(?:^|\s)(?:new-password|one-time-code|cc-\S+)(?:\s|$)/i.test(password.autocomplete)) return undefined
    const form = password.form
    if (form && new URL(form.action, document.baseURI).origin !== expectedOrigin) return undefined
    return password
  }
  const password = getPassword()
  if (!password) return false
  if (detectOnly) return true
  const groupOf = (field: HTMLInputElement): HTMLElement | null => field.form ?? field.closest('fieldset') ?? field.parentElement
  const group = groupOf(password)
  const siblings = Array.from(document.querySelectorAll('input')).filter(field => groupOf(field) === group &&
    ['text', 'email', 'tel'].includes(field.type) && !/password|one-time-code|cc-/i.test(field.autocomplete) && visible(field))
  const username = siblings.find(field => field.autocomplete.split(' ').includes('username'))
    ?? siblings.findLast(field => (writable(field) || field.value !== '') &&
      Boolean(field.compareDocumentPosition(password) & Node.DOCUMENT_POSITION_FOLLOWING))
  if (!saved) return { username: username?.value ?? '', password: password.value }
  const fill = (field: HTMLInputElement, value: string): void => {
    field.value = value
    field.dispatchEvent(new Event('input', { bubbles: true }))
    field.dispatchEvent(new Event('change', { bubbles: true }))
  }
  if (username && username.value !== saved.username) {
    if (!writable(username)) return false
    fill(username, saved.username)
  }
  const current = getPassword()
  if (!current || groupOf(current) !== group || (username && username.value !== saved.username)) return false
  fill(current, saved.password)
  return current.isConnected && current.value === saved.password
}

/** @param guest - authenticated lease's guest. @param scope - main-owned partition.
 * @param request - menu operation, pinned to the origin displayed to the person.
 * @param store - operating-system protected password storage.
 * @param isCurrent - whether the lease remains live, private and owned by the sender.
 * @returns account metadata or a localized UI result, never a password.
 */
export async function runLoginAction(guest: WebContents, scope: string,
  request: Exclude<DesktopBrowserProfileRequest, { action: 'clear-site-data' | 'manage' | 'forget-account' | 'forget-site' }>, store: BrowserPasswordStore,
  isCurrent: () => boolean): Promise<DesktopBrowserProfileResult> {
  const current = (): boolean => {
    if (!isCurrent() || guest.isDestroyed() || guest.isLoadingMainFrame()) return false
    const url = URL.parse(guest.getURL())
    return url?.protocol === 'https:' && url.origin === request.origin && !url.username && !url.password
  }
  const accessForm = async (saved?: Credentials, activationId?: string, detectOnly = false): Promise<unknown> => {
    if (!current()) return false
    const args = [request.origin, saved, activationId, detectOnly]
    return guest.executeJavaScriptInIsolatedWorld(1001, [{ code: `(${useLoginForm.toString()})(...${JSON.stringify(args)})` }])
  }
  try {
    if (!current()) return { status: 'changed' }
    if (!store.available) return { status: 'unavailable' }
    switch (request.action) {
      case 'detect-login': {
        const visible = await accessForm(undefined, undefined, true)
        return { status: 'ok', formVisible: current() && visible === true }
      }
      case 'save-login': {
        const captured = login.safeParse(await accessForm())
        if (!current()) return { status: 'changed' }
        if (!captured.success) return { status: 'form' }
        await store.save(scope, request.origin, captured.data.username, captured.data.password)
        break
      }
      case 'fill-login': {
        const activationId: unknown = await guest.executeJavaScriptInIsolatedWorld(1001, [{ code: 'navigation.activation?.entry.id' }])
        if (typeof activationId !== 'string' || !current()) return { status: 'changed' }
        const password = await store.read(scope, request.origin, request.username)
        if (!current() || password === undefined) return { status: 'changed' }
        if (await accessForm({ username: request.username, password }, activationId) !== true) {
          return { status: current() ? 'form' : 'changed' }
        }
        return { status: 'ok' }
      }
      case 'remove-login':
        await store.remove(scope, request.origin, request.username)
        break
      case 'list-logins':
        break
    }
    const accounts = await store.list(scope, request.origin)
    return current() ? { status: 'ok', accounts } : { status: 'changed' }
  } catch (error) {
    // Guest script and keyring errors may carry private data.
    return { status: error instanceof BrowserPasswordStoreError && error.code === 'BROWSER_PASSWORD_UNAVAILABLE'
      ? 'unavailable' : 'failed' }
  }
}
