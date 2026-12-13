/**
 * Answering "which models can this provider serve?" for the configuration
 * surface's "fetch available models" action.
 *
 * Catalog reads return local capabilities and reasoning levels. A live
 * refresh requests the saved endpoint, leaving selection and persistence
 * to the user. Draft endpoints can be interrogated before they are saved.
 *
 * OpenAI-compatible, Anthropic Messages, and Gemini protocols are interrogated
 * through their native model-listing endpoints. The OpenAI and Anthropic parser
 * accepts the standard `data` array and the enriched `models` map some
 * compatible gateways expose; Gemini replies with its own `models` array.
 * Every other protocol reports that it cannot be interrogated so the surface
 * falls back to hand-entry rather than guessing its response fields.
 *
 * @module ocean-llm-pi-ai/discovery
 */

import { INVALID_CREDENTIAL_CODE, LlmError, normalizeApiKey } from '@ocean/ocean-llm'
import type { LlmDiscoveredModel, LlmKeyLimit, LlmModelDiscoveryOperation } from '@ocean/ocean-llm'
import { attributionHeaders } from '@ocean/ocean-llm'
import { catalogModels, THINKING_LEVELS } from './catalog.ts'
import { getSupportedThinkingLevels } from './models.ts'

/**
 * Protocols whose model listing this module can read. OpenAI protocols use
 * bearer auth at `GET {baseURL}/models`; Anthropic Messages uses `x-api-key`
 * and `anthropic-version` at its native `GET /v1/models`; Gemini uses
 * `x-goog-api-key` at `GET {baseURL}/models`. Azure is absent
 * despite its OpenAI lineage — it authenticates with an `api-key` header and
 * requires an `api-version` query — and Codex authenticates through OAuth;
 * guessing at either would report an authentication failure as a provider
 * with no models. pi-ai's remaining protocols are absent for the same reason.
 * The route protocol table in `provider.ts` may name a protocol absent here;
 * discovery reports it as unsupported.
 */
const LISTABLE_PROTOCOLS: ReadonlySet<string> = new Set([
  'anthropic-messages',
  'google-generative-ai',
  'openai-completions',
  'openai-responses',
])

/** Stable API version required by Anthropic's model-listing endpoint. */
const ANTHROPIC_VERSION = '2023-06-01'

/** Largest model-list page accepted by Anthropic's public endpoint; discovery reads one page and does not follow `has_more`. */
const ANTHROPIC_MODEL_LIMIT = 1000

/** Largest model-list page accepted by the Gemini API; discovery reads one page and does not follow `nextPageToken`. */
const GEMINI_MODEL_LIMIT = 1000

/**
 * Endpoint replies larger than this are refused. The endpoint is whatever URL
 * the user typed, so the ceiling holds on the bytes actually read rather than
 * on the length the server claims — the same two-stage shape `ocean-web-fetch`
 * uses for its own caller-supplied URLs, except that a truncated model listing
 * is not parseable, so overflow rejects instead of truncating.
 */
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024

/** Read only the official endpoint for the saved route, never a proxy or draft.
 * @param provider - active provider id.
 * @param baseURL - saved base URL, absent for the built-in route.
 * @param key - active saved API key.
 * @param signal - caller cancellation with the provider deadline.
 * @returns provider quota information or undefined for an unsupported route.
 */
export async function providerKeyLimit(
  provider: string, baseURL: string | undefined, key: string, signal: AbortSignal,
): Promise<LlmKeyLimit | undefined> {
  const base = baseURL?.replace(/\/+$/, '')
  const zai = provider === 'zai' && (base === undefined || base === 'https://api.z.ai/api/coding/paas/v4')
  const openRouter = provider === 'openrouter' && (base === undefined || base === 'https://openrouter.ai/api/v1')
  if (!zai && !openRouter) return undefined
  const url = zai ? 'https://api.z.ai/api/monitor/usage/quota/limit' : 'https://openrouter.ai/api/v1/key'
  const response = await fetch(url, {
    method: 'GET', signal, redirect: 'error',
    headers: { ...attributionHeaders(), authorization: zai ? key : `Bearer ${key}` },
  })
  if (!response.ok) {
    await response.body?.cancel()
    throw new LlmError('Provider refused the key limit request', 'DISCOVERY_FAILED', { status: response.status })
  }
  const body: unknown = JSON.parse(await readBounded(response, url))
  return zai ? codingPlanLimit(body) : openRouterLimit(body)
}

