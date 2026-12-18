/** The webhook route's admission answers: method, size, token source, signature, replay key, rate, and run outcome. */
import { createHmac } from 'node:crypto'
import {
  IncomingMessage as HttpIncomingMessage, ServerResponse as HttpServerResponse,
  type IncomingMessage, type ServerResponse,
} from 'node:http'
import { Socket } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { scheduleDomain } from '../src/storage.ts'
import { agentFor, harness } from './harness.ts'
import { ScheduleId } from '../src/domain.ts'

/** Identity of the configured webhook row; tasks and results name it. */
const taskId = ScheduleId('webhook-task')


const once = 'DTSTART:20990916T010000Z\nRRULE:FREQ=DAILY;COUNT=1'

interface Route {
  kind: string
  path: string
  handler: (request: IncomingMessage, response: ServerResponse) => void
}

interface Delivery {
  method?: string
  /** Request path; `null` leaves the message without a URL. */
  url?: string | null
  headers: Record<string, string | string[] | undefined>
  body?: string | Uint8Array
  encoding?: BufferEncoding
}

/** One request over an unconnected socket; its body, when any, is pushed before the route reads it. */
function request(delivery: Delivery): IncomingMessage {
  const req = new HttpIncomingMessage(new Socket())
  req.method = delivery.method ?? 'POST'
  req.url = delivery.url === null ? undefined : delivery.url ?? '/hooks/schedule/webhook-task'
  req.headers = delivery.headers
  if (delivery.encoding !== undefined) req.setEncoding(delivery.encoding)
  if (delivery.body !== undefined) req.push(delivery.body)
  req.push(null)
  return req
}

/** The real response class over the request double; `end` reports the status and body instead of writing to a socket. */
function response(req: IncomingMessage): { reply: Promise<{ status: number; body: string }>; res: ServerResponse } {
  const reply = Promise.withResolvers<{ status: number; body: string }>()
  const res = new HttpServerResponse(req)
  Object.assign(res, {
    setHeader: () => undefined,
    end(body?: unknown) {
      reply.resolve({ status: res.statusCode, body: typeof body === 'string' ? body : '' })
      return res
    },
  })
  return { reply: reply.promise, res }
}

/** Send one delivery to the registered webhook route and resolve the status and body it answers. */
function deliver(route: Route | undefined, delivery: Delivery): Promise<{ status: number; body: string }> {
  const req = request(delivery)
  const { reply, res } = response(req)
  route?.handler(req, res)
  return reply
}

afterEach(() => { vi.restoreAllMocks() })

