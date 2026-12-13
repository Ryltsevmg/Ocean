/** Relay terminates TLS upstream. Only its public authority may reach Desktop through this listener. */
import { createServer, request, type IncomingMessage } from 'node:http'
import type { Socket } from 'node:net'

/**
 * Rebuild each HTTP request with the device authority, including WebSocket handshakes.
 * @param domain - Approved HTTPS hostname.
 * @param port - Running Desktop Host loopback port.
 * @param controller - Relay lifetime, including active upgraded sockets.
 * @returns Resolution once the private tunnel target is bound.
 */
export async function listenRelay(domain: string, port: number, controller: AbortController): Promise<void> {
  const { signal } = controller
  signal.throwIfAborted()
  const sockets = new Set<Socket>()
  const track = (socket: Socket): void => {
    sockets.add(socket)
    socket.once('close', () => { sockets.delete(socket) })
  }
  const forward = (req: IncomingMessage, upgrade: boolean) => {
    const headers = { ...req.headers, host: domain, connection: upgrade ? 'Upgrade' : 'close' }
    delete headers['proxy-authorization']
    delete headers['transfer-encoding']
    if (!upgrade) delete headers.upgrade
    return request({ host: '127.0.0.1', port, agent: false, path: req.url, method: req.method, headers })
  }
  const accepts = (req: IncomingMessage): boolean => req.headers.host === domain
    && req.url?.startsWith('/') === true && !req.url.startsWith('//')
    && (!req.headers.origin || req.headers.origin === `https://${domain}`)
  const server = createServer((req, res) => {
    if (!accepts(req)) { res.writeHead(403); res.end(); return }
    const upstream = forward(req, false)
    upstream.on('error', () => { res.destroy() })
    res.on('close', () => { upstream.destroy() })
    upstream.on('response', (reply) => {
      res.writeHead(reply.statusCode ?? 502, reply.headers)
      reply.on('error', () => { res.destroy() })
      reply.pipe(res)
    })
    req.pipe(upstream)
  })
  server.on('connection', track)
  server.on('upgrade', (req, client, head) => {
    if (!accepts(req) || req.method !== 'GET' || req.headers.upgrade?.toLowerCase() !== 'websocket'
      || req.headers['content-length'] || req.headers['transfer-encoding']) { client.destroy(); return }
    const upstream = forward(req, true)
    client.on('error', () => { client.destroy() })
    client.once('close', () => { upstream.destroy() })
    upstream.once('error', () => { client.destroy() })
    upstream.once('response', (reply) => { reply.destroy(); client.destroy() })
    upstream.once('upgrade', (reply, socket, extra) => {
      if (client.destroyed || reply.statusCode !== 101) { socket.destroy(); client.destroy(); return }
      socket.on('error', () => { client.destroy() })
      socket.once('close', () => { client.destroy() })
      client.once('close', () => { socket.destroy() })
      client.write(['HTTP/1.1 101 Switching Protocols', ...Object.entries(reply.headers).map(([key, value]) => `${key}: ${String(value)}`), '', ''].join('\r\n'))
      client.write(extra)
      socket.write(head)
      socket.pipe(client).pipe(socket)
    })
    upstream.end()
  })
  await new Promise<void>((resolve, reject) => {
    server.on('error', () => { controller.abort() })
    signal.addEventListener('abort', () => {
      server.close()
      for (const socket of sockets) socket.destroy()
      reject(new Error('Relay stopped'))
    }, { once: true })
    server.listen(18443, '127.0.0.1', resolve)
  })
}
