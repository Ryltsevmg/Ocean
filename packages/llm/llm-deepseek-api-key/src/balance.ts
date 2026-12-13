/** Explicit balance lookup for the official DeepSeek API-key route. */
import { attributionHeaders, LlmError, type LlmKeyLimit } from '@ocean/ocean-llm'

/**
 * Read available funds without exposing provider account details.
 * @param key - validated key for the official API.
 * @param signal - caller cancellation with provider timeout.
 * @returns reported balances by currency and whether API calls are blocked.
 */
export async function requestBalance(key: string, signal: AbortSignal): Promise<LlmKeyLimit> {
  const response = await fetch('https://api.deepseek.com/user/balance', {
    method: 'GET', redirect: 'error', signal,
    headers: { ...attributionHeaders(), authorization: `Bearer ${key}` },
  })
  if (!response.ok) {
    await response.body?.cancel()
    throw new LlmError('DeepSeek refused the balance request', 'DISCOVERY_FAILED', { status: response.status })
  }
  const reply = await response.json() as { is_available?: unknown; balance_infos?: unknown } | null
  if (typeof reply?.is_available !== 'boolean' || !Array.isArray(reply.balance_infos)) {
    throw new LlmError('DeepSeek omitted the balance', 'INVALID_RESPONSE')
  }
  const balances: NonNullable<LlmKeyLimit['balances']> = []
  const rows: readonly unknown[] = reply.balance_infos
  for (const raw of rows) {
    const row = raw as { currency?: unknown; total_balance?: unknown } | null
    const currency = row?.currency
    const amount = row?.total_balance
    if ((currency !== 'USD' && currency !== 'CNY') || typeof amount !== 'string'
      || !/^-?\d+(?:\.\d+)?$/.test(amount) || !Number.isFinite(Number(amount))) continue
    balances.push({ currency, amount: Number(amount) })
  }
  if (balances.length === 0) throw new LlmError('DeepSeek returned no supported currency', 'INVALID_RESPONSE')
  return { remaining: null, balances, exhausted: !reply.is_available }
}