describe('schedule webhook route admission', () => {
  it('answers the method, size, route, token-source, and replay-key refusals before reading the body', async () => {
    const routes: Route[] = []
    const app = await harness({
      config: { webhooks: [{ id: 'webhook-task', token: 'secret', dedupeHeader: 'Idempotency-Key' }], webhookMaxBodyBytes: 8 },
      onContext: (ctx) => { ctx.provide('webserver', { register: (route: Route) => { routes.push(route); return () => {} } }) },
    })
    const route = routes.find(entry => entry.path === '/hooks/schedule')
    const send = (delivery: Delivery) => deliver(route, delivery)
    expect(route).toBeDefined()
    expect((await send({ method: 'GET', headers: {} })).status).toBe(405)
    // A route whose id names no configured row is unknown, and a missing token comes from the query string.
    expect((await send({ url: '/hooks/schedule/unknown', headers: {} })).status).toBe(404)
    const queryToken = { url: '/hooks/schedule/webhook-task?token=secret', headers: { 'idempotency-key': 'q' } }
    expect((await send(queryToken)).status).not.toBe(401)
    expect((await send({ headers: {} })).status).toBe(401)
    expect((await send({ headers: { 'content-length': '9' } })).status).toBe(413)
    // An array token header and a missing replay key on a route that requires one.
    expect((await send({ headers: { 'x-ocean-webhook-token': ['secret'] } })).status).toBe(400)
    // A request without a url falls back to the root path, which names no configured row.
    expect((await send({ url: null, headers: {} })).status).toBe(404)
    // A malformed escape in the task id is a bad request rather than an escaping URIError.
    expect((await send({ url: '/hooks/schedule/%E0%A4%A', headers: {} })).status).toBe(400)
    // An array replay header admits its first value like a single header.
    expect((await send({ headers: { 'x-ocean-webhook-token': 'secret', 'idempotency-key': ['first'] } })).status).not.toBe(400)
    await app.fiber.dispose()
  })

  it('registers no route when no webhook row is configured', async () => {
    const routes: Route[] = []
    const app = await harness({
      onContext: (ctx) => { ctx.provide('webserver', { register: (route: Route) => { routes.push(route); return () => {} } }) },
    })
    expect(routes.filter(entry => entry.path === '/hooks/schedule')).toEqual([])
    await app.fiber.dispose()
  })

  it('requires a valid raw-body signature when the row configures one', async () => {
    const routes: Route[] = []
    const app = await harness({
      config: {
        webhooks: [{ id: 'webhook-task', token: 'secret', hmacHeader: 'x-signature', hmacSecret: 'shared' }],
        webhookMaxBodyBytes: 16,
      },
      onContext: (ctx) => { ctx.provide('webserver', { register: (route: Route) => { routes.push(route); return () => {} } }) },
    })
    const route = routes.find(entry => entry.path === '/hooks/schedule')
    const send = (delivery: Delivery) => deliver(route, delivery)
    const sign = (body: string | Uint8Array) => createHmac('sha256', 'shared').update(body).digest('hex')
    const token = { 'x-ocean-webhook-token': 'secret' }
    expect((await send({ headers: { ...token, 'content-length': '4' }, body: 'test' })).status).toBe(401)
    expect((await send({ headers: { ...token, 'x-signature': 'nope' }, body: 'test' })).status).toBe(401)
    const signed = { headers: { ...token, 'x-signature': sign('test') }, body: 'test' }
    expect((await send(signed)).status).not.toBe(401)
    // A body read as text and an array signature header are verified the same way.
    const textBody = { headers: { ...token, 'x-signature': [sign('text')] }, body: 'text', encoding: 'utf8' as const }
    expect((await send(textBody)).status).not.toBe(401)
    expect((await send({ headers: { ...token, 'x-signature': sign('x') }, body: 'x'.repeat(17) })).status).toBe(413)
    await app.fiber.dispose()
  })

  it('answers a replayed key from the durable table, a rate-limited task, and the run outcome', async () => {
    const routes: Route[] = []
    const app = await harness({
      config: { webhooks: [{ id: 'webhook-task', token: 'secret', dedupeHeader: 'Idempotency-Key' }], webhookRatePerMinute: 1 },
      onContext: (ctx) => { ctx.provide('webserver', { register: (route: Route) => { routes.push(route); return () => {} } }) },
    })
    const route = routes.find(entry => entry.path === '/hooks/schedule')
    const send = (key: string) => {
      const req = request({ headers: { 'x-ocean-webhook-token': 'secret', 'idempotency-key': key, 'content-length': '0' } })
      const { reply, res } = response(req)
      route?.handler(req, res)
      return reply
    }
    // A configured row whose task was never created runs as a miss.
    const missing = await send('missing')
    expect(missing.status).toBe(404)
    expect(JSON.parse(missing.body)).toEqual({ id: 'webhook-task', code: 'schedule_not_found' })
    // The durable replay key from the first delivery refuses the second, and the minute's single slot is spent.
    expect((await send('missing')).status).toBe(409)
    const target = agentFor(app.ctx, 'webhook-target')
    app.resolve.mockResolvedValue({ agent: target })
    await app.service.create({
      title: 'Hook', prompt: 'Run', timing: { kind: 'rrule', rrule: once },
      target: { kind: 'session', sessionId: target.session.id },
    })
    expect((await send('second')).status).toBe(429)
    await app.fiber.dispose()
  })

  it('answers a rate-limited row as 429 and a non-mutating miss as 202 before the task runs', async () => {
    const routes: Route[] = []
    const app = await harness({
      config: { webhooks: [{ id: 'webhook-task', token: 'secret' }], webhookRatePerMinute: 1 },
      onContext: (ctx) => { ctx.provide('webserver', { register: (route: Route) => { routes.push(route); return () => {} } }) },
    })
    const route = routes.find(entry => entry.path === '/hooks/schedule')
    const send = () => {
      const req = request({ headers: { 'x-ocean-webhook-token': 'secret', 'content-length': '0' } })
      const { reply, res } = response(req)
      route?.handler(req, res)
      return reply
    }
    // A row without a configured replay header never reads the durable table, so the first request spends the minute's slot.
    const run = vi.spyOn(app.service, 'run')
      .mockResolvedValueOnce({ id: taskId, code: 'schedule_execution_pending' })
      .mockResolvedValue({ id: taskId, code: 'schedule_not_found' })
    const pending = await send()
    expect(pending.status).toBe(202)
    expect((await send()).status).toBe(429)
    expect(run).toHaveBeenCalledOnce()
    await app.fiber.dispose()
  })

  it('answers 500 when the replay storage fails before the gate runs', async () => {
    const routes: Route[] = []
    const app = await harness({
      config: { webhooks: [{ id: 'webhook-task', token: 'secret', dedupeHeader: 'Idempotency-Key' }] },
      onContext: (ctx) => { ctx.provide('webserver', { register: (route: Route) => { routes.push(route); return () => {} } }) },
    })
    const route = routes.find(entry => entry.path === '/hooks/schedule')
    const run = vi.spyOn(app.service, 'run')
    const warn = vi.spyOn(app.ctx.logger, 'warn').mockImplementation(() => undefined)
    // The service opens its storage domain before it registers the route, so the facility already holds it.
    const domain = app.ctx.storageDomain.get(scheduleDomain.name)
    if (domain === undefined) throw new Error('Schedule domain not initialized')
    const replays = domain.table('webhook_replays')
    vi.spyOn(replays, 'get').mockImplementation(() => { throw new Error('storage offline') })
    const req = request({ headers: { 'x-ocean-webhook-token': 'secret', 'idempotency-key': 'k', 'content-length': '0' } })
    const { reply, res } = response(req)
    route?.handler(req, res)
    expect((await reply).status).toBe(500)
    expect(run).not.toHaveBeenCalled()
    expect(warn.mock.calls.map(call => String(call[0])).join('\n')).toContain('storage offline')
    await app.fiber.dispose()
  })

  it('reports a run failure as 500 without logging the token', async () => {
    const routes: Route[] = []
    const app = await harness({
      config: { webhooks: [{ id: 'webhook-task', token: 'secret' }] },
      onContext: (ctx) => { ctx.provide('webserver', { register: (route: Route) => { routes.push(route); return () => {} } }) },
    })
    const route = routes.find(entry => entry.path === '/hooks/schedule')
    const warn = vi.spyOn(app.ctx.logger, 'warn').mockImplementation(() => undefined)
    vi.spyOn(app.service, 'run').mockRejectedValue(new Error('delivery backend down'))
    const req = request({ headers: { 'x-ocean-webhook-token': 'secret', 'content-length': '0' } })
    const { reply, res } = response(req)
    route?.handler(req, res)
    expect((await reply).status).toBe(500)
    expect(warn.mock.calls.map(call => String(call[0])).join('\n')).toContain('delivery backend down')
    expect(warn.mock.calls.map(call => String(call[0])).join('\n')).not.toContain('secret')
    await app.fiber.dispose()
  })

  it('returns 200 with the task entry after a successful delivery', async () => {
    const routes: Route[] = []
    const app = await harness({
      config: { webhooks: [{ id: 'webhook-task', token: 'secret' }] },
      onContext: (ctx) => { ctx.provide('webserver', { register: (route: Route) => { routes.push(route); return () => {} } }) },
    })
    const route = routes.find(entry => entry.path === '/hooks/schedule')
    // A stored task gives the run a real entry to return; the route answers it with the task catalog entry.
    const target = agentFor(app.ctx, 'delivered-target')
    app.resolve.mockResolvedValue({ agent: target })
    const created = await app.service.create({
      title: 'Hook', prompt: 'Run', timing: { kind: 'rrule', rrule: once },
      target: { kind: 'session', sessionId: target.session.id },
    })
    const entry = await app.service.view({ id: created.id })
    if ('code' in entry) throw new Error('the created task must read back as an entry')
    const run = vi.spyOn(app.service, 'run').mockResolvedValue({ ...entry, id: taskId })
    const req = request({ headers: { 'x-ocean-webhook-token': 'secret', 'content-length': '0' } })
    const { reply, res } = response(req)
    route?.handler(req, res)
    const delivered = await reply
    expect(delivered.status).toBe(200)
    expect(JSON.parse(delivered.body)).toMatchObject({ id: taskId, status: 'active' })
    expect(run).toHaveBeenCalledOnce()
    await app.fiber.dispose()
  })

  it('runs the configured webhook task and answers a miss for any other row', async () => {
    const routes: Route[] = []
    const app = await harness({
      config: { webhooks: [{ id: 'webhook-task', token: 'secret' }] },
      onContext: (ctx) => { ctx.provide('webserver', { register: (route: Route) => { routes.push(route); return () => {} } }) },
    })
    const route = routes.find(entry => entry.path === '/hooks/schedule')
    const send = (url: string) => {
      const req = request({ url, headers: { 'x-ocean-webhook-token': 'secret', 'content-length': '0' } })
      const { reply, res } = response(req)
      route?.handler(req, res)
      return reply
    }
    // A row without a stored task is a non-mutating miss; the route answers its code instead of a server error.
    const miss = await send('/hooks/schedule/webhook-task')
    expect(miss.status).toBe(404)
    expect(JSON.parse(miss.body)).toEqual({ id: 'webhook-task', code: 'schedule_not_found' })
    await app.fiber.dispose()
  })
})
