/** Authorization injection replacement keeps the latest account-flows synchronizer. */
import { expect, it } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import * as LlmPiAi from '@ocean/ocean-llm-pi-ai'

it('clears only the authorization wire installed by the latest injection', () => {
  const injections: Array<{ deps: readonly string[]; callback: (ctx: Context) => void }> = []
  const ctx = {
    inject: (deps: readonly string[], callback: (ctx: Context) => void) => {
      injections.push({ deps, callback })
      return {}
    },
    on: () => () => {},
    get: () => undefined,
    fiber: { entry: undefined },
    logger: { warn: () => {}, error: () => {} },
    llm: {
      registerConfigurableProviders: () => ({ replace: () => {} }),
      registerModelDiscovery: () => () => {},
      registerAdapter: () => ({ replace: () => {} }),
    },
  } as never
  LlmPiAi.apply(ctx, LlmPiAi.Config({}))
  const authorization = injections.find(entry => entry.deps.includes('authorization'))
  if (authorization === undefined) throw new Error('authorization injection was not registered')

  const disposers: Array<() => void> = []
  const authorized = (): Context => ({
    authorization: { registerFlow: () => () => {} },
    effect: (execute: () => () => void) => {
      disposers.push(execute())
      return () => {}
    },
  }) as never
  authorization.callback(authorized())
  authorization.callback(authorized())
  expect(disposers).toHaveLength(2)
  disposers[0]!()
  disposers[1]!()
})
