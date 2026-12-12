/** Optional multilingual provider backed by a managed HEX service; activation starts no process. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@ocean/ocean-experimental-speech-to-text'
import type {} from '@ocean/ocean-subprocess'
import { Config } from './config.ts'
import { HexProvider } from './provider.ts'

export { Config } from './config.ts'
export const name = 'experimental-speech-to-text-hex'
export const inject = ['speechToText', 'subprocess']

/**
 * Register the HEX-backed recognizer without starting the helper or downloading models.
 * @param ctx - Host registry and subprocess owner.
 * @param config - validated runtime configuration.
 */
export function apply(ctx: Context, config: Config): void {
  const provider = new HexProvider(ctx, config)
  ctx.effect(() => {
    const unregister = ctx.speechToText.register({
      info: provider.info,
      preparation: provider,
      transcribe: async (input, signal) => await provider.transcribe(input, signal),
    })
    return async () => {
      const removing = unregister()
      await provider.dispose()
      await removing
    }
  })
}
