/** Native window observations filter cache-only records while retaining geometry. */
import { expect, it } from 'vitest'
import { CuaCoordinates } from '../src/coordinates.ts'
import { observeNativeWindows } from '../src/native-observation.ts'
import { Request } from '../src/protocol.ts'

const window = { windowId: '7', appName: 'Fixture', title: 'Window', bounds: { x: 10, y: 20, width: 100, height: 80 },
  isOnScreen: true, onCurrentSpace: true }
const hidden = { ...window, windowId: '8', cacheOnly: true }

function request(value: Record<string, unknown>) {
  const parsed = Request.parse(value)
  if (parsed.method !== 'getState' && parsed.method !== 'listWindows') throw new Error('Unexpected observation method')
  return parsed
}

it('filters cache-only windows from listings and selected observations', () => {
  const coordinates = new CuaCoordinates()
  expect(observeNativeWindows(request({ method: 'listWindows', params: { appHandle: 'app-one' } }),
    [hidden, window], coordinates)).toEqual([window])
  const selectedHidden = { ...hidden, windowId: '7' }
  expect(observeNativeWindows(request({ method: 'getState', params: { appHandle: 'app-one', windowId: '7' } }), {
    appHandle: 'app-one', windowId: '7', snapshotId: 'snapshot', tree: '- Button', truncated: false,
    windows: [selectedHidden, hidden, window],
  }, coordinates)).toMatchObject({ windows: [window, window] })
  expect(observeNativeWindows(request({ method: 'getState', params: { appHandle: 'app-one' } }), {
    appHandle: 'app-one', windowId: null, snapshotId: 'snapshot', tree: '- Button', truncated: false,
    windows: [hidden, window],
  }, coordinates)).toMatchObject({ windows: [window] })
})

it.each([
  { appHandle: 'other', windowId: '7' },
  { appHandle: 'app-one', windowId: null },
])('rejects an observation for another application or window: %j', (identity) => {
  expect(() => observeNativeWindows(request({ method: 'getState', params: { appHandle: 'app-one', windowId: '7' } }), {
    ...identity, snapshotId: 'snapshot', tree: 'private', truncated: false, windows: [],
  }, new CuaCoordinates())).toThrow('NATIVE_PROTOCOL')
})

it('rejects an observation for a window other than the requested one', () => {
  expect(() => observeNativeWindows(request({ method: 'getState', params: { appHandle: 'app-one' } }), {
    appHandle: 'app-one', windowId: '7', snapshotId: 'snapshot', tree: 'private', truncated: false, windows: [],
  }, new CuaCoordinates())).toThrow('NATIVE_PROTOCOL')
})