function codingPlanLimit(body: unknown): LlmKeyLimit {
  const reply = body as { success?: unknown; data?: { level?: unknown; limits?: unknown } } | null
  const data = reply?.data
  if (reply?.success !== true || !Array.isArray(data?.limits)) {
    throw new LlmError('Z.ai did not return a Coding Plan quota', 'DISCOVERY_FAILED')
  }
  const windows: NonNullable<LlmKeyLimit['windows']> = []
  const limits: readonly unknown[] = data.limits
  for (const raw of limits) {
    const item = raw as Record<string, unknown> | null
    if (item?.['type'] !== 'CREDIT_LIMIT' && item?.['type'] !== 'TOKENS_LIMIT') continue
    const label = item['unit'] === 3 && item['number'] === 5 ? '5h'
      : item['unit'] === 6 && item['number'] === 1 ? '7d' : undefined
    const usedPercent = item['percentage']
    const resetsAt = item['nextResetTime']
    const remaining = item['remaining']
    const limit = item['usage']
    if (!label || !nonnegative(usedPercent) || usedPercent > 100) continue
    windows.push({
      label, usedPercent,
      ...nonnegative(resetsAt) && resetsAt >= 1e12 && resetsAt < 1e13 ? { resetsAt } : {},
      ...nonnegative(remaining) && nonnegative(limit) && limit > 0 && remaining <= limit ? { remaining, limit } : {},
    })
  }
  if (windows.length === 0) throw new LlmError('Z.ai omitted supported Coding Plan windows', 'DISCOVERY_FAILED')
  const level = data.level
  const plan = typeof level === 'string' && /^(lite|pro|max|ultra|plus|enterprise)$/i.test(level)
    ? `GLM Coding Plan ${level}` : 'GLM Coding Plan'
  // A full rolling window can still be backed by a separate credits pack.
  return { remaining: null, plan, windows }
}

function openRouterLimit(body: unknown): LlmKeyLimit {
  if (typeof body === 'object' && body !== null && 'data' in body) {
    const { data } = body
    if (typeof data === 'object' && data !== null && 'limit_remaining' in data) {
      const remaining = data.limit_remaining
      if (remaining === null || (typeof remaining === 'number' && Number.isFinite(remaining))) {
        const result: LlmKeyLimit = { remaining }
        if ('limit' in data && nonnegative(data.limit)) result.limit = data.limit
        if ('usage' in data && nonnegative(data.usage)) result.usage = data.usage
        if ('is_free_tier' in data && typeof data.is_free_tier === 'boolean') result.isFreeTier = data.is_free_tier
        if ('limit_reset' in data) {
          const reset = data.limit_reset
          if (reset === 'daily' || reset === 'weekly' || reset === 'monthly') result.reset = reset
        }
        const daily = 'free_model_daily_requests' in data ? data.free_model_daily_requests : undefined
        if (typeof daily === 'object' && daily !== null && 'limit' in daily && 'remaining' in daily
          && nonnegative(daily.limit) && nonnegative(daily.remaining)
          && Number.isSafeInteger(daily.limit) && Number.isSafeInteger(daily.remaining)) {
          result.freeRequests = { remaining: daily.remaining, limit: daily.limit }
        }
        return result
      }
    }
  }
  throw new LlmError('OpenRouter omitted a valid key limit', 'DISCOVERY_FAILED')
}

/** Capacity fields nested by enriched model-directory replies. */
interface ListingLimit {
  context?: unknown
  output?: unknown
}

/** Per-route capacities OpenRouter nests under each entry. */
interface ListingTopProvider {
  max_completion_tokens?: unknown
}

