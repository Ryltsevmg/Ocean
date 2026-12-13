/** On-demand Relay never publishes before Ocean reports the configured HTTPS origin. */
import { chmod, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { createServer, get } from 'node:http'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { DesktopRelay } from '../src/remote-relay.ts'

async function fixture(port = 9999) {
  const root = await mkdtemp(join(tmpdir(), 'oc-'))
  const relay = new DesktopRelay(root, () => port)
  onTestFinished(async () => {
    relay.stop()
    await rm(root, { recursive: true, force: true })
  })
  await writeFile(join(root, 'profile.json'), JSON.stringify({ domain: 'relay.example', server: 'test.proxy.rlwy.net', port: 11878 }))
  expect(await relay.prepare()).toEqual({
    OCEAN_DESKTOP_RELAY_URL: 'https://relay.example/', OCEAN_DESKTOP_RELAY_SOCKET: join(root, 'desktop.sock'),
  })
  await writeFile(join(root, 'frpc'), '#!/bin/sh\necho "start proxy success"\nexec sleep 30\n', { mode: 0o700 })
  return { relay, root }
}

it('leaves a clean home untouched when no Relay profile is installed', async () => {
  const home = await mkdtemp(join(tmpdir(), 'ocean-relay-clean-'))
  const relay = new DesktopRelay(join(home, '.config', 'ocean-relay'), () => undefined)
  onTestFinished(async () => {
    relay.stop()
    await rm(home, { recursive: true, force: true })
  })
  expect(await relay.status()).toBeUndefined()
  expect(await relay.start()).toBe(false)
  expect(await relay.status()).toBeUndefined()
  expect(await readdir(home)).toEqual([])
})

it.skipIf(process.platform === 'win32')('starts only on request and stops both sides when the user disconnects', async () => {
  const server = createServer((req, res) => { res.end(req.headers.host) })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  onTestFinished(() => { server.close() })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Missing test listener')
  const { relay } = await fixture(address.port)
  expect(await relay.status()).toBe('idle')
  expect(await relay.start()).toBe(true)
  expect(await relay.status()).toBe('active')
  expect(await relay.start()).toBe(true)
  const read = (host: string) => new Promise<string>((resolve, reject) => {
    get({ hostname: '127.0.0.1', port: 18443, headers: { host }, agent: false }, (res) => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', (chunk: string) => { body += chunk })
      res.on('end', () => { resolve(`${res.statusCode} ${body}`) })
    }).on('error', reject)
  })
  expect(await read('127.0.0.1')).toBe('403 ')
  expect(await read('relay.example')).toBe('200 relay.example')
  relay.stop()
  await expect(read('relay.example')).rejects.toMatchObject({ code: 'ECONNREFUSED' })
  expect(await relay.status()).toBe('idle')
})

it.skipIf(process.platform === 'win32')('refuses a mismatched address or a shared profile directory', async () => {
  const { relay, root } = await fixture()
  await writeFile(join(root, 'profile.json'), JSON.stringify({ domain: 'other.example', server: 'test.proxy.rlwy.net', port: 11878 }))
  expect(await relay.start()).toBe(false)
  expect(await relay.status()).toBeUndefined()
  await chmod(root, 0o755)
  expect(await relay.status()).toBeUndefined()
  expect(await relay.start()).toBe(false)
})
