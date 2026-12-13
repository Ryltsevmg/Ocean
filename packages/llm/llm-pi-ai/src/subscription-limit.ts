/** Host-only subscription usage for Ocean's saved pi-ai OAuth grants. */
import type { CredentialStore, Models } from '@earendil-works/pi-ai'
import { LlmError, type LlmKeyLimit } from '@ocean/ocean-llm'
import { readBounded } from './discovery.ts'

type Window = NonNullable<LlmKeyLimit['windows']>[number]

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function percent(value: unknown): value is number {
  return typeof value === 'number' && value >= 0 && value <= 100
}

function codexWindow(data: unknown): Window[] {
  if (!record(data) || !percent(data.used_percent)) return []
  const seconds = data.limit_window_seconds
  if (typeof seconds !== 'number' || !Number.isSafeInteger(seconds) || seconds <= 0) return []
  const label = seconds % 86400 === 0 ? `${seconds / 86400}d`
    : seconds % 3600 === 0 ? `${seconds / 3600}h`
      : seconds % 60 === 0 ? `${seconds / 60}m` : `${seconds}s`
  const reset = data.reset_at
  const window: Window = { label, usedPercent: data.used_percent }
  if (typeof reset === 'number' && reset > 0 && Number.isSafeInteger(reset) && reset <= 8640000000000) {
    window.resetsAt = reset * 1000
  }
  return [window]
}

function copilotWindows(data: Record<string, unknown>): Window[] {
  const snapshots = data.quota_snapshots
  if (!record(snapshots)) return []
  const windows: Window[] = []
  for (const label of ['premium_interactions', 'chat', 'completions']) {
    const item = snapshots[label]
    if (!record(item) || item.unlimited === true || !percent(item.percent_remaining)) continue
    const window: Window = { label, usedPercent: 100 - item.percent_remaining }
    const reset = item.quota_reset_at ?? data.quota_reset_date_utc ?? data.quota_reset_date
    if (typeof reset === 'string' && Number.isFinite(Date.parse(reset))) window.resetsAt = Date.parse(reset)
    const limit = typeof item.entitlement === 'string' && /^\d+$/.test(item.entitlement) ? Number(item.entitlement) : item.entitlement
    if (typeof limit === 'number' && Number.isSafeInteger(limit) && limit >= 0) window.limit = limit
    const remaining = item.quota_remaining ?? item.remaining
    if (typeof remaining === 'number' && Number.isFinite(remaining) && remaining >= 0) window.remaining = remaining
    windows.push(window)
  }
  return windows
}

/**
 * Read subscription windows from the public-cloud account backing this route.
 * @param provider - installed subscription provider.
 * @param models - collection that refreshes expired Codex grants under the store lock.
 * @param credentials - store pinned to the same active accounts as the collection.
 * @param signal - request deadline and caller cancellation.
 * @returns disclosed usage, or undefined for an unsupported or absent grant.
 */
export async function subscriptionLimit(
  provider: 'openai-codex' | 'github-copilot', models: Models, credentials: CredentialStore, signal: AbortSignal,
): Promise<LlmKeyLimit | undefined> {
  const codex = provider === 'openai-codex'
  const url = codex ? 'https://chatgpt.com/backend-api/wham/usage' : 'https://api.github.com/copilot_internal/user'
  const headers: Record<string, string> = {}
  const resolved = codex ? await models.getAuth(provider, { signal }) : undefined
  const grant = await credentials.read(provider, { signal })
  if (grant?.type !== 'oauth') return undefined
  if (codex) {
    // A concurrent re-login may have replaced the workspace after getAuth.
    if (!grant.access || resolved?.auth.apiKey !== grant.access || typeof grant.accountId !== 'string' || !grant.accountId) return undefined
    headers.authorization = `Bearer ${grant.access}`
    headers['ChatGPT-Account-Id'] = grant.accountId
  } else {
    // pi-ai stores GitHub's device-flow token as refresh, and the short-lived model proxy token as access.
    if (!grant.refresh || grant.enterpriseUrl) return undefined
    headers.authorization = `Bearer ${grant.refresh}`
    headers.accept = 'application/json'
  }
  const response = await fetch(url, { signal, redirect: 'error', headers })
  if (!response.ok) {
    await response.body?.cancel()
    throw new LlmError('Subscription usage request refused', 'DISCOVERY_FAILED', { status: response.status })
  }
  const data: unknown = JSON.parse(await readBounded(response, url))
  if (!record(data)) return undefined
  const rate = data.rate_limit
  const windows = !codex ? copilotWindows(data)
    : record(rate) ? [rate.primary_window, rate.secondary_window].flatMap(codexWindow) : []
  if (windows.length === 0) return undefined
  const result: LlmKeyLimit = { remaining: null, windows }
  const plan = codex ? data.plan_type : data.copilot_plan
  if (typeof plan === 'string' && /^[a-zA-Z0-9 _+-]{1,48}$/.test(plan)) result.plan = plan
  const credits = data.credits
  if (codex && record(rate) && rate.limit_reached === true && rate.allowed === false
    && (!record(credits) || (!credits.has_credits && !credits.unlimited && !(Number(credits.balance) > 0)))) {
    result.exhausted = true
  }
  return result
}