/** One entry of a supported `GET /models` reply. */
interface ListingEntry {
  id?: unknown
  /** Common gateway extensions; absent from the official listings. */
  name?: unknown
  display_name?: unknown
  displayName?: unknown
  contextWindow?: unknown
  context_window?: unknown
  context_length?: unknown
  max_input_tokens?: unknown
  maxOutputTokens?: unknown
  max_tokens?: unknown
  max_output_tokens?: unknown
  maxTokens?: unknown
  limit?: ListingLimit | null
  top_provider?: ListingTopProvider | null
  pricing?: { prompt?: unknown; completion?: unknown } | null
  cost?: { input?: unknown; output?: unknown } | null
  capabilities?: { effort?: Record<string, { supported?: unknown } | undefined> } | null
  reasoning?: { supported_efforts?: unknown; mandatory?: unknown } | null
  reasoning_options?: unknown
  supported_parameters?: unknown
  input_modalities?: unknown
  architecture?: { input_modalities?: unknown } | null
}

function nonnegative(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

function perMillion(value: unknown): number | undefined {
  if (typeof value !== 'string' || !/^\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(value)) return undefined
  return Number((Number(value) * 1_000_000).toPrecision(12))
}

function listingMetadata(entry: ListingEntry): Pick<LlmDiscoveredModel, 'cost' | 'reasoningEfforts'> {
  const result: Pick<LlmDiscoveredModel, 'cost' | 'reasoningEfforts'> = {}
  const input = entry.pricing ? perMillion(entry.pricing.prompt) : entry.cost?.input
  const output = entry.pricing ? perMillion(entry.pricing.completion) : entry.cost?.output
  if (nonnegative(input) && nonnegative(output)) result.cost = { input, output }
  const options: readonly ({ type?: unknown; values?: unknown } | null)[] = Array.isArray(entry.reasoning_options)
    ? entry.reasoning_options : []
  const efforts: unknown = entry.reasoning?.supported_efforts ?? options.find(option => option?.type === 'effort')?.values
  const levels = THINKING_LEVELS.filter(level => level !== 'off' && (Array.isArray(efforts)
    ? efforts.includes(level) : entry.capabilities?.effort?.[level]?.supported === true))
  if (levels.length > 0) {
    result.reasoningEfforts = {
      ...entry.reasoning?.mandatory === false ? { off: null } : {},
      ...Object.fromEntries(levels.map(level => [level, level])),
    }
  }
  return result
}

/** A positive integer field of a listing entry, or `undefined` when absent or unusable. */
function capacity(...candidates: readonly unknown[]): number | undefined {
  for (const candidate of candidates) {
    if (typeof candidate === 'number' && Number.isInteger(candidate) && candidate > 0) return candidate
  }
  return undefined
}

/** A non-empty string field of a listing entry, or `undefined`. */
function label(...candidates: readonly unknown[]): string | undefined {
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.length > 0) return candidate
  }
  return undefined
}

/**
 * Join the endpoint base with the protocol's listing path. The base is
 * treated as a prefix rather than a URL to resolve against, so a deployment
 * path such as `https://gateway.example/openai/v1` keeps its segments instead
 * of losing them to `URL` resolution. OpenAI protocols list at
 * `{baseURL}/models`, and Gemini at `{baseURL}/models` with a page size,
 * because its `baseURL` already carries the API version. Anthropic lists at
 * `{root}/v1/models`, where the root is the base without trailing slashes and
 * without one trailing `/v1` segment: gateway documentation publishes both
 * spellings of the same root. Only this listing URL normalizes that segment;
 * model requests receive the configured `baseURL` unchanged.
 */
function listingUrl(baseURL: string, api: string): string {
  const base = baseURL.replace(/\/+$/, '')
  if (api === 'google-generative-ai') return `${base}/models?pageSize=${String(GEMINI_MODEL_LIMIT)}`
  if (api !== 'anthropic-messages') return `${base}/models`
  const root = base.endsWith('/v1') ? base.slice(0, -3) : base
  return `${root}/v1/models?limit=${String(ANTHROPIC_MODEL_LIMIT)}`
}

/**
 * Read a reply body, refusing one that outgrows the ceiling. A declared length
 * is checked first so an honest server is turned away without transferring
 * anything; the accumulated total is what actually enforces the bound, because
 * a server that under-declares (or streams) tells us nothing up front.
 * @param response - unconsumed provider response.
 * @param url - endpoint without credentials for diagnostics.
 * @returns UTF-8 response text within the listing size limit.
 */
