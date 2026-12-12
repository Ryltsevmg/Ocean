/** Companion row publishing the setup service and its RPC bridge before the provider mounts. @module */
import { BrowserSetup } from './setup.js'
import { registerSetupTransport } from './transport.js'

/** Loader plugin name matching the patch row. */
export const name = 'browser-setup'
/** Profile persistence owner plus the DSH-authenticated RPC carrier. */
export const inject = ['configEditor', 'connection']

/** Publish the stable setup owner and keep its panel RPC registered even while tools are off,
 * so the bundle detail page can read status and save changes on a disabled bundle.
 * Registration alone never contacts a browser.
 * @param {any} ctx - Host context supplying the profile editor and connection bridge; Cordis service
 *   augmentations are ambient declaration merging and cannot be narrowed from JS.
 */
export function apply(ctx) {
  const setup = new BrowserSetup(ctx)
  ctx.effect(() => registerSetupTransport(ctx.get('connection'), setup), 'browser-control: DSH-trusted setup RPC')
}

export { BrowserSetup }
