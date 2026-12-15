/** Source-owned Remote metadata mirrors the generated CuaAccess artifact. */
import { expect, it } from 'vitest'
import { isTypertRemoteMethod } from '@ocean/ocean-typert-protocol/remote-info'
import { TYPERT_MODEL } from '../src/typert-model.ts'
import { cuaRemoteInfo, remoteResultFactories } from '../src/typert-wire.ts'

const endpoints = [
  'cuaAccess/applicationIcons', 'cuaAccess/applications', 'cuaAccess/enablePersistentPtc',
  'cuaAccess/openSettings', 'cuaAccess/ptcConfiguration', 'cuaAccess/requestPermission',
  'cuaAccess/retryApproval', 'cuaAccess/revoke', 'cuaAccess/systemStatus',
]
const modelOrder = [
  'ptcConfiguration', 'enablePersistentPtc', 'applications', 'systemStatus', 'applicationIcons',
  'requestPermission', 'openSettings', 'revoke', 'retryApproval',
]

it('models the bridge-facing CuaAccess methods', () => {
  const service = TYPERT_MODEL.services[0]
  expect(TYPERT_MODEL.events).toEqual([])
  expect(TYPERT_MODEL.objects).toEqual([])
  expect(service).toMatchObject({ key: 'cuaAccess', exportName: 'CuaAccess' })
  expect(service?.members.map(member => member.name)).toEqual(modelOrder)
})

it('builds every direct Remote descriptor and validates parameter and result factories', () => {
  expect(cuaRemoteInfo.package).toBe('@ocean/ocean-cua')
  const endpointOf = (id: string): string => id.slice(id.indexOf('#') + 1)
  expect(cuaRemoteInfo.descriptors.map(descriptor => endpointOf(descriptor.id)).sort()).toEqual([...endpoints].sort())
  expect(cuaRemoteInfo.descriptors.map(descriptor => endpointOf(descriptor.id))).toEqual(modelOrder.map(name => `cuaAccess/${name}`))
  expect(Object.keys(remoteResultFactories).sort()).toEqual([...endpoints].sort())
  for (const descriptor of cuaRemoteInfo.descriptors) {
    expect(isTypertRemoteMethod(descriptor)).toBe(true)
    if (!isTypertRemoteMethod(descriptor)) continue
    descriptor.input().create()
    descriptor.input({ strict: true }).create()
    descriptor.result.create()
    remoteResultFactories[endpointOf(descriptor.id)]!()
  }
  expect(remoteResultFactories['cuaAccess/ptcConfiguration']!().parse({ persistent: true, writable: false }))
    .toEqual({ persistent: true, writable: false })
  expect(remoteResultFactories['cuaAccess/applications']!().parse({
    allowedApps: [{ id: 'a'.repeat(64), name: 'Fixture', executablePath: '/fixture/app', sessionOnly: true }],
    blockedApps: [{ id: 'b'.repeat(64), name: 'Blocked' }], persistentAvailable: true,
  })).toMatchObject({ persistentAvailable: true })
  expect(remoteResultFactories['cuaAccess/systemStatus']!().parse({
    platform: 'linux', sessionLocked: null, accessibility: true, captureAvailable: false, helper: { name: 'helper' },
  })).toMatchObject({ platform: 'linux' })
  expect(remoteResultFactories['cuaAccess/requestPermission']!().parse({
    platform: 'windows', sessionLocked: true, captureAvailable: false, elevated: false, helper: { path: '/helper' },
  })).toMatchObject({ platform: 'windows' })
  expect(remoteResultFactories['cuaAccess/requestPermission']!().parse({
    platform: 'darwin', accessibility: false, screenRecording: true,
    helper: { pid: 9 }, parent: { pid: 8 }, launchApplication: { name: 'Helper', path: '/helper' },
  })).toMatchObject({ platform: 'darwin' })
})