export async function readBounded(response: Response, url: string): Promise<string> {
  const oversized = (): LlmError =>
    new LlmError(`${url} answered with more than ${MAX_RESPONSE_BYTES} bytes`, 'DISCOVERY_FAILED')
  const declared = Number(response.headers.get('content-length') ?? Number.NaN)
  if (Number.isFinite(declared) && declared > MAX_RESPONSE_BYTES) {
    await response.body?.cancel()
    throw oversized()
  }
  /* v8 ignore next -- fetch always exposes a body stream on a 2xx Response; the null guard is defensive. */
  if (response.body === null) return ''
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > MAX_RESPONSE_BYTES) throw oversized()
      chunks.push(value)
    }
  } finally {
    /* v8 ignore next 4 -- cancel() after a completed or abandoned read settles without rejecting; unobserved best-effort cleanup. */
    await reader.cancel().catch(() => {
      // Cancel after a drained read, or after this function walked away from
      // an oversized one, is cleanup; the reply is already decided either way.
    })
  }
  const body = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    body.set(chunk, offset)
    offset += chunk.byteLength
  }
  return new TextDecoder().decode(body)
}

/**
 * Read one supported model-listing reply. The standard `data` array takes
 * precedence when both supported formats are present. An enriched `models`
 * map uses each property key as the endpoint-facing id; its nested `id` is
 * only a fallback for an empty key because gateways may put a canonical model
 * identity there instead of the alias they accept on requests. Only
 * object-valued map entries are models; primitive properties are ignored
 * because they may be directory metadata rather than model records.
 *
 * Entries without a usable id are skipped rather than failing the whole
 * interrogation: a single malformed row should not deny the user the rest of
 * a working endpoint's catalog. Missing names fall back to the adopted id so
 * the Web form receives a complete human-readable row.
 */
function readListing(body: unknown): LlmDiscoveredModel[] {
  const listing = body as { data?: unknown; models?: unknown } | null
  const data = listing?.data
  let listed: { readonly key?: string; readonly raw: unknown }[]
  if (Array.isArray(data)) {
    const rows = data as readonly unknown[]
    listed = rows.map(raw => ({ raw }))
  } else {
    const models = listing?.models
    if (models === null || typeof models !== 'object' || Array.isArray(models)) {
      throw new LlmError(
        'the endpoint\'s model listing has neither a "data" array nor a "models" object; '
        + 'enter this provider\'s models by hand',
        'DISCOVERY_FAILED',
      )
    }
    listed = Object.entries(models as Record<string, unknown>)
      .filter(([, raw]) => raw !== null && typeof raw === 'object' && !Array.isArray(raw))
      .map(([key, raw]) => ({ key, raw }))
  }
  const models: LlmDiscoveredModel[] = []
  for (const { key, raw } of listed) {
    const entry = raw as ListingEntry | null
    const id = label(key, entry?.id)
    if (id === undefined) continue
    const name = label(entry?.name, entry?.display_name, entry?.displayName) ?? id
    const inputs = entry?.input_modalities ?? entry?.architecture?.input_modalities
    const inputModalities = Array.isArray(inputs)
      ? (['text', 'image'] as const).filter(type => inputs.includes(type)) : []
    const contextWindow = capacity(
      entry?.contextWindow,
      entry?.context_window,
      entry?.context_length,
      entry?.max_input_tokens,
      entry?.limit?.context,
    )
    const maxTokens = capacity(
      entry?.maxOutputTokens,
      entry?.max_output_tokens,
      entry?.maxTokens,
      entry?.max_tokens,
      entry?.limit?.output,
      entry?.top_provider?.max_completion_tokens,
    )
    models.push({
      id,
      name,
      ...entry && listingMetadata(entry),
      ...Array.isArray(entry?.supported_parameters) && entry.supported_parameters.includes('tools')
        ? { supportsTools: true } : {},
      ...inputModalities.length === 0 ? {} : { inputModalities },
      ...contextWindow === undefined ? {} : { contextWindow },
      ...maxTokens === undefined ? {} : { maxTokens },
    })
  }
  return models
}

