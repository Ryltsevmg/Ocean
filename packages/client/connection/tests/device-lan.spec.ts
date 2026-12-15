/** DNS-SD exchange with isolated UDP transports. No test binds or sends on the real network. */
import { EventEmitter } from 'node:events'
import dns from 'dns-packet'
import { beforeEach, expect, it, vi } from 'vitest'
import { advertiseLanHost, browseLanHosts, isLanEndpoint } from '../src/device-lan.ts'

const network = vi.hoisted(() => ({ socket: vi.fn(), interfaces: vi.fn() }))
vi.mock('node:dgram', () => ({ createSocket: network.socket }))
vi.mock('node:os', () => ({ networkInterfaces: network.interfaces }))

class Transport extends EventEmitter {
  bind = vi.fn((_port: number, address: string | (() => void), ready?: () => void) => {
    if (typeof address === 'function') address()
    else ready?.()
  })
  send = vi.fn<(bytes: Buffer, port: number, address: string) => void>()
  close = vi.fn((resolve?: () => void) => { resolve?.() })
  setMulticastInterface = vi.fn()
  setMulticastTTL = vi.fn()
  addMembership = vi.fn()
}

const host = '192.168.10.8'
const client = '192.168.10.9'
const source = { address: host, port: 5353 }
const request = { address: client, port: 51000 }
const local = (address: string) => [{ address, cidr: address + '/24', internal: false }]

beforeEach(() => {
  network.socket.mockReset()
  network.interfaces.mockReset().mockReturnValue({ en0: local(host) })
})

function exchange() {
  const listener = new Transport()
  const browser = new Transport()
  network.socket.mockReturnValueOnce(listener).mockReturnValueOnce(browser)
  const dispose = advertiseLanHost(host, 3080)
  network.interfaces.mockReturnValue({ en0: local(client), external: local('8.8.8.8'), absent: undefined })
  const controller = new AbortController()
  const result = browseLanHosts(controller.signal)
  const query = browser.send.mock.calls[0]![0]
  listener.emit('message', query, request)
  const answer = listener.send.mock.calls[0]![0]
  return { listener, browser, query, answer, controller, result, dispose }
}

it('answers only on the configured interface and returns the responding HTTPS origin once', async () => {
  const { listener, browser, query, answer, controller, result, dispose } = exchange()
  expect(listener.addMembership).toHaveBeenCalledWith('224.0.0.251', host)
  expect(browser.setMulticastInterface).toHaveBeenCalledWith(client)
  expect(browser.setMulticastTTL).toHaveBeenCalledWith(1)
  expect(browser.send).toHaveBeenCalledWith(query, 5353, '224.0.0.251')
  expect(listener.send).toHaveBeenCalledWith(answer, request.port, client)
  expect(dns.decode(answer).additionals?.map(record => record.type)).toEqual(['SRV', 'TXT', 'A'])
  browser.emit('message', answer, source)
  browser.emit('message', answer, source)
  controller.abort()
  dispose()
  dispose()
  expect(await result).toEqual(['https://192.168.10.8:3080/'])
  expect(listener.close).toHaveBeenCalledOnce()
  expect(browser.close).toHaveBeenCalledOnce()
})

it('rejects unsolicited or malformed replies, other subnets, forged address records and unrelated ports', async () => {
  const { listener, browser, query, answer, controller, result, dispose } = exchange()
  const packet = dns.decode(answer)
  const forged = (port: number) => dns.encode({ ...packet, additionals: [
    { type: 'SRV', name: packet.additionals![0]!.name, data: { port, target: 'other.local' } },
    { type: 'A', name: 'other.local', data: host },
  ] })
  for (const address of ['127.0.0.1', '8.8.8.8', '192.168.11.3', '192.168.10.7', client]) {
    browser.emit('message', answer, { address, port: 5353 })
  }
  for (const bytes of [
    Buffer.alloc(1), Buffer.alloc(1501), Buffer.alloc(12, 255), query, query.subarray(0, 15),
    dns.encode({ ...packet, id: 0 }), dns.encode({ ...packet, answers: [] }),
    dns.encode({ ...packet, additionals: [] }), forged(22),
  ]) browser.emit('message', bytes, source)
  listener.emit('message', answer, request)
  listener.emit('message', query, { address: '192.168.11.2', port: 51000 })
  listener.emit('message', query, { address: client, port: 53 })
  expect(listener.send).toHaveBeenCalledOnce()
  controller.abort()
  dispose()
  expect(await result).toEqual([])
})

it('does not open a socket for disabled discovery, non-local addresses or unsupported listeners', async () => {
  expect(isLanEndpoint('172.16.0.1', 8443)).toBe(true)
  expect(isLanEndpoint('172.32.0.1', 8443)).toBe(false)
  expect(() => advertiseLanHost('10.0.0.4', 3080)).toThrow('private IPv4')
  expect(() => advertiseLanHost(host, 22)).toThrow('supported HTTPS port')
  expect(await browseLanHosts(AbortSignal.abort())).toEqual([])
  expect(network.socket).not.toHaveBeenCalled()
})

it('ignores bind readiness after disposal and stops a browse socket only once', async () => {
  const listener = new Transport()
  let listenerReady: (() => void) | undefined
  listener.bind.mockImplementation((_port, address, ready) => {
    listenerReady = typeof address === 'function' ? address : ready
  })
  const browser = new Transport()
  let browserReady: (() => void) | undefined
  browser.bind.mockImplementation((_port, _address, ready) => { browserReady = ready })
  network.socket.mockReturnValueOnce(listener).mockReturnValueOnce(browser)
  const dispose = advertiseLanHost(host, 3080)
  dispose()
  listenerReady?.()
  expect(listener.addMembership).not.toHaveBeenCalled()
  expect(listener.close).toHaveBeenCalledOnce()

  const controller = new AbortController()
  const result = browseLanHosts(controller.signal)
  controller.abort()
  browserReady?.()
  browser.emit('error', new Error('late socket failure'))
  expect(browser.setMulticastInterface).not.toHaveBeenCalled()
  expect(browser.close).toHaveBeenCalledOnce()
  await expect(result).resolves.toEqual([])
})

it('closes failed sockets while keeping other connection methods available', async () => {
  const listener = new Transport()
  const browser = new Transport()
  listener.addMembership.mockImplementation(() => { throw new Error('unavailable') })
  browser.setMulticastInterface.mockImplementation(() => { throw new Error('unavailable') })
  network.socket.mockReturnValueOnce(listener).mockReturnValueOnce(browser)
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const dispose = advertiseLanHost(host, 443)
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('Connect by HTTPS address'))
  warn.mockRestore()
  dispose()
  expect(await browseLanHosts(new AbortController().signal)).toEqual([])
  expect(listener.close).toHaveBeenCalledOnce()
  expect(browser.close).toHaveBeenCalledOnce()
})
