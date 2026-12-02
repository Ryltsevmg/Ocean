/** Main-process storage for saved Sidebar browser logins. */
import { mkdir, readFile, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { withFileLock, writeFileAtomic } from '@ocean/ocean-atomic-write'
import { HarnessError } from '@ocean/ocean-error'
import { z } from 'zod'
import { hasProtectedStorage, type DesktopSecretStorage } from './secret-storage.ts'

function isHttpsOrigin(value: string): boolean {
  const url = URL.parse(value)
  return url?.protocol === 'https:' && url.origin === value
}

const loginSchema = z.strictObject({
  scope: z.string().min(1), origin: z.string().refine(isHttpsOrigin), username: z.string(), password: z.string().min(1),
})
const fileSchema = z.strictObject({ version: z.literal(1), logins: z.array(loginSchema) })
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
    return (await this.load()).filter(login => login.scope === scope && login.origin === origin).map(login => login.username)
  }

  /**
   * @param scope - Storage partition assigned to the guest by Desktop.
   * @param origin - Canonical HTTPS origin of the current guest document.
   * @param username - Exact account selected by the user.
   * @returns Its password for main-process filling, or undefined if the account was removed.
   */
  async read(scope: string, origin: string, username: string): Promise<string | undefined> {
    this.check(scope, origin)
    return (await this.load()).find(login => login.scope === scope && login.origin === origin && login.username === username)?.password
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

  private async load(): Promise<Login[]> {
    let bytes: Buffer
    try { bytes = await readFile(this.path) } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw new BrowserPasswordStoreError('BROWSER_PASSWORD_READ')
    }
    try {
      const raw: unknown = JSON.parse(this.secrets.decryptString(bytes))
      return fileSchema.parse(raw).logins
    } catch (_error) {
      // Decryption, JSON and validation diagnostics may contain credential material.
      throw new BrowserPasswordStoreError('BROWSER_PASSWORD_INVALID')
    }
  }

  private async change(scope: string, origin: string, username: string, password: string | undefined): Promise<void> {
    this.check(scope, origin)
    try {
      await mkdir(dirname(this.path), { recursive: true, mode: 0o700 })
      await withFileLock(this.path, async () => {
        const existing = await this.load()
        const logins = existing.filter(login => login.scope !== scope || login.origin !== origin || login.username !== username)
        if (password !== undefined) logins.push({ scope, origin, username, password })
        else if (existing.length === logins.length) return
        if (logins.length === 0) {
          await rm(this.path)
          return
        }
        let bytes: Buffer
        try { bytes = this.secrets.encryptString(JSON.stringify({ version: 1, logins })) } catch (_error) {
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
