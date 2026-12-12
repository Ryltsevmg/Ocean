/** Main-process storage for saved Sidebar browser logins. */
import { mkdir, readFile, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { withFileLock, writeFileAtomic } from '@ocean/ocean-atomic-write'
import { HarnessError } from '@ocean/ocean-error'
import Papa from 'papaparse'
import { z } from 'zod'
import { hasProtectedStorage, type DesktopSecretStorage } from './secret-storage.ts'

function isHttpsOrigin(value: string): boolean {
  const url = URL.parse(value)
  return url?.protocol === 'https:' && url.origin === value
}

const loginSchema = z.strictObject({
  scope: z.string().min(1), origin: z.string().refine(isHttpsOrigin), username: z.string(), password: z.string().min(1),
})
const eventSchema = loginSchema.pick({ scope: true, origin: true }).extend({
  time: z.number(), action: z.enum(['save-login', 'fill-login', 'remove-login']),
})
const fileSchema = z.strictObject({ version: z.literal(1), logins: z.array(loginSchema), activity: z.array(eventSchema).default([]) })
type Vault = z.infer<typeof fileSchema>
type Login = z.infer<typeof loginSchema>

/** Storage errors safe to report without any part of the credential or decrypted file. */
export class BrowserPasswordStoreError extends HarnessError {
  declare readonly code: 'BROWSER_PASSWORD_UNAVAILABLE' | 'BROWSER_PASSWORD_INVALID' | 'BROWSER_PASSWORD_READ' | 'BROWSER_PASSWORD_WRITE'
  /** @param code - Failure category reported to the requesting browser window. */
  constructor(code: BrowserPasswordStoreError['code']) {
    super(code, code)
  }
}

/** Stores credentials under Electron userData, isolated by browser profile and exact HTTPS origin. */
export class BrowserPasswordStore {
  private readonly path: string

  /**
   * @param userData - Electron userData directory.
   * @param secrets - Operating-system encryption provider.
   * @param platform - Platform whose keyring policy applies. Defaults to the running platform.
   */
  constructor(userData: string, private readonly secrets: DesktopSecretStorage, private readonly platform = process.platform) {
    this.path = join(userData, 'desktop', 'browser-passwords.enc')
  }

  /** Whether the operating system can protect browser passwords. */
  get available(): boolean { return hasProtectedStorage(this.secrets, this.platform) }

  /**
   * @param scope - Storage partition assigned to the guest by Desktop.
   * @param origin - Canonical HTTPS origin of the current guest document.
   * @returns Saved usernames for that document, including the empty name for password-only logins.
   */
  async list(scope: string, origin: string): Promise<string[]> {
    this.check(scope, origin)
    return (await this.load()).logins.filter(login => login.scope === scope && login.origin === origin).map(login => login.username)
  }

  /**
   * @param scope - Storage partition assigned to the guest by Desktop.
   * @param origin - Canonical HTTPS origin of the current guest document.
   * @param username - Exact account selected by the user.
   * @returns Its password for main-process filling, or undefined if the account was removed.
   */
  async read(scope: string, origin: string, username: string): Promise<string | undefined> {
    this.check(scope, origin)
    const { logins } = await this.load()
    return logins.find(login => login.scope === scope && login.origin === origin && login.username === username)?.password
  }

  /**
   * @param scope - Storage partition assigned to the guest by Desktop.
   * @param origin - Canonical HTTPS origin of the current guest document.
   * @param username - Account name; an empty name designates a password-only login.
   * @param password - Password supplied with the user's consent.
   * @returns After the account has been inserted or replaced.
   */
  async save(scope: string, origin: string, username: string, password: string): Promise<void> {
    if (password.length === 0) throw new BrowserPasswordStoreError('BROWSER_PASSWORD_INVALID')
    await this.change(scope, origin, username, password)
  }

  /**
   * @param scope - Storage partition assigned to the guest by Desktop.
   * @param origin - Canonical HTTPS origin of the current guest document.
   * @param username - Exact account to forget.
   * @returns After removal. An absent account has no effect.
   */
  async remove(scope: string, origin: string, username: string): Promise<void> {
    await this.change(scope, origin, username, undefined)
  }

  private check(scope: string, origin: string): void {
    if (!scope || !isHttpsOrigin(origin)) throw new BrowserPasswordStoreError('BROWSER_PASSWORD_INVALID')
    if (!this.available) throw new BrowserPasswordStoreError('BROWSER_PASSWORD_UNAVAILABLE')
  }

  /** @param scope - Owned partition. @returns Only the visible account and activity fields. */
  async metadata(scope: string) {
    const data = await this.load()
    return {
      logins: data.logins.filter(row => row.scope === scope).map(({ origin, username }) => ({ origin, username })),
      activity: data.activity.filter(row => row.scope === scope).map(({ origin, time, action }) => ({ origin, time, action })),
    }
  }

  /** @param scope - Owned partition. @returns After clearing just this profile's activity. */
  async clearActivity(scope: string): Promise<void> {
    await this.update((data) => { data.activity = data.activity.filter(row => row.scope !== scope) })
  }

  /** @param scope - Owned partition. @param origin - HTTPS site. @param action - Completed password action.
   * @returns After retaining the latest 100 actions for this profile.
   */
  async record(scope: string, origin: string, action: Vault['activity'][number]['action']): Promise<void> {
    this.check(scope, origin)
    await this.update((data) => {
      let count = 0
      data.activity.unshift({ scope, origin, time: Date.now(), action })
      data.activity = data.activity.filter(row => row.scope !== scope || ++count <= 100)
    })
  }

  /** @param scope - Owned partition. @param csv - User-selected Chrome export.
   * @returns Number of newly inserted accounts. Existing passwords are never overwritten.
   */
  async importCsv(scope: string, csv: string): Promise<number> {
    const parsed = Papa.parse<string[]>(csv, { delimiter: ',', skipEmptyLines: true })
    const header = parsed.data.shift() ?? []
    const [site, user, secret] = ['url', 'username', 'password'].map(name => header.indexOf(name))
    if (!scope || parsed.errors.length || site === undefined || user === undefined || secret === undefined ||
      Math.min(site, user, secret) < 0 || new Set(header).size !== header.length) {
      throw new BrowserPasswordStoreError('BROWSER_PASSWORD_INVALID')
    }
    let added = 0
    await this.update((data) => {
      const key = (row: Login): string => JSON.stringify([row.scope, row.origin, row.username])
      const known = new Set(data.logins.map(key))
      for (const row of parsed.data) {
        const url = URL.parse(row[site] ?? '')
        const username = row[user]
        const password = row[secret]
        if (row.length !== header.length || url?.protocol !== 'https:' || url.username || url.password ||
          username === undefined || username.length > 4096 || !password || password.length > 65536) continue
        const login = { scope, origin: url.origin, username, password }
        if (known.has(key(login))) continue
        known.add(key(login))
        data.logins.push(login)
        added++
      }
      return added > 0
    })
    return added
  }

  private async load(): Promise<Vault> {
    if (!this.available) throw new BrowserPasswordStoreError('BROWSER_PASSWORD_UNAVAILABLE')
    let bytes: Buffer
    try { bytes = await readFile(this.path) } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { version: 1, logins: [], activity: [] }
      throw new BrowserPasswordStoreError('BROWSER_PASSWORD_READ')
    }
    try {
      const raw: unknown = JSON.parse(this.secrets.decryptString(bytes))
      return fileSchema.parse(raw)
    } catch (_error) {
      // Decryption, JSON and validation diagnostics may contain credential material.
      throw new BrowserPasswordStoreError('BROWSER_PASSWORD_INVALID')
    }
  }

  private async change(scope: string, origin: string, username: string, password: string | undefined): Promise<void> {
    this.check(scope, origin)
    await this.update((data) => {
      const existing = data.logins
      data.logins = existing.filter(login => login.scope !== scope || login.origin !== origin || login.username !== username)
      if (password !== undefined) data.logins.push({ scope, origin, username, password })
      else if (existing.length === data.logins.length) return false
      return true
    })
  }

  private async update(edit: (data: Vault) => boolean | void): Promise<void> {
    try {
      await mkdir(dirname(this.path), { recursive: true, mode: 0o700 })
      await withFileLock(this.path, async () => {
        const data = await this.load()
        if (edit(data) === false) return
        if (!data.logins.length && !data.activity.length) {
          await rm(this.path, { force: true })
          return
        }
        let bytes: Buffer
        try { bytes = this.secrets.encryptString(JSON.stringify(data)) } catch (_error) {
          // The keyring may echo its plaintext input when it fails.
          throw new BrowserPasswordStoreError('BROWSER_PASSWORD_UNAVAILABLE')
        }
        await writeFileAtomic(this.path, bytes, { mode: 0o600 })
      })
    } catch (error) {
      if (error instanceof BrowserPasswordStoreError) throw error
      throw new BrowserPasswordStoreError('BROWSER_PASSWORD_WRITE')
    }
  }
}
