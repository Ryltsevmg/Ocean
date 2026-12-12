/** DNS-SD for the device-authenticated HTTPS listener. No credentials or Host identifiers travel over multicast. */
import { randomInt } from 'node:crypto'
import { createSocket } from 'node:dgram'
import { BlockList, isIPv4 } from 'node:net'
import { networkInterfaces } from 'node:os'
import dns from 'dns-packet'

const GROUP = '224.0.0.251'
const MDNS_PORT = 5353
const SERVICE = '_ocean._tcp.local'
const QUESTION: dns.Question = { type: 'PTR', name: SERVICE }
const ALLOWED_PORTS = new Set([443, 3080, 8443, 9443, 10443])

function privateAddress(host: string): boolean {
  return isIPv4(host) && /^(?:10|192\.168|172\.(?:1[6-9]|2\d|3[01]))\./u.test(host)
}

/**
 * Check the endpoint restrictions shared by the publisher and browser.
 * @param host - Literal IPv4 address.
 * @param port - Direct HTTPS listener port.
 * @returns Whether this private address and port may participate in discovery.
 */
export function isLanEndpoint(host: string, port: number): boolean {
  return privateAddress(host) && ALLOWED_PORTS.has(port)
}

function interfaces() {
  return Object.values(networkInterfaces()).flatMap(entries => entries ?? []).flatMap((entry) => {
    if (entry.internal || !privateAddress(entry.address) || !entry.cidr) return []
    const subnet = new BlockList()
    subnet.addSubnet(entry.address, Number(entry.cidr.split('/')[1]))
    return [{ address: entry.address, subnet }]
  })
}

function read(bytes: Buffer): dns.Packet | undefined {
  // Ocean sends one question or a single set of PTR, SRV, TXT and A records.
  if (bytes.length < 12 || bytes.length > 1500) return
  for (let i = 4; i < 12; i += 2) if (bytes.readUInt16BE(i) > 4) return
  try { return dns.decode(bytes) } catch (_error) {
    // Invalid multicast packets do not describe an Ocean service.
    return undefined
  }
}

/**
 * Answer one-shot DNS-SD queries on the listener's private interface.
 * @param host - Bound IPv4 address of the authenticated HTTPS server.
 * @param port - Bound HTTPS port.
 * @returns A disposer for the multicast listener.
 */
export function advertiseLanHost(host: string, port: number): () => void {
  const local = interfaces().find(entry => entry.address === host)
  if (!local || !isLanEndpoint(host, port)) throw new Error('LAN discovery requires a private IPv4 interface and a supported HTTPS port')
  const label = 'ocean-' + host.replaceAll('.', '-')
  const instance = `${label}-${String(port)}.${SERVICE}`
  const target = `${label}.local`
  const socket = createSocket({ type: 'udp4', reuseAddr: true })
  let stopped = false
  const stop = (): void => {
    if (stopped) return
    stopped = true
    socket.close()
  }
  const unavailable = (): void => {
    console.warn('ocean serve: LAN discovery unavailable. Connect by HTTPS address.')
    stop()
  }
  socket.on('error', unavailable)
  socket.on('message', (bytes, peer) => {
    if (stopped || peer.port < 1024 || !privateAddress(peer.address) || !local.subnet.check(peer.address)) return
    const query = read(bytes)
    if (query?.type !== 'query' || !query.questions?.some(q => q.type === 'PTR' && q.name === SERVICE)) return
    const reply = dns.encode({
      type: 'response', id: query.id, flags: dns.AUTHORITATIVE_ANSWER, questions: [QUESTION],
      answers: [{ type: 'PTR', name: SERVICE, data: instance, ttl: 10 }],
      additionals: [
        { type: 'SRV', name: instance, data: { port, target }, ttl: 10 },
        { type: 'TXT', name: instance, data: [''], ttl: 10 },
        { type: 'A', name: target, data: host, ttl: 10 },
      ],
    })
    socket.send(reply, peer.port, peer.address)
  })
  socket.bind(MDNS_PORT, () => {
    if (stopped) return
    try { socket.addMembership(GROUP, host) } catch (_error) { unavailable() }
  })
  return stop
}

/**
 * Browse the directly attached private subnets with one legacy unicast mDNS query each.
 * @param signal - Ends the discovery window and closes every query socket.
 * @returns Untrusted HTTPS candidates requiring a credential-free identity probe.
 */
export async function browseLanHosts(signal: AbortSignal): Promise<string[]> {
  const found = new Set<string>()
  if (signal.aborted) return []
  await Promise.all(interfaces().map(({ address, subnet }) => new Promise<void>((resolve) => {
    const id = randomInt(1, 65536)
    const socket = createSocket('udp4')
    let stopped = false
    const stop = (): void => {
      if (stopped) return
      stopped = true
      signal.removeEventListener('abort', stop)
      socket.close(resolve)
    }
    signal.addEventListener('abort', stop, { once: true })
    socket.on('error', stop)
    socket.on('message', (bytes, peer) => {
      if (stopped || found.size >= 16 || peer.port !== MDNS_PORT || peer.address === address
        || !privateAddress(peer.address) || !subnet.check(peer.address)) return
      const packet = read(bytes)
      if (packet?.type !== 'response' || packet.id !== id) return
      const ptr = packet.answers?.find(record => record.type === 'PTR' && record.name === SERVICE)
      if (ptr?.type !== 'PTR') return
      const srv = packet.additionals?.find(record => record.type === 'SRV' && record.name === ptr.data)
      if (srv?.type !== 'SRV' || !isLanEndpoint(peer.address, srv.data.port)) return
      if (!packet.additionals?.some(record => record.type === 'A' && record.name === srv.data.target && record.data === peer.address)) return
      found.add(new URL(`https://${peer.address}:${String(srv.data.port)}/`).href)
    })
    socket.bind(0, address, () => {
      if (stopped) return
      try {
        socket.setMulticastInterface(address)
        socket.setMulticastTTL(1)
        socket.send(dns.encode({ type: 'query', id, questions: [QUESTION] }), MDNS_PORT, GROUP)
      } catch (_error) { stop() }
    })
  })))
  return [...found]
}
