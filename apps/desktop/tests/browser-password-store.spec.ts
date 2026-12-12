import { randomBytes } from 'node:crypto'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { BrowserPasswordStore } from '../src/browser-password-store.ts'

const origin = 'https://login.example'
const partition = 'workspace-one'
const username = 'fixture-user'
const password = 'fixture-password'
const roots: string[] = []

afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { force: true, recursive: true }))) })

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'ocean-browser-logins-'))
  roots.push(root)
  const records = new Map<string, string>()
  const secrets = {
    isEncryptionAvailable: vi.fn(() => true),
    getSelectedStorageBackend: vi.fn(() => 'gnome_libsecret'),
    encryptString: vi.fn((value: string) => {
      const bytes = randomBytes(32)
      records.set(bytes.toString('hex'), value)
      return bytes
    }),
    decryptString: vi.fn((bytes: Buffer) => {
      const value = records.get(bytes.toString('hex'))
      if (value === undefined) throw new Error('test keyring cannot decrypt')
      return value
    }),
  }
  const open = () => new BrowserPasswordStore(root, secrets, 'linux')
  return { root, path: join(root, 'desktop', 'browser-passwords.enc'), secrets, store: open(), open }
}

it('reopens the encrypted file with usernames and passwords scoped to the original partition, host and port', async () => {
  const { root, path, store, secrets } = await fixture()
  await store.save(partition, origin, username, password)
  const bytes = await readFile(path)
  expect(bytes).toEqual(secrets.encryptString.mock.results[0]!.value)
  expect(bytes.includes(password)).toBe(false)
  if (process.platform !== 'win32') expect((await stat(path)).mode & 0o777).toBe(0o600)
  const reopened = new BrowserPasswordStore(root, secrets, 'darwin')
  expect(await reopened.list(partition, origin)).toEqual([username])
  expect(await reopened.read(partition, origin, username)).toBe(password)
  for (const [scope, site] of [
    ['workspace-two', origin], [partition, origin + ':8443'], [partition, 'https://sub.login.example'],
  ] as const) {
    expect(await reopened.list(scope, site)).toEqual([])
    expect(await reopened.read(scope, site, username)).toBeUndefined()
    await reopened.remove(scope, site, username)
  }
  expect(await reopened.read(partition, origin, username)).toBe(password)
})

it('preserves independent accounts across concurrent edits and removes only the named account', async () => {
  const { path, store, open } = await fixture()
  await Promise.all([store.save(partition, origin, username, password), open().save(partition, origin, '', 'second')])
  expect((await store.list(partition, origin)).sort()).toEqual(['', username])
  await store.save(partition, origin, username, 'replacement')
  expect(await store.read(partition, origin, username)).toBe('replacement')
  await store.remove(partition, origin, username)
  expect(await store.list(partition, origin)).toEqual([''])
  expect(await store.read(partition, origin, '')).toBe('second')
  await store.remove(partition, origin, '')
  await store.remove(partition, origin, '')
  await expect(readFile(path)).rejects.toMatchObject({ code: 'ENOENT' })
})

it('requires a canonical HTTPS origin for every operation', async () => {
  const { store, secrets } = await fixture()
  for (const site of ['http://login.example', origin + '/login', origin + '/', 'https://u@other.example', 'file:///tmp/test', '']) {
    const invalid = { code: 'BROWSER_PASSWORD_INVALID' }
    await expect(store.save(partition, site, username, password)).rejects.toMatchObject(invalid)
    await expect(store.list(partition, site)).rejects.toMatchObject(invalid)
    await expect(store.read(partition, site, username)).rejects.toMatchObject(invalid)
    await expect(store.remove(partition, site, username)).rejects.toMatchObject(invalid)
  }
  await expect(store.save('', origin, username, password)).rejects.toMatchObject({ code: 'BROWSER_PASSWORD_INVALID' })
  await expect(store.save(partition, origin, username, '')).rejects.toMatchObject({ code: 'BROWSER_PASSWORD_INVALID' })
  expect(secrets.encryptString).not.toHaveBeenCalled()
})

it('refuses basic_text, unknown and unavailable keyrings for both saves and reads', async () => {
  const { store, secrets } = await fixture()
  await store.save(partition, origin, username, password)
  for (const [available, backend] of [[true, 'basic_text'], [true, 'unknown'], [false, 'kwallet6']] as const) {
    secrets.isEncryptionAvailable.mockReturnValue(available)
    secrets.getSelectedStorageBackend.mockReturnValue(backend)
    expect(store.available).toBe(false)
    const unavailable = { code: 'BROWSER_PASSWORD_UNAVAILABLE' }
    await expect(store.save(partition, origin, username, password)).rejects.toMatchObject(unavailable)
    await expect(store.read(partition, origin, username)).rejects.toMatchObject(unavailable)
  }
  expect(secrets.encryptString).toHaveBeenCalledTimes(1)
  expect(secrets.decryptString).not.toHaveBeenCalled()
})

it('leaves the encrypted file intact and redacts provider errors', async () => {
  const { store, path, secrets } = await fixture()
  await store.save(partition, origin, username, password)
  const original = await readFile(path)
  secrets.encryptString.mockImplementationOnce((value) => { throw new Error(value) })
  const failed = store.save(partition, origin, username, 'changed')
  await expect(failed).rejects.toMatchObject({ name: 'BrowserPasswordStoreError', message: 'BROWSER_PASSWORD_UNAVAILABLE' })
  await expect(failed).rejects.not.toHaveProperty('cause')
  expect(await readFile(path)).toEqual(original)
  expect(await store.read(partition, origin, username)).toBe(password)
  for (const invalid of ['unreadable', '{"version": 9}', 'not valid json']) {
    const bytes = invalid === 'unreadable' ? Buffer.from(invalid) : secrets.encryptString(invalid)
    await writeFile(path, bytes)
    await expect(store.save(partition, origin, username, password)).rejects.toMatchObject({ message: 'BROWSER_PASSWORD_INVALID' })
    expect(await readFile(path)).toEqual(bytes)
  }
})

it('imports only new HTTPS accounts and isolates activity and account metadata', async () => {
  const { store, open } = await fixture()
  const csv = ['name,url,username,password,note', ...[origin, origin, 'http://example.org'].map(site =>
    ['test', site, username, password, ''].join(','))].join('\n')
  expect(await store.importCsv(partition, csv)).toBe(1)
  expect(await open().importCsv(partition, csv)).toBe(0)
  await store.record(partition, origin, 'fill-login')
  const metadata = await open().metadata(partition)
  const time = metadata.activity[0]?.time
  expect(typeof time).toBe('number')
  expect(metadata).toEqual({ logins: [{ origin, username }], activity: [{ origin, time, action: 'fill-login' }] })
  expect(await store.metadata('other')).toEqual({ logins: [], activity: [] })
  await store.clearActivity(partition)
  expect((await store.metadata(partition)).activity).toEqual([])
  expect(await store.read(partition, origin, username)).toBe(password)
})
