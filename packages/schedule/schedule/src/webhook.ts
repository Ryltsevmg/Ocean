/** Admission rules for the schedule webhook trigger route. */
import { createHmac, timingSafeEqual } from 'node:crypto'

/** One configured trigger row. */
export interface ScheduleWebhookConfig {
  /** Existing Schedule task id. */
  readonly id: string
  /** Bearer token required on every delivery. */
  readonly token: string
  /** Header naming a producer replay key; omission admits every delivery. */
  readonly dedupeHeader?: string
  /** Header carrying the raw-body HMAC when body signing is configured. */
  readonly hmacHeader?: string
  /** Shared secret for the raw-body HMAC; requires `hmacHeader`. */
  readonly hmacSecret?: string
}

/** Route admission outcome. */
export type WebhookAdmission = 'ok' | 'unauthorized' | 'duplicate' | 'rate-limited'

/** Per-task token comparison and replay/rate admission. */
export class WebhookAdmissionGate {
  private readonly seen = new Map<string, number>()
  private readonly rates = new Map<string, number[]>()
  private readonly windowMs = 60_000
  private readonly dedupeMs = 10 * 60_000

  /**
   * @param rows - configured trigger rows keyed by task id.
   * @param maxPerWindow - admissions allowed per task in one minute.
   */
  constructor(readonly rows: readonly ScheduleWebhookConfig[], private readonly maxPerWindow = 60) {}

  /**
   * Find one configured row.
   * @param id - path task id.
   * @returns the row, or undefined when no route is configured.
   */
  row(id: string): ScheduleWebhookConfig | undefined {
    return this.rows.find(row => row.id === id)
  }

  /**
   * Compare a supplied token in constant time.
   * @param supplied - route token.
   * @param expected - configured token.
   * @returns whether the bytes match.
   */
  authorized(supplied: string, expected: string): boolean {
    const left = Buffer.from(supplied)
    const right = Buffer.from(expected)
    return left.length === right.length && timingSafeEqual(left, right)
  }

  /**
   * Admit one delivery, recording its replay key and rate slot.
   * @param id - task id.
   * @param dedupe - producer replay key, when configured.
   * @param now - admission instant.
   * @returns the admission outcome.
   */
  admit(id: string, dedupe: string | undefined, now = Date.now()): WebhookAdmission {
    const row = this.row(id)
    if (row === undefined) return 'unauthorized'
    this.prune(now)
    if (row.dedupeHeader !== undefined && dedupe !== undefined) {
      const key = `${id}\0${dedupe}`
      if (this.seen.has(key)) return 'duplicate'
      this.seen.set(key, now)
    }
    const slots = this.rates.get(id) ?? []
    if (slots.length >= this.maxPerWindow) return 'rate-limited'
    slots.push(now)
    this.rates.set(id, slots)
    return 'ok'
  }

  private prune(now: number): void {
    for (const [key, at] of this.seen) if (now - at > this.dedupeMs) this.seen.delete(key)
    for (const [id, slots] of this.rates) {
      const kept = slots.filter(at => now - at <= this.windowMs)
      if (kept.length === 0) this.rates.delete(id)
      else this.rates.set(id, kept)
    }
  }
}

/**
 * Verify a hex-encoded SHA-256 HMAC over the raw body.
 * @param secret - configured shared secret.
 * @param body - exact request bytes.
 * @param supplied - header value.
 * @returns whether the digest matches.
 */
export function verifyWebhookHmac(secret: string, body: Uint8Array, supplied: string): boolean {
  const expected = createHmac('sha256', secret).update(body).digest()
  const actual = supplied.startsWith('sha256=') ? supplied.slice('sha256='.length) : supplied
  if (!/^[0-9a-f]{64}$/iu.test(actual)) return false
  const bytes = Buffer.from(actual, 'hex')
  return bytes.length === expected.length && timingSafeEqual(bytes, expected)
}
