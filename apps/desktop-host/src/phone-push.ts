/** Opt-in Web Push for a device login on the running Desktop Relay. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@ocean/ocean-api-gateway'
import type {} from '@ocean/ocean-api-remote-access'
import type {} from '@ocean/ocean-client-connection'
import type {} from '@ocean/ocean-host-webserver'
import { brandString } from '@ocean/ocean-brand'
import type { SessionId } from '@ocean/ocean-session/types'
import webpush from 'web-push'
import { z } from 'zod'

const providers = new Set(['fcm.googleapis.com', 'updates.push.services.mozilla.com', 'web.push.apple.com'])
const subscription = z.object({
  endpoint: z.string().max(2048).refine((value) => {
    if (!URL.canParse(value)) return false
    const url = new URL(value)
    return url.href === value && url.protocol === 'https:' && providers.has(url.hostname)
      && !url.port && !url.username && !url.password && !url.hash
  }),
  keys: z.object({ p256dh: z.base64url().length(87), auth: z.base64url().length(22) }),
})

const worker = `
self.addEventListener('push', event => {
  const messages = self.navigator.language.startsWith('ru')
    ? { done: 'Задача завершена', error: 'Ошибка выполнения', approval: 'Требуется подтверждение', question: 'Агент ждёт ответа' }
    : { done: 'Task completed', error: 'Task failed', approval: 'Approval requested', question: 'An agent has a question' }
  event.waitUntil(self.registration.showNotification('Ocean', { body: messages[event.data.text()] }))
})
self.addEventListener('notificationclick', event => {
  event.notification.close()
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(windows => {
    const app = windows.find(client => new URL(client.url).pathname === '/')
    return app ? app.focus() : self.clients.openWindow('/')
  }))
})
`

type Lease = Extract<Awaited<ReturnType<Context['connection']['admitTransport']>>, { peer: object }>
type Phone = { lease: Lease; target: webpush.PushSubscription }

/**
 * @param ctx - Booted Desktop context.
 * @param origin - HTTPS authority configured by Desktop.
 * @returns Release all retained device logins when the tunnel closes.
 */
export function installPhonePush(ctx: Context, origin: string): () => Promise<void> {
  const keys = webpush.generateVAPIDKeys()
  const phones = new Set<Phone>()
  let generation = 0
  const clear = async (): Promise<void> => {
    generation++
    const previous = [...phones]
    phones.clear()
    await Promise.all(previous.map(phone => phone.lease.release()))
  }
  const release = (phone: Phone): void => {
    phones.delete(phone)
    void phone.lease.release().catch(() => { ctx.logger('desktop-push').warn('Phone notification cleanup failed') })
  }
  ctx.effect(() => clear, 'desktop: phone push leases')
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact', path: '/connect/phone-worker.js',
    resource: () => Promise.resolve(new Response(worker, {
      headers: { 'content-type': 'text/javascript', 'cache-control': 'no-store' },
    })),
  }))
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact', path: '/connect/phone-push',
    handler: async (req, res) => {
      const finish = (status: number, body = ''): void => { res.writeHead(status, { 'cache-control': 'no-store' }); res.end(body) }
      if (req.method !== 'POST' || req.headers.origin !== origin || req.headers['content-type'] !== 'application/json') { finish(403); return }
      const started = generation
      const lease = await ctx.connection.admitTransport(req, false)
      if ('rejection' in lease) { finish(lease.rejection); return }
      let retained = false
      try {
        const { peer } = lease
        if (peer.principal.kind !== 'remote-device' || !ctx.connection.devicePeerScopes?.(peer)?.includes('sessions:read')) {
          finish(403)
          return
        }
        let body = ''
        req.setEncoding('utf8')
        const chunks: AsyncIterable<string> = req
        for await (const chunk of chunks) {
          body += chunk
          if (body.length > 4096) { finish(413); return }
        }
        if (started !== generation || peer.signal.aborted || res.destroyed) { finish(401); return }
        const current = [...phones].find(phone => ctx.connection.sharesDeviceSession?.(phone.lease.peer, peer))
        if (body === '"status"') { finish(200, JSON.stringify({ key: keys.publicKey, enabled: !!current })); return }
        let parsed: unknown
        try { parsed = JSON.parse(body) }
        catch (_error) { finish(400); return }
        const input = subscription.nullable().safeParse(parsed)
        if (!input.success) { finish(400); return }
        if (current) release(current)
        if (input.data) {
          const phone = { lease, target: input.data }
          phones.add(phone)
          retained = true
          peer.signal.addEventListener('abort', () => { phones.delete(phone) }, { once: true })
        }
        finish(204)
      } finally {
        if (!retained) await lease.release()
      }
    },
  }))
  const notify = (id: SessionId, kind: 'done' | 'error' | 'approval' | 'question'): void => {
    for (const phone of phones) {
      const { peer } = phone.lease
      const action = kind === 'approval' || kind === 'question' ? 'pendingInteractions/observe' : 'session/follow'
      if (peer.signal.aborted || ctx.remoteAccess.decideForPeer(peer, { action, resources: [{ kind: 'session', id }] }).kind !== 'allow') continue
      void webpush.sendNotification(phone.target, kind, {
        TTL: 120, timeout: 10000, vapidDetails: { ...keys, subject: origin },
      }).catch((error: unknown) => {
        if (error instanceof webpush.WebPushError && [404, 410].includes(error.statusCode)) {
          release(phone)
        } else ctx.logger('desktop-push').warn('Phone notification delivery failed')
      })
    }
  }
  ctx.on('session/event', (session, event) => {
    if (event.type !== 'turn/end') return
    const reason = event.data.reason.kind
    if (reason === 'completed') notify(session.id, 'done')
    if (reason === 'error' || reason === 'blocked' || reason === 'max-tokens') notify(session.id, 'error')
  })
  ctx.inject(['typertGateway', 'remoteAccess'], (scope) => {
    const gateway = scope.typertGateway
    let seen = new Set(gateway.getPendingInteractions().map(item => item.id))
    scope.effect(() => {
      const changes = gateway.onPendingInteractionsChanged(() => {
        const pending = gateway.getPendingInteractions()
        const previous = seen
        seen = new Set(pending.map(item => item.id))
        for (const item of pending) {
          if (previous.has(item.id)) continue
          const id = brandString<SessionId>(item.sessionId)
          if (item.event === 'approval/request') notify(id, 'approval')
          if (item.event === 'user-questions/request') notify(id, 'question')
        }
      })
      return () => { changes.dispose() }
    })
  })
  return clear
}
