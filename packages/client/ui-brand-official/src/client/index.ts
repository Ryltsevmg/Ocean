/** Ocean sidebar brand and home-logo frame slots. */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type {} from '@ocean/ocean-client-ui-renderer/client'
import type {} from '@ocean/ocean-client-ui-sidebar/client'
import type {} from '@ocean/ocean-client-ui-conversation/client'
import { OfficialBrandMark, OfficialBrandName } from './Brand.tsx'
import { PixelLogo } from './home-logo/PixelLogo.tsx'

/** Required service: the UI slot registry. */
export const inject = ['slots']

/**
 * Fill the sidebar with the approved Ocean artwork and frame the blank home with the logo animation.
 * @param ctx - Client root context.
 */
export function apply(ctx: ClientContext): void {
  ctx.slots.inject('conversation.hero.frame', () => ctx.slots.register({
    name: 'conversation.hero.frame',
    id: 'pixel-logo',
  }, PixelLogo))
  ctx.slots.inject('sidebar.brand.mark', () =>
    ctx.slots.inject('sidebar.brand.name', function* () {
      yield ctx.slots.register({ name: 'sidebar.brand.mark' }, OfficialBrandMark)
      yield ctx.slots.register({ name: 'sidebar.brand.name', locale: 'common' }, OfficialBrandName)
    }))
}
