import { once } from 'node:events'
import { Context } from '@deepseek-ai/cordis'
import { apply as applyConnection, inject as connectionInject } from '@ocean/ocean-client-connection'
import { DeviceTokens } from '@ocean/ocean-client-connection/src/device-tokens.ts'
import RemoteAccessService from '@ocean/ocean-api-remote-access'
import type { RemoteAccessFrame, RemoteAccessGrant } from '@ocean/ocean-api-remote-access'
import TypertGatewayService from '@ocean/ocean-api-gateway'
import WebServer from '@ocean/ocean-host-webserver'
import TypertRegistry from '@ocean/ocean-typert-registry'
import { expect, it, vi } from 'vitest'
import WebSocket, { type RawData } from 'ws'
import { parseRemoteStreamServerMessage, type RemoteStreamServerMessage } from '../src/stream-protocol.ts'
import { provideBrowserCredentials } from './browser-credentials.ts'

it('sends a terminal access instability error through the real device WebSocket mux', async () => {
  const ctx = new Context()
  let socket: WebSocket | undefined
  try {
    await ctx.plugin(WebServer, { host: '127.0.0.1', port: 0 })
    provideBrowserCredentials(ctx)
    await ctx.plugin(TypertRegistry)
    await ctx.plugin(RemoteAccessService)
    await ctx.plugin(TypertGatewayService)
    const origin = `https://127.0.0.1:${String(ctx.webServer.port)}`
    await ctx.plugin({ inject: [...connectionInject], apply: applyConnection }, {
      allowOwnerLogin: false, deviceProxyUrl: origin,
    })
    const tokens = new DeviceTokens(ctx.credentials)
    const device = await tokens.issue('Fixture device', ['sessions:read'])
    const login = await tokens.exchange(device.token, origin, { lifetimeMs: 3_600_000, maxSessionsPerDevice: 1 })
    if (login === undefined) throw new Error('fixture login was refused')
    socket = new WebSocket(`ws://127.0.0.1:${String(ctx.webServer.port)}/api/remote.mux`, {
      headers: { cookie: `__Host-ocean-device=${login}` },
    })
    const frames: RemoteStreamServerMessage[] = []
    socket.on('message', (data, binary) => {
      if (binary) throw new Error('fixture received a binary frame')
      frames.push(parseRemoteStreamServerMessage(rawText(data)))
    })
    await once(socket, 'open')
    socket.send(JSON.stringify({ type: 'open', streamId: 'access', endpoint: 'remoteAccess/follow', payload: { args: {} } }))
    await expect.poll(() => frames).toContainEqual(expect.objectContaining({
      type: 'item', streamId: 'access', value: expect.objectContaining({
        type: 'baseline', owner: false,
        grants: expect.arrayContaining([expect.objectContaining({
          resource: { kind: 'global' },
          actions: expect.arrayContaining(['session/list']) as readonly string[],
          allResources: expect.arrayContaining(['session/list']) as readonly string[],
        })]) as readonly RemoteAccessGrant[],
      }) as RemoteAccessFrame,
    }))
    const baselineCount = frames.length
    const original = ctx.connection.devicePeerScopes?.bind(ctx.connection)
    if (original === undefined) throw new Error('fixture has no device scope reader')
    let invalidations = 0
    const scopes = vi.spyOn(ctx.connection, 'devicePeerScopes').mockImplementation((peer) => {
      invalidations++
      ctx.remoteAccess.invalidate()
      return original(peer)
    })
    try {
      ctx.remoteAccess.invalidate()
      await expect.poll(() => frames.some(frame => frame.type === 'error' && frame.streamId === 'access')).toBe(true)
      const afterBaseline = frames.slice(baselineCount)
      expect(afterBaseline).toEqual([{
        type: 'error', streamId: 'access', error: {
          code: 'remote-access/snapshot-unstable',
          message: 'Remote access snapshot could not stabilize; reload to retry.',
          details: {},
        },
      }])
      expect(invalidations).toBeGreaterThanOrEqual(16)
    } finally {
      scopes.mockRestore()
    }
  } finally {
    if (socket !== undefined && socket.readyState !== WebSocket.CLOSED) {
      const closed = once(socket, 'close')
      socket.terminate()
      await closed
    }
    await ctx.fiber.dispose()
  }
})

function rawText(data: RawData): string {
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8')
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString('utf8')
  return data.toString('utf8')
}
