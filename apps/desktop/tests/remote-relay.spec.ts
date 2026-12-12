/** On-demand Relay never publishes before Ocean reports the configured HTTPS origin. */
import { chmod, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { DesktopRelay } from '../src/remote-relay.ts'

async function fixture(address = 'https://relay.example/') {
  const root = await mkdtemp(join(tmpdir(), 'oc-'))
  const cli = join(root, 'ocean')
  const relay = new DesktopRelay(root, cli)
  onTestFinished(async () => {
    relay.stop()
    await rm(root, { recursive: true, force: true })
  })
  await writeFile(join(root, 'profile.json'), JSON.stringify({ domain: 'relay.example', server: 'test.proxy.rlwy.net', port: 11878 }))
  await writeFile(cli, `#!/bin/sh\necho "ocean serve: ${address}"\nexec sleep 30\n`, { mode: 0o700 })
  await writeFile(join(root, 'frpc'), '#!/bin/sh\necho "start proxy success"\nexec sleep 30\n', { mode: 0o700 })
  return { relay, root }
}

it('leaves a clean home untouched when no Relay profile is installed', async () => {
  const home = await mkdtemp(join(tmpdir(), 'ocean-relay-clean-'))
  const relay = new DesktopRelay(join(home, '.config', 'ocean-relay'), join(home, 'ocean'))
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
  const { relay } = await fixture()
  expect(await relay.status()).toBe('idle')
  expect(await relay.start()).toBe(true)
  expect(await relay.status()).toBe('active')
  expect(await relay.start()).toBe(true)
  relay.stop()
  expect(await relay.status()).toBe('idle')
})

it.skipIf(process.platform === 'win32')('refuses a mismatched address or a shared profile directory', async () => {
  const { relay, root } = await fixture('https://other.example/')
  expect(await relay.start()).toBe(false)
  expect(await relay.status()).toBe('idle')
  await chmod(root, 0o755)
  expect(await relay.status()).toBeUndefined()
  expect(await relay.start()).toBe(false)
})
