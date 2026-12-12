/** Exercise the real Electron guest manager using only fixture keys, credentials and sites. */
import assert from 'node:assert/strict'
import { createCipheriv, createDecipheriv, createHash, randomBytes, X509Certificate } from 'node:crypto'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { app, BrowserWindow, session } from 'electron'
import { DesktopBrowserGuests } from '../../lib/types/browser-guests.js'
import { BrowserPasswordStore } from '../../lib/types/browser-password-store.js'

const [root, phase, origin, other] = process.argv.slice(2)
app.setPath('userData', root)
app.commandLine.appendSwitch('use-mock-keychain')

async function run() {
  await app.whenReady()
  const cert = await readFile(join(root, 'tls-cert.pem'))
  const key = await readFile(join(root, 'tls-key.pem'))
  const trusted = new X509Certificate(cert).fingerprint256
  const fixtureKey = createHash('sha256').update(key).digest()
  const store = new BrowserPasswordStore(root, {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => 'gnome_libsecret',
    encryptString(text) {
      const nonce = randomBytes(12)
      const cipher = createCipheriv('aes-256-gcm', fixtureKey, nonce)
      return Buffer.concat([nonce, cipher.update(text), cipher.final(), cipher.getAuthTag()])
    },
    decryptString(bytes) {
      const cipher = createDecipheriv('aes-256-gcm', fixtureKey, bytes.subarray(0, 12))
      cipher.setAuthTag(bytes.subarray(-16))
      return Buffer.concat([cipher.update(bytes.subarray(12, -16)), cipher.final()]).toString()
    },
  })
  const owner = new BrowserWindow({ show: false, webPreferences: { webviewTag: true, sandbox: true, contextIsolation: true } })
  const contents = owner.webContents
  const manager = new DesktopBrowserGuests(() => undefined)
  try {
    await owner.loadURL('data:text/html,<main></main>')
    manager.bind(owner, () => () => {})
    const { lease, partition } = manager.acquire(contents, 'local', 'cwd:/fixture')
    session.fromPartition(partition).setCertificateVerifyProc((request, done) => {
      done(request.hostname === '127.0.0.1' && new X509Certificate(request.certificate.data).fingerprint256 === trusted ? 0 : -3)
    })
    const attached = new Promise(resolve => contents.once('did-attach-webview', (_event, guest) => {
      guest.once('dom-ready', () => resolve(guest))
    }))
    await contents.executeJavaScript(`(() => {
      const webview = document.createElement('webview')
      webview.partition = ${JSON.stringify(partition)}
      webview.src = ${JSON.stringify('about:blank#' + lease)}
      document.querySelector('main').append(webview)
    })()`)
    const guest = await attached
    async function visit(site) {
      await guest.loadURL(site)
      if (guest.isLoadingMainFrame()) await once(guest, 'did-stop-loading')
      assert.equal(new URL(guest.getURL()).origin, new URL(site).origin)
    }
    await visit(origin)
    const username = 'alice'
    const password = 'example-only'
    const action = (action, options = {}, passwords = store) => manager.runProfile(contents, lease, { action, origin, ...options }, passwords)
    const values = () => guest.executeJavaScript(`[user.value, pass.value, document.body.dataset.submitted === 'yes']`)
    if (phase === 'save') {
      assert.deepEqual(await action('list-logins'), { status: 'ok', accounts: [] })
      for (const purpose of ['one-time-code', 'cc-csc', 'new-password']) {
        await guest.executeJavaScript(`pass.autocomplete = ${JSON.stringify(purpose)}; pass.value = 'fixture-value'`)
        assert.deepEqual(await action('save-login'), { status: 'form' })
      }
      await guest.executeJavaScript(`user.removeAttribute('autocomplete'); pass.autocomplete = 'username'
        user.before(Object.assign(document.createElement('input'), { type: 'checkbox', autocomplete: 'username' }))
        user.value = ${JSON.stringify(username)}; pass.value = ${JSON.stringify(password)}`)
      assert.deepEqual(await action('detect-login'), { status: 'ok', formVisible: true })
      const saved = await action('save-login')
      assert.equal(saved.status, 'ok')
      assert.ok(saved.accounts?.length === 1 && saved.accounts[0] === username)
    } else {
      assert.deepEqual(await values(), ['', '', false])
      assert.deepEqual(await action('list-logins'), { status: 'ok', accounts: [username] })
      const vault = await manager.runProfile(contents, lease, { action: 'manage', operation: 'vault' }, store)
      assert.deepEqual(vault.logins, [{ origin, username }])
      assert.equal(vault.activity[0].action, 'save-login')
      manager.bindAgent(contents, lease, 'fixture-session')
      assert.deepEqual(await action('fill-login', { username }), { status: 'changed' })
      manager.unbindAgent(contents, lease)
      await visit(other)
      assert.deepEqual(await action('fill-login', { username }), { status: 'changed' })
      assert.deepEqual(await action('list-logins', { origin: other }), { status: 'ok', accounts: [] })
      assert.deepEqual(await values(), ['', '', false])
      await visit(origin)
      const reading = Promise.withResolvers()
      const release = Promise.withResolvers()
      const pending = action('fill-login', { username }, {
        available: true, read: async (...args) => {
          reading.resolve()
          await release.promise
          return store.read(...args)
        },
      })
      await reading.promise
      await visit(origin + '/replacement')
      release.resolve()
      assert.deepEqual(await pending, { status: 'changed' })
      assert.deepEqual(await values(), ['', '', false])
      // Login forms may restore their controlled password value when the username changes.
      await guest.executeJavaScript("user.addEventListener('input', () => { pass.value = '' })")
      assert.deepEqual(await action('fill-login', { username }), { status: 'ok' })
      assert.deepEqual(await values(), [username, password, false])
      for (const [type, autocomplete, account] of [
        ['text', 'username', 'bob'], ['text', '', 'carol'], ['email', '', 'dana@example.test'],
      ]) {
        await guest.executeJavaScript(`Object.assign(user, ${JSON.stringify({ type, autocomplete, readOnly: true, value: account })})
          pass.value = 'other-example'`)
        assert.deepEqual(await action('save-login'), { status: 'ok', accounts: [username, account] })
        await guest.executeJavaScript("pass.value = ''")
        assert.deepEqual(await action('fill-login', { username }), { status: 'form' })
        assert.deepEqual(await values(), [account, '', false])
        assert.deepEqual(await action('fill-login', { username: account }), { status: 'ok' })
        assert.deepEqual(await values(), [account, 'other-example', false])
        assert.deepEqual(await action('remove-login', { username: account }), { status: 'ok', accounts: [username] })
      }
      await guest.executeJavaScript(`document.body.innerHTML =
        '<aside><input autocomplete="username" value="other-widget"></aside>' +
        '<section><input id="user"><input id="pass" type="password"></section>'`)
      assert.deepEqual(await action('fill-login', { username }), { status: 'ok' })
      assert.deepEqual(await values(), [username, password, false])
      assert.equal(await guest.executeJavaScript("document.querySelector('aside input').value"), 'other-widget')
      assert.deepEqual(await action('remove-login', { username }), { status: 'ok', accounts: [] })
      await visit(origin)
      assert.deepEqual(await action('fill-login', { username }), { status: 'changed' })
      assert.deepEqual(await values(), ['', '', false])
    }
    await manager.release(contents, lease)
    console.log('browser-passwords-verified-' + phase)
  } finally {
    owner.destroy()
  }
}

run().then(() => app.quit()).catch(error => {
  console.error(error)
  app.exit(1)
})
