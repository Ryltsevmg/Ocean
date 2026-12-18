/** The configured webhook route authenticates, admits once, and persists its replay key. */
import { IncomingMessage as HttpIncomingMessage, ServerResponse as HttpServerResponse, type IncomingMessage, type ServerResponse } from 'node:http'
import { Socket } from 'node:net'
import { describe, expect, it } from 'vitest'
import { MemoryMediaPool } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import { harness } from './harness.ts'

interface Route {
  kind: string
  path: string
  handler: (request: IncomingMessage, response: ServerResponse) => void
}

/** A POST request over an unconnected socket; the route reads no payload from it. */
function request(id: string, dedupe: string): IncomingMessage {
  const req = new HttpIncomingMessage(new Socket())
  req.method = 'POST'
  req.url = `/hooks/schedule/${id}`
  req.headers = { 'x-ocean-webhook-token': 'secret', 'idempotency-key': dedupe, 'content-length': '0' }
  return req
}

/** The real response class over the request double; `end` reports the status instead of writing to a socket. */
function response(req: IncomingMessage, done: (status: number) => void): ServerResponse {
  const res = new HttpServerResponse(req)
  return Object.assign(res, {
    end() {
      done(res.statusCode)
      return res
    },
  })
}

describe('schedule webhook route', () => {
  it('answers a malformed task id with 400 instead of escaping the route', async () => {
    const routes: Route[] = []
    const app = await harness({
      config: { webhooks: [{ id: 'webhook-task', token: 'secret' }] },
      onContext: (ctx) => { ctx.provide('webserver', { register: (route: Route) => { routes.push(route); return () => {} } } as never) },
    })
    const route = routes.find(entry => entry.path === '/hooks/schedule')
    await expect(new Promise<number>((resolve) => { route?.handler(request('%E0%A4%A', 'malformed'), response(request('%E0%A4%A', 'malformed'), resolve)) }))
      .resolves.toBe(400)
    await app.fiber.dispose()
  })

  it('keeps a replay key across a Host restart', async () => {
    const pool = new MemoryMediaPool()
    const firstRoutes: Route[] = []
    const first = await harness({
      pool,
      config: { webhooks: [{ id: 'webhook-task', token: 'secret', dedupeHeader: 'Idempotency-Key' }] },
      onContext: (ctx) => { ctx.provide('webserver', { register: (route: Route) => { firstRoutes.push(route); return () => {} } } as never) },
    })
    const firstRoute = firstRoutes.find(entry => entry.path === '/hooks/schedule')
    const accepted = await new Promise<number>((resolve) => { firstRoute?.handler(request('webhook-task', 'restart'), response(request('webhook-task', 'restart'), resolve)) })
    expect(accepted).not.toBe(401)
    await first.fiber.dispose()
    const secondRoutes: Route[] = []
    const second = await harness({
      pool,
      config: { webhooks: [{ id: 'webhook-task', token: 'secret', dedupeHeader: 'Idempotency-Key' }] },
      onContext: (ctx) => { ctx.provide('webserver', { register: (route: Route) => { secondRoutes.push(route); return () => {} } } as never) },
    })
    const secondRoute = secondRoutes.find(entry => entry.path === '/hooks/schedule')
    const duplicate = await new Promise<number>((resolve) => { secondRoute?.handler(request('webhook-task', 'restart'), response(request('webhook-task', 'restart'), resolve)) })
    expect(duplicate).toBe(409)
    await second.fiber.dispose()
  })

  it('rejects a wrong token and a repeated replay key before running twice', async () => {
    const routes: Route[] = []
    const test = await harness({
      config: { webhooks: [{ id: 'webhook-task', token: 'secret', dedupeHeader: 'Idempotency-Key' }] },
      onContext: (ctx) => { ctx.provide('webserver', { register: (route: Route) => { routes.push(route); return () => {} } } as never) },
    })
    const route = routes.find(entry => entry.path === '/hooks/schedule')
    expect(route).toBeDefined()
    const unauthorized = await new Promise<number>((resolve) => {
      const req = request('webhook-task', 'one')
      ;(req.headers as Record<string, string>)['x-ocean-webhook-token'] = 'wrong'
      route?.handler(req, response(req, resolve))
    })
    expect(unauthorized).toBe(401)
    const first = await new Promise<number>((resolve) => { route?.handler(request('webhook-task', 'one'), response(request('webhook-task', 'one'), resolve)) })
    expect(first).not.toBe(401)
    const duplicate = await new Promise<number>((resolve) => { route?.handler(request('webhook-task', 'one'), response(request('webhook-task', 'one'), resolve)) })
    expect(duplicate).toBe(409)
    await test.fiber.dispose()
  })
})
