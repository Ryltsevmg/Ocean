/** On-demand usage for saved model routes. */
import type { Context } from '@deepseek-ai/cordis'
import { Remote, RemoteError, TypertRemoteService } from '@ocean/ocean-typert-protocol'
import type { LlmAdapter, LlmKeyLimit } from './index.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Reports quotas and balances for the active provider account. */
    modelLimitsController: ModelLimitsController
  }
}

/** Reads the saved account without accepting endpoint or credential overrides. */
export class ModelLimitsController extends TypertRemoteService {
  /**
   * @param ctx - Host context.
   * @param routes - registered adapter lookup.
   */
  constructor(ctx: Context, private readonly routes: { lookup: (provider: string) => LlmAdapter | undefined }) {
    super(ctx, 'modelLimitsController', { namespace: 'modelLimits' })
  }

  /**
   * Query the active account’s usage on demand.
   * @param provider - saved provider route.
   * @param signal - caller cancellation.
   * @returns the balance, quota windows or spending limit reported by the provider.
   */
  @Remote
  async remaining(provider: string, signal: AbortSignal): Promise<LlmKeyLimit> {
    let remaining: LlmKeyLimit | undefined
    try {
      remaining = await this.routes.lookup(provider)?.remainingKeyCredits?.(provider, signal)
    } catch (_error) {
      // Responses and transport errors may include credentials.
      throw new RemoteError('gateway/internal', 'Could not read the API key limit', {})
    }
    if (remaining === undefined) throw new RemoteError('gateway/bad-request', 'Key limit unavailable for this route', {})
    return remaining
  }
}
