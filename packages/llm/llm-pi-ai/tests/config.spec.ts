import { describe, expect, it } from 'vitest'
import { assertServiceable, Config, resolveProfiles, type Options } from '../src/config.ts'

/** Validate one hand-declared route, with the caller's fields layered onto it. */
const routeWith = (profile: Record<string, unknown>): (() => unknown) =>
  () => ({ providers: Config({
    providers: {
      'acme-gateway': {
        api: 'openai-completions',
        baseURL: 'https://acme.test',
        models: [{ id: 'm' }],
        ...profile,
      },
    },
  }).providers.get() })

/** Validate that route with the caller's fields on its single model entry. */
const configWith = (model: Record<string, unknown>): (() => unknown) =>
  routeWith({ models: [{ id: 'm', ...model }] })

describe('reasoning schema boundary', () => {
  it('accepts an empty provider section and propagates unexpected catalog failures', () => {
    expect(() => { assertServiceable({}) }).not.toThrow()
    const failure = new TypeError('model metadata lookup failed')
    expect(() => resolveProfiles({ openrouter: { models: [{
      id: '111',
      get name(): string { throw failure },
    }], api: 'openai-completions' } }, 'deferred')).toThrow(failure)
  })

  it('rejects a level pi-ai does not know at the write that produced it', () => {
    expect(configWith({ reasoningEfforts: { ultra: 'x' } })).toThrow(/"off"/)
    expect(configWith({ reasoningEfforts: { high: 42 } })).toThrow()
  })

  it('keeps false distinguishable from an absent declaration', () => {
    type Materialized = { providers: Record<string, { models?: { reasoningEfforts?: unknown }[] }> }
    const withFalse = configWith({ reasoningEfforts: false })() as Materialized
    expect(withFalse.providers['acme-gateway']?.models?.[0]?.reasoningEfforts).toBe(false)
    const absent = configWith({})() as Materialized
    expect(absent.providers['acme-gateway']?.models?.[0]?.reasoningEfforts).toBeUndefined()
  })

  it('rejects a thinking format outside the offered set', () => {
    expect(configWith({ compat: { thinkingFormat: 'quantum' } })).toThrow(/expected/)
  })

  it('accepts Baseten template arguments and completion controls', () => {
    expect(configWith({
      compat: {
        supportsFinishReason: false,
        thinkingFormat: 'baseten',
        chatTemplateArgs: { enable_thinking: { $var: 'thinking.enabled' } },
        supportsThinkingTokenBudget: true,
      },
    })).not.toThrow()
  })
})

describe('modality schema boundary', () => {
  it('rejects a modality pi-ai does not know, at either level', () => {
    expect(configWith({ input: ['audio'] })).toThrow(/expected/)
    expect(routeWith({ defaultInput: ['text', 'audio'] })).toThrow(/expected/)
  })

  it('refuses a route whose models could accept nothing', () => {
    // The pair the settings seam runs: the schema accepts the empty list as
    // well-typed, and the namespace validator is what refuses it. Asserting
    // only the schema would report this route as writable.
    expect(routeWith({ defaultInput: [] })).not.toThrow()
    expect(() => { assertServiceable(routeWith({ defaultInput: [] })() as Options) })
      .toThrow(/defaultInput must name at least one modality/)
  })

  type Materialized = {
    providers: Record<string, { defaultInput?: unknown; models?: { input?: unknown }[] }>
  }

  it('materializes an absent entry list as empty and an absent route list as text', () => {
    // The empty-list inheritance rule exists because of exactly this: an entry
    // that declares nothing reaches resolution as `[]`, not as `undefined`.
    const absent = configWith({})() as Materialized
    expect(absent.providers['acme-gateway']?.models?.[0]?.input).toEqual([])
    expect(absent.providers['acme-gateway']?.defaultInput).toEqual(['text'])
  })
})

