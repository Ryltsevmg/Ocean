/** A private device administrator issues one scoped grant only when Desktop requests a phone code. */
import { createServer } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { encode } from 'uqr'
import { expect, it, onTestFinished } from 'vitest'
import { phoneCode } from '../src/remote-phone.ts'

const grant = `${'a'.repeat(8)}-aaaa-4aaa-8aaa-${'a'.repeat(12)}.${'B'.repeat(43)}`
const address = 'https://computer.example/ocean/'
const expiresAt = Date.now() + 90_000

async function fixture(value: object, status = 200) {
  const directory = await mkdtemp(join(tmpdir(), 'oc-'))
  const socket = join(directory, 'admin.sock')
  const commands: unknown[] = []
  const server = createServer((req, res) => {
    let body = ''
    req.setEncoding('utf8')
    req.on('data', (data: string) => { body += data })
    req.on('end', () => {
      commands.push(JSON.parse(body))
      res.writeHead(status)
      res.end(JSON.stringify({ result: value }))
    })
  })
  onTestFinished(async () => {
    server.close()
    await rm(directory, { recursive: true, force: true })
  })
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(socket, resolve) })
  return { commands, socket }
}

it.skipIf(process.platform === 'win32')('returns only pixels, address and expiry for a phone on this computer', async () => {
  const { socket, commands } = await fixture({ address, grant, expiresAt })
  const result = await phoneCode(socket)
  expect(commands).toEqual([{ action: 'pair', label: 'Ocean Mobile', ttlSeconds: 120, scopes: ['sessions:read', 'sessions:write'] }])
  await phoneCode(socket, true)
  expect(commands[1]).toMatchObject({ scopes: ['sessions:read', 'sessions:write', 'files:read'] })
  expect(result).toEqual({ address, expiresAt, rows: encode(`${address}#pair=${grant}`, { border: 4, ecc: 'L' }).data })
})

it.skipIf(process.platform === 'win32')('refuses an expired, unavailable, malformed or non-HTTPS invitation', async () => {
  for (const value of [{ address, grant, expiresAt: 1 }, { address, grant: 'bad', expiresAt },
    { address: 'http://computer.example/', grant, expiresAt }, { address, grant, expiresAt, padding: 'x'.repeat(9000) }]) {
    expect(await phoneCode((await fixture(value)).socket)).toBeUndefined()
  }
  expect(await phoneCode((await fixture({ address, grant, expiresAt }, 403)).socket)).toBeUndefined()
  expect(await phoneCode('admin.sock')).toBeUndefined()
  expect(await phoneCode(join(tmpdir(), 'absent-ocean-admin.sock'))).toBeUndefined()
})
