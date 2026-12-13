/** A device subscription retains its own login and sends only event categories. */
import { Context } from '@deepseek-ai/cordis'
import type { WebRoute } from '@ocean/ocean-host-webserver'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { randomBytes } from 'node:crypto'
import webpush from 'web-push'
import { expect, it, onTestFinished, vi } from 'vitest'
import { installPhonePush } from '../src/phone-push.ts'

it('restricts push to an authorized phone, ignores historical prompts and stops with Relay', async () => {
  const ctx = new Context()
  const pending = [{ id: 'old', sessionId: 'one', event: 'approval/request' }]
  let changed: () => void = () => { throw new Error('No pending listener') }
  let allowed = true
  const stop = new AbortController()
  const send = vi.spyOn(webpush, 'sendNotification').mockResolvedValue({ statusCode: 201, headers: {}, body: '' })
  const server = createServer()
  onTestFinished(async () => {
    send.mockRestore()
    server.close()
    server.closeAllConnections()
    await ctx.fiber.dispose()
  })
  ctx.provide('webServer', {
    register(route: WebRoute) {
      if (route.path === '/connect/phone-push') server.on('request', (req, res) => { void route.handler(req, res) })
      return () => {}
    },
  } as never)
  ctx.provide('connection', {
    admitTransport: () => ({ peer: { principal: { kind: 'remote-device' }, signal: stop.signal }, release: () => Promise.resolve() }),
    devicePeerScopes: () => ['sessions:read'], sharesDeviceSession: () => true,
  } as never)
  ctx.provide('remoteAccess', { decideForPeer: () => ({ kind: allowed ? 'allow' : 'deny' }) } as never)
  ctx.provide('typertGateway', {
    getPendingInteractions: () => pending,
    onPendingInteractionsChanged(listener: () => void) {
      changed = listener
      return { dispose: () => {} }
    },
  } as never)
  const origin = 'https://relay.example'
  const clear = installPhonePush(ctx, origin)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Missing server port')
  const post = (body: unknown, source = origin) => fetch(`http://127.0.0.1:${address.port}/connect/phone-push`, {
    method: 'POST', headers: { origin: source, 'content-type': 'application/json' }, body: JSON.stringify(body),
  })
  const keys = { p256dh: webpush.generateVAPIDKeys().publicKey, auth: randomBytes(16).toString('base64url') }
  const phone = { endpoint: 'https://web.push.apple.com/test', keys }
  expect((await post(phone, 'https://elsewhere.example')).status).toBe(403)
  expect((await post({ endpoint: 'https://other.example/', keys })).status).toBe(400)
  expect((await post(phone)).status).toBe(204)
  changed()
  expect(send).not.toHaveBeenCalled()
  pending.push({ id: 'new', sessionId: 'one', event: 'approval/request' })
  changed()
  changed()
  const turn = (kind: string): void => {
    ctx.emit('session/event', { id: 'one' } as never, { type: 'turn/end', data: { reason: { kind } } } as never)
  }
  turn('aborted')
  turn('completed')
  turn('error')
  allowed = false
  turn('completed')
  allowed = true
  await clear()
  turn('completed')
  expect(send.mock.calls.map(call => call[1])).toEqual(['approval', 'done', 'error'])
})