describe('request image policy bounds', () => {
  it.each([
    ['requestImagePixelBudget', 0, /requestImagePixelBudget must be a positive safe integer/],
    ['requestImagePixelBudget', Number.MAX_SAFE_INTEGER + 1, /requestImagePixelBudget must be a positive safe integer/],
    ['requestImageMaxBytes', 0, /requestImageMaxBytes must be a positive safe integer/],
    ['requestImageMaxBytes', 1.5, /requestImageMaxBytes must be a positive safe integer/],
  ] as const)('rejects %s=%s at service resolution', (field, value, message) => {
    const programmatic = {
      providers: {
        'acme-gateway': {
          api: 'openai-completions',
          baseURL: 'https://acme.test',
          models: [{ id: 'm' }],
          [field]: value,
        },
      },
    } as Options
    expect(() => {
      assertServiceable(programmatic)
    }).toThrow(message)
  })
})

describe('named account validation', () => {
  const id = '0123456789abcdef0123456789abcdef'
  const accounts = { [id]: { method: 'oauth' as const, displayName: 'Work' } }
  it('limits Host profiles to native cloud endpoints and preserves primary keys', () => {
    const profile = { activeAccount: id, apiKeyEnv: 'PRIMARY', accounts: { [id]: { method: 'host' as const, displayName: 'Host' } } }
    expect(() => resolveProfiles({ openai: profile })).toThrow(/Host cloud profiles/)
    for (const provider of ['google-vertex', 'amazon-bedrock']) {
      const resolved = resolveProfiles({ [provider]: profile }).get(provider)!
      expect(resolved.apiKeyEnv).toBeUndefined()
      expect(resolved.piProvider?.getModels().length).toBeGreaterThan(0)
      expect(profile.apiKeyEnv).toBe('PRIMARY')
      expect(() => resolveProfiles({ [provider]: { ...profile, baseURL: 'https://proxy.example' } })).toThrow(/catalog protocol/)
    }
  })

  it('refuses unknown, malformed or unsupported accounts', () => {
    expect(() => resolveProfiles({ openrouter: { activeAccount: id } })).toThrow(/does not exist/)
    expect(() => resolveProfiles({ openrouter: { accounts: { bad: accounts[id] } } })).toThrow(/hexadecimal/)
    expect(() => resolveProfiles({ 'custom-route': { accounts } })).toThrow(/catalog provider/)
    expect(() => resolveProfiles({ zai: { accounts } })).toThrow(/does not offer OAuth/)
  })
  it('keeps named grants away from custom endpoints and competing authorization headers', () => {
    const profile = { activeAccount: id, accounts }
    expect(() => resolveProfiles({ openrouter: { ...profile, baseURL: 'https://other.invalid' } })).toThrow(/catalog endpoint/)
    expect(() => resolveProfiles({ openrouter: { ...profile, headers: { Authorization: 'fixture' } } })).toThrow(/headers/)
    expect(resolveProfiles({ openrouter: { ...profile, apiKeyEnv: 'MY_PRIMARY' } }).get('openrouter')?.apiKeyEnv).toBeUndefined()
  })
})

it('rejects unknown, self-referential and custom endpoint fallback accounts', () => {
  const id = 'a'.repeat(32)
  const profile = { fallbackAccount: id, accounts: { [id]: { method: 'api-key' as const, displayName: 'Backup' } } }
  for (const extra of [
    { accounts: {} }, { activeAccount: id }, { baseURL: 'https://proxy.example' },
    { api: 'openai-completions' }, { headers: { 'x-extra': '1' } },
  ]) {
    expect(() => resolveProfiles({ openrouter: { ...profile, ...extra } })).toThrow(/fallback/i)
  }
  expect(() => resolveProfiles({
    zai: { fallbackAccount: id, accounts: { [id]: { method: 'api-key' as const, displayName: 'Backup' } } },
  })).toThrow(/fallback/i)
  const codex = resolveProfiles({
    'openai-codex': { fallbackAccount: id, accounts: { [id]: { method: 'oauth' as const, displayName: 'Backup' } } },
  }).get('openai-codex')
  expect(codex?.fallbackAccount).toBe(id)
})
