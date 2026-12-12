/** Human-owned browser configuration mounted in Browser settings. @module */
import { useSyncExternalStore } from 'react'
import { STYLE } from './client-styles.js'
import { NS, dictionaries } from './client-dictionaries.js'
import { createSetupRpcClient } from './rpc-contract.js'
import { createSetupController } from './controller.js'
import { SetupPanel } from './client-panel.jsx'

/** Slot host, locale registry and the authenticated connection carrier; the unused legacy
 * remote requirement was dropped (phase-0 A11): the panel travels on connection RPC. */
export const inject = ['slots', 'locale', 'connection']
/** The bundle package name this panel configures. */
const PACKAGE_NAME = '@ocean/ocean-browser-control'

/** Mount the setup form without pairing or starting a relay.
 * @param ctx - Client context supplying slots, locale and the connection carrier.
 */
export function apply(ctx) {
  ctx.effect(() => ctx.locale.register(NS, dictionaries), 'browser-control: copy')
  ctx.effect(() => {
    const tag = document.createElement('style')
    tag.dataset.plugin = PACKAGE_NAME
    tag.textContent = STYLE
    document.head.append(tag)
    return () => { tag.remove() }
  }, 'browser-control: style')
  const rpc = createSetupRpcClient(ctx.get('connection').rpc)
  const controller = createSetupController(rpc)
  ctx.effect(() => () => { controller.dispose() })
  ctx.on('connection/reset', controller.refresh)
  const desktop = globalThis.oceanDesktop
  const embedded = desktop?.protocolVersion === 1 && desktop.browser
  const slot = embedded ? 'settings.browser.control' : 'settings.section'
  ctx.slots.inject(slot, () => ctx.slots.register({
    name: slot, id: embedded ? PACKAGE_NAME : 'browser', locale: NS,
    order: 14, label: () => ctx.locale.bind(NS)('nav'),
    inject: () => ({
      useSetup: () => useSyncExternalStore(controller.state.subscribe, controller.state.getSnapshot),
      refresh: controller.refresh, edit: controller.edit, requestSave: controller.requestSave,
      cancelSave: controller.cancelSave, confirmSave: controller.confirmSave, testConnection: controller.testConnection,
      connect: controller.connect, install: controller.install,
    }),
  }, SetupPanel))
}
