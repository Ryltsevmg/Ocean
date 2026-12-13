/** Private, cancellable OAuth conversations for catalog model providers. */
import { ReadableStream } from 'node:stream/web'
import type { Context } from '@deepseek-ai/cordis'
import type { AuthorizationService } from '@ocean/ocean-authorization'
import { credentialKey, isCredentialKeySegment, type CredentialKey } from '@ocean/ocean-credentials'
import { Remote, RemoteError, TypertRemoteService, type RemoteStream } from '@ocean/ocean-typert-protocol'
import type { ModelOAuthAnswer, ModelOAuthFrame, ModelOAuthStatus, ModelOAuthTarget } from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Browser sign-in for models. */
    modelOAuthController: ModelOAuthController
  }
}

/** Only registered model OAuth flows can sign in. Previous Anthropic grants remain removable. */
export class ModelOAuthController extends TypertRemoteService {
  /** @param ctx - settings Host. */
  constructor(ctx: Context) {
    super(ctx, 'modelOAuthController', { namespace: 'modelOAuth' })
  }

  private lookup(provider: ModelOAuthTarget, operation: 'login' | 'manage'): CredentialKey | undefined {
    const id = typeof provider === 'string' ? provider : provider.provider
    if (!isCredentialKeySegment(id)) return undefined
    if (typeof provider !== 'string' && !/^[a-f0-9]{32}$/.test(provider.account)) return undefined
    const key = credentialKey(typeof provider === 'string' ? 'llm-pi-ai' : `llm-pi-ai-account-${provider.account}`, id)
    const auth = this.ctx.get('authorization')
    if (id === 'anthropic') {
      return operation === 'manage' && auth?.describe(credentialKey('llm-pi-ai', id)) !== undefined ? key : undefined
    }
    const flow = auth?.describe(key)
    return flow?.methods.some(method => method.id === 'oauth') === true ? key : undefined
  }

  /**
   * Check sign-in availability and local grant status without returning a token.
   * @param provider - catalog identifier or named account.
   * @returns stored grant presence, independent of external account validity.
   */
  @Remote
  async status(provider: ModelOAuthTarget): Promise<ModelOAuthStatus> {
    const key = this.lookup(provider, 'manage')
    const store = this.ctx.get('credentials')
    if (key === undefined || store === undefined) return 'unavailable'
    const record = await store.describeRecord(key)
    if (!record.writable || record.kind === 'api-key') return 'unavailable'
    return record.configured ? 'signed-in' : 'signed-out'
  }

  /**
   * Open one cancellable OAuth exchange with the initiating browser.
   * @param provider - catalog identifier or named account.
   * @param signal - cancelling the caller also withdraws the login.
   * @returns login prompts and completion on a private stream.
   */
  @Remote({ mode: 'stream' })
  login(provider: ModelOAuthTarget, signal: AbortSignal): RemoteStream<ModelOAuthFrame, ModelOAuthAnswer> {
    const key = this.lookup(provider, 'login')
    const invocation = this.ctx.invocation
    const auth = this.ctx.get('authorization')
    if (key === undefined || invocation === undefined || auth === undefined) {
      throw new RemoteError('gateway/bad-request', 'Provider login is unavailable', {})
    }
    const input = invocation.uplink<ModelOAuthAnswer>()
    const ready = this.status(provider)
    return (async function* () {
      if (await ready !== 'signed-out') throw new RemoteError('gateway/bad-request', 'Provider login is unavailable', {})
      yield* signIn(auth, key, input, signal)
    })()
  }

  /**
   * Remove the local sign-in without revoking access at the provider.
   * @param provider - catalog identifier or named account of the stored grant to remove locally.
   * @returns after the credential store has removed the grant.
   */
  @Remote
  async signOut(provider: ModelOAuthTarget): Promise<void> {
    const key = this.lookup(provider, 'manage')
    const store = this.ctx.get('credentials')
    if (key === undefined || store === undefined || await this.status(provider) !== 'signed-in') {
      throw new RemoteError('gateway/bad-request', 'Provider has no stored login', {})
    }
    await store.deleteRecord(key)
  }
}

/**
 * Forward one login conversation and redact provider exceptions.
 * @param auth - registered Host flows.
 * @param key - scoped OAuth credential.
 * @param input - answers from the initiating browser.
 * @param signal - stream lifetime.
 * @returns notices, prompts and a redacted final outcome.
 */
export async function* signIn(
  auth: AuthorizationService, key: CredentialKey, input: AsyncIterable<ModelOAuthAnswer>, signal: AbortSignal,
): AsyncGenerator<ModelOAuthFrame> {
  const lifetime = new AbortController()
  const active = AbortSignal.any([signal, lifetime.signal])
  const answers = input[Symbol.asyncIterator]()
  let sequence = 0
  const stream = new ReadableStream<ModelOAuthFrame>({
    start(controller) {
      const offer = (frame: ModelOAuthFrame): void => {
        if (!lifetime.signal.aborted) controller.enqueue(frame)
      }
      void auth.begin({
        key, method: 'oauth', signal: active,
        interaction: {
          notify({ message, url, code }) {
            offer({ kind: 'notice', message, ...url === undefined ? {} : { url }, ...code === undefined ? {} : { code } })
          },
          async prompt(question) {
            const id = ++sequence
            const stop = question.signal === undefined ? active : AbortSignal.any([active, question.signal])
            stop.throwIfAborted()
            const { message, kind } = question
            offer(kind === 'select'
              ? { id, kind, message, options: question.options.map(option => ({ id: option.id, label: option.label })) }
              : { id, kind, message, ...question.placeholder === undefined ? {} : { placeholder: question.placeholder } })
            const withdrawn = Promise.withResolvers<never>()
            const abort = (): void => {
              offer({ kind: 'withdraw', id })
              withdrawn.reject(stop.reason)
            }
            stop.addEventListener('abort', abort, { once: true })
            try {
              const reply = await Promise.race([answers.next(), withdrawn.promise])
              if (reply.done || reply.value.id !== id) throw new Error('Missing login answer')
              return reply.value.value
            } finally {
              stop.removeEventListener('abort', abort)
            }
          },
        },
      }).then((result) => { offer({ kind: result.status }) }, () => { offer({ kind: 'failed' }) })
        .finally(() => { if (!lifetime.signal.aborted) controller.close() })
    },
  })
  try {
    yield* stream.values({ preventCancel: true })
  } finally {
    lifetime.abort()
  }
}
