import { Readable } from 'node:stream'
import type { IncomingMessage } from 'node:http'
import { Context } from '@deepseek-ai/cordis'
import { apply as applyConnection, HostConnectionService, inject as connectionInject } from '@ocean/ocean-client-connection'
import { DeviceTokens } from '@ocean/ocean-client-connection/src/device-tokens.ts'
import RemoteAccessService from '@ocean/ocean-api-remote-access'
import TypertGatewayService from '@ocean/ocean-api-gateway'
import type { WebServer } from '@ocean/ocean-host-webserver'
import type { PeerScope } from '@ocean/ocean-typert-protocol'
import TypertRegistry from '@ocean/ocean-typert-registry'
import { afterEach, expect, it, vi } from 'vitest'
import { provideBrowserCredentials } from './browser-credentials.ts'

const roots: Context[] = []

afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  await Promise.all(roots.splice(0).map(ctx => ctx.fiber.dispose()))
})

async function setup(): Promise<Context> {
  const ctx = new Context()
  roots.push(ctx)
  provideBrowserCredentials(ctx)
  const server: Pick<WebServer, 'host' | 'protocol' | 'port' | 'register' | 'registerUpgrade' | 'tapIndex' | 'collectIndexInjections'> = {
    host: '127.0.0.1', protocol: 'https:', port: 0,
    register: () => () => {}, registerUpgrade: () => () => {},
    tapIndex: () => () => {}, collectIndexInjections: () => [],
  }
  ctx.provide('webServer', server as WebServer)
  await ctx.plugin(TypertRegistry)
  await ctx.plugin(RemoteAccessService)
  await ctx.plugin(TypertGatewayService)
  await ctx.plugin({ inject: [...connectionInject], apply: applyConnection }, { allowOwnerLogin: false })
  return ctx
}

async function admit(ctx: Context, label: string, lifetimeMs = 60_000) {
  const tokens = new DeviceTokens(ctx.credentials)
  const device = await tokens.issue(label, ['sessions:read'])
  const login = await tokens.exchange(device.token, 'https://localhost', { lifetimeMs, maxSessionsPerDevice: 1 })
  if (login === undefined) throw new Error('device login was refused')
  const request = Object.assign(Readable.from([]), {
    method: 'GET', url: '/api', headers: { host: 'localhost', cookie: `__Host-ocean-device=${login}` },
  }) as IncomingMessage
  const admission = await ctx.connection.admitTransport(request, true)
  if ('rejection' in admission) throw new Error(`device admission failed: ${String(admission.rejection)}`)
  return { device, admission }
}

it.each(['revoke', 'rotate'] as const)('denies the device through Gateway policy while %s is pending', async (action) => {
  const ctx = await setup()
  const first = await admit(ctx, 'First')
  const second = await admit(ctx, 'Second')
  const decide = (peer: PeerScope) => ctx.remoteAccess.decideForPeer(peer, {
    action: 'session/list', resources: [{ kind: 'global' }],
  }).kind
  expect(decide(first.admission.peer)).toBe('allow')
  expect(decide(second.admission.peer)).toBe('allow')

  const committed = Promise.withResolvers<undefined>()
  const finish = Promise.withResolvers<undefined>()
  const original = ctx.credentials.modifyRecord.bind(ctx.credentials)
  const modify = vi.spyOn(ctx.credentials, 'modifyRecord').mockImplementation(async (key, update) => {
    const result = await original(key, update)
    committed.resolve(undefined)
    await finish.promise
    return result
  })
  const connection = ctx.connection
  if (!(connection instanceof HostConnectionService)) throw new Error('missing Host Connection service')
  const pending = action === 'revoke'
    ? connection.revokeDevice(first.device.id)
    : connection.rotateDevice(first.device.id)
  try {
    expect(decide(first.admission.peer)).toBe('deny')
    await committed.promise
    expect(decide(first.admission.peer)).toBe('deny')
    expect(decide(second.admission.peer)).toBe('allow')
  } finally {
    finish.resolve(undefined)
    await pending
    modify.mockRestore()
    await Promise.all([first.admission.release(), second.admission.release()])
  }
  expect(decide(first.admission.peer)).toBe('deny')
})

it('denies an expired lease through Gateway policy before its timer runs', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  const ctx = await setup()
  const { admission } = await admit(ctx, 'Short', 1_000)
  const decide = () => ctx.remoteAccess.decideForPeer(admission.peer, {
    action: 'session/list', resources: [{ kind: 'global' }],
  }).kind
  try {
    expect(decide()).toBe('allow')
    vi.setSystemTime(Date.now() + 1_000)
    expect(admission.peer.signal.aborted).toBe(false)
    expect(decide()).toBe('deny')
  } finally {
    await admission.release()
  }
})
