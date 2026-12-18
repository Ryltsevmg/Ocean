/** Startup capabilities the Linux AT-SPI provider advertises to the shared CUA executor. */
import type { CuaStartupCapabilities } from '@ocean/ocean-cua'

/** No coordinate input, screenshots, key injection or application launch is advertised. */
export const CAPABILITIES: CuaStartupCapabilities = {
  platform: 'linux', methods: ['getCapabilities', 'listApps', 'findApps', 'getApp', 'listWindows', 'getState', 'listActions', 'performAction', 'invoke'],
  appLevelAccessibility: true, keyboard: [], browser: false, coordinateSpace: 'screenshot-pixels',
}