/** One entry of a Gemini `GET /models` reply. */
interface GeminiListingEntry {
  name?: unknown
  displayName?: unknown
  inputTokenLimit?: unknown
  outputTokenLimit?: unknown
  supportedGenerationMethods?: unknown
}

/**
 * Read a Gemini model-listing reply. Each entry's `name` is a resource name
 * such as `models/gemini-2.5-pro`; the request id is that name without the
 * `models/` prefix, because pi-ai's Gemini protocol sends the bare id. Entries
 * that declare generation methods without `generateContent`, such as embedding
 * models, cannot serve a conversation and are skipped.
 */
function readGeminiListing(body: unknown): LlmDiscoveredModel[] {
  const listed = (body as { models?: unknown } | null)?.models
  if (!Array.isArray(listed)) {
    throw new LlmError(
      'the endpoint\'s model listing has no "models" array; enter this provider\'s models by hand',
      'DISCOVERY_FAILED',
    )
  }
  const models: LlmDiscoveredModel[] = []
  for (const raw of listed as readonly unknown[]) {
    const entry = raw as GeminiListingEntry | null
    const methods = entry?.supportedGenerationMethods
    if (Array.isArray(methods) && !methods.includes('generateContent')) continue
    const id = label(entry?.name)?.replace(/^models\//, '')
    if (id === undefined || id.length === 0) continue
    const contextWindow = capacity(entry?.inputTokenLimit)
    const maxTokens = capacity(entry?.outputTokenLimit)
    models.push({
      id,
      name: label(entry?.displayName) ?? id,
      ...contextWindow === undefined ? {} : { contextWindow },
      ...maxTokens === undefined ? {} : { maxTokens },
    })
  }
  return models
}

/**
 * Accept one probe key, or refuse it before the header is built. Without this
 * the `fetch` below would throw a ByteString `TypeError` that this function's
 * catch reports as `could not reach <url>` — blaming the network for a local,
 * deterministic fault.
 * @param raw - the key typed into the form or read from storage.
 * @returns the trimmed, usable key.
 */
function usableProbeKey(raw: string): string {
  const checked = normalizeApiKey(raw)
  if (checked.ok) return checked.value
  throw new LlmError(
    checked.reason === 'empty'
      ? 'this provider\'s API key is blank; enter it on the Models page, or clear it to probe unauthenticated'
      : 'this provider\'s API key contains characters no HTTP header can carry; paste the raw key only',
    INVALID_CREDENTIAL_CODE,
  )
}

/** Host-owned profile inputs that a configuration draft deliberately omits. */
export interface StoredModelDiscoveryProfile {
  /** Deployment headers configured on the named route. */
  readonly headers: Readonly<Record<string, string>> | undefined
  /** Resolve the named route's credential only when the draft carries none. */
  readonly resolveApiKey: () => Promise<string | undefined>
}

/**
 * Interrogate one draft provider endpoint for the models it advertises.
 * @param request - the endpoint, protocol, and one-shot credential to use.
 * @param storedProfile - Host-owned headers and lazy credential resolution for
 *   the named route. It is read only on the path that reaches the network; the
 *   credential is resolved only when the draft carries none.
 * @returns the advertised models in endpoint order.
 * @throws LlmError when the protocol has no readable listing, the endpoint
 *   refuses or fails the request, or the reply is not a model listing.
 */
export async function discoverModels(
  request: LlmModelDiscoveryOperation,
  storedProfile?: () => StoredModelDiscoveryProfile | undefined,
): Promise<readonly LlmDiscoveredModel[]> {
  // A catalog route already has its answer, and a better one: the installed
  // entries carry context windows and output caps no listing endpoint reports.
  if (request.provider !== undefined) {
    const installed = catalogModels(request.provider)
    if (installed.size > 0) {
      return [...installed.values()].map(model => ({
        id: model.id,
        name: model.name,
        contextWindow: model.contextWindow,
        maxTokens: model.maxTokens,
        inputModalities: [...model.input],
        ...model.cost.input > 0 || model.cost.output > 0
          ? { cost: { input: model.cost.input, output: model.cost.output } } : {},
        ...model.supportsTools === undefined ? {} : { supportsTools: model.supportsTools },
        reasoningEfforts: model.reasoning
          ? Object.fromEntries(getSupportedThinkingLevels(model).map(level => [
            level, model.thinkingLevelMap?.[level] ?? (level === 'off' ? null : level),
          ]))
          : false,
      }))
    }
  }
  if (request.baseURL === undefined || request.baseURL.length === 0) {
    throw new LlmError(
      `pi-ai ships no catalog for provider "${request.provider ?? ''}", so its models can only come from its`
      + " endpoint; set a baseURL, or enter this provider's models by hand",
      'DISCOVERY_FAILED',
    )
  }
  // A draft that has not chosen a protocol yet is asked as OpenAI Chat
  // Completions: it is the shape a gateway is overwhelmingly likely to speak,
  // and the alternative — refusing until the field is filled — would withhold
  // the action from the case it exists for. The cost is a misdirected message
  // when the endpoint speaks something else (an Anthropic gateway answers 401,
  // which reads as a credential problem), and hand-entry remains the way out.
  const api = request.api ?? 'openai-completions'
  if (!LISTABLE_PROTOCOLS.has(api)) {
    throw new LlmError(
      `pi-ai protocol "${api}" has no model listing this build can read; enter this provider's models by hand`,
      'DISCOVERY_UNSUPPORTED',
    )
  }
  const url = listingUrl(request.baseURL, api)
  // A key typed into the form wins: it may replace the stored key that is
  // failing. The stored profile is asked past the catalog and protocol checks,
  // and its credential resolver remains lazy so a typed key cannot fail over a
  // stored credential it supersedes. A route may still authenticate through a
  // deployment-owned Authorization header when neither key exists.
  const stored = storedProfile?.()
  const supplied = request.apiKey ?? await stored?.resolveApiKey()
  const apiKey = supplied === undefined ? undefined : usableProbeKey(supplied)
  let response: Response
  try {
    const headers = new Headers(stored?.headers === undefined ? undefined : Object.entries(stored.headers))
    headers.set('accept', 'application/json')
    if (api === 'anthropic-messages') {
      headers.set('anthropic-version', ANTHROPIC_VERSION)
      if (apiKey !== undefined) headers.set('x-api-key', apiKey)
    } else if (api === 'google-generative-ai') {
      if (apiKey !== undefined) headers.set('x-goog-api-key', apiKey)
    } else if (apiKey !== undefined) {
      headers.set('authorization', `Bearer ${apiKey}`)
    }
    for (const [name, value] of Object.entries(attributionHeaders())) headers.set(name, value)
    response = await fetch(url, {
      method: 'GET',
      ...request.checkConnection || request.refreshCatalog ? { redirect: 'error' } : {},
      headers,
      ...request.signal === undefined ? {} : { signal: request.signal },
    })
  } catch (error: unknown) {
    if (request.signal?.aborted) {
      throw new LlmError('model discovery aborted by caller', 'ABORTED', { cause: error })
    }
    throw new LlmError(`could not reach ${url}`, 'DISCOVERY_FAILED', { cause: error })
  }
  if (!response.ok) {
    throw new LlmError(
      `${url} answered ${response.status}${response.status === 401 || response.status === 403 ? '; check the API key' : ''}`,
      'DISCOVERY_FAILED',
      { status: response.status },
    )
  }
  let text: string
  try {
    text = await readBounded(response, url)
  } catch (error: unknown) {
    // Cancellation during the body read rejects with the abort reason, which
    // may be any value; the caller gets the same coded failure it would have
    // for a cancellation before the request went out.
    if (request.signal?.aborted) {
      throw new LlmError('model discovery aborted by caller', 'ABORTED', { cause: error })
    }
    throw error
  }
  let body: unknown
  try {
    body = JSON.parse(text)
  } catch (error: unknown) {
    throw new LlmError(`${url} did not answer with JSON`, 'DISCOVERY_FAILED', { cause: error })
  }
  const models = api === 'google-generative-ai' ? readGeminiListing(body) : readListing(body)
  if (!request.refreshCatalog) return models
  const secrets = [apiKey, ...Object.values(stored?.headers ?? {})].filter((value): value is string => !!value)
  return models.filter(model => !secrets.some(value => model.id.includes(value) || model.name?.includes(value)))
}
