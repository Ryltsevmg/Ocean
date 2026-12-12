/** Chromium webviews and a loopback site exercise workspace cookies with a disposable Electron profile. */
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { app, BrowserWindow } from 'electron'
import { DesktopBrowserGuests } from '../../lib/types/browser-guests.js'

const [profile, phase] = process.argv.slice(2)
app.setPath('userData', profile)
app.commandLine.appendSwitch('use-mock-keychain')

async function run() {
  await app.whenReady()
  const site = createServer((request, response) => {
    if (request.url === '/sign-in') {
      response.setHeader('Set-Cookie', [
        'remembered=1; HttpOnly; Max-Age=3600; SameSite=Lax; Path=/',
        'temporary=1; HttpOnly; SameSite=Lax; Path=/',
      ])
    }
    response.setHeader('Content-Type', 'text/html')
    response.end((request.headers.cookie ?? '').split('; ').sort().join(' '))
  })
  site.listen(0, '127.0.0.1')
  await once(site, 'listening')
  const origin = `http://127.0.0.1:${site.address().port}`
  const manager = new DesktopBrowserGuests(() => undefined)
  const owner = new BrowserWindow({ show: false, webPreferences: { webviewTag: true, sandbox: true, contextIsolation: true } })
  await owner.loadURL('data:text/html,<main></main>')
  manager.bind(owner, () => () => {})

  async function visit(host, workspace, path, clear = false) {
    const { lease, partition } = manager.acquire(owner.webContents, host, workspace)
    const ready = new Promise(resolve => owner.webContents.once('did-attach-webview', (_event, guest) => {
      guest.once('dom-ready', () => resolve(guest))
    }))
    await owner.webContents.executeJavaScript(`(() => {
      const guest = document.createElement('webview')
      guest.setAttribute('partition', ${JSON.stringify(partition)})
      guest.setAttribute('src', ${JSON.stringify('about:blank#' + lease)})
      document.querySelector('main').replaceChildren(guest)
    })()`)
    const guest = await ready
    await guest.loadURL(origin + path)
    const received = await guest.executeJavaScript('document.body.textContent')
    if (clear) {
      const run = request => manager.runProfile(owner.webContents, lease, request)
      assert.deepEqual(await run({ action: 'manage', operation: 'sites' }), { status: 'ok', sites: ['127.0.0.1'], blocked: false })
      assert.deepEqual(await run({ action: 'forget-site', domain: 'example.test' }), { status: 'changed' })
      assert.deepEqual(await run({ action: 'forget-site', domain: '127.0.0.1' }), { status: 'ok' })
      assert.deepEqual((await run({ action: 'manage', operation: 'sites' })).sites, [])
      assert.deepEqual(await run({ action: 'clear-site-data' }), { status: 'ok' })
    }
    await manager.release(owner.webContents, lease)
    return received
  }

  try {
    if (phase === 'first') {
      await visit('local', 'cwd:/one', '/sign-in')
      assert.equal(await visit('local', 'cwd:/one', '/'), 'remembered=1 temporary=1')
      assert.equal(await visit('local', 'cwd:/two', '/sign-in'), '')
    } else {
      if (phase === 'restart') assert.equal(await visit('local', 'cwd:/one', '/', true), 'remembered=1')
      assert.equal(await visit('local', 'cwd:/one', '/'), '')
      assert.equal(await visit('local', 'cwd:/two', '/'), 'remembered=1')
    }
    assert.equal(await visit('remote', 'cwd:/one', '/'), '')
    console.log(`cookies-verified-${phase}`)
  } finally {
    owner.destroy()
    site.closeAllConnections()
    site.close()
  }
}

run().then(() => app.quit()).catch(error => {
  console.error(error)
  app.exit(1)
})
