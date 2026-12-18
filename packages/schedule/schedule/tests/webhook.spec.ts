import { describe, expect, it } from 'vitest'
import { createHmac } from 'node:crypto'
import { WebhookAdmissionGate, verifyWebhookHmac } from '../src/webhook.ts'

const rows = [{ id: 'task', token: 'secret', dedupeHeader: 'Idempotency-Key' }]

describe('schedule webhook admission', () => {
  it('compares tokens in constant time and finds configured rows', () => {
    const gate = new WebhookAdmissionGate(rows)
    expect(gate.row('task')).toEqual(rows[0])
    expect(gate.row('other')).toBeUndefined()
    expect(gate.authorized('secret', 'secret')).toBe(true)
    expect(gate.authorized('secre', 'secret')).toBe(false)
    expect(gate.authorized('secrets', 'secret')).toBe(false)
  })

  it('rejects duplicate replay keys and rates per task window', () => {
    const gate = new WebhookAdmissionGate([{ id: 'task', token: 'secret', dedupeHeader: 'Idempotency-Key' }])
    const start = 1_000
    expect(gate.admit('task', 'one', start)).toBe('ok')
    expect(gate.admit('task', 'one', start + 1)).toBe('duplicate')
    expect(gate.admit('task', 'two', start + 2)).toBe('ok')
    for (let at = 0; at < 58; at += 1) expect(gate.admit('task', `k${at}`, start + 3 + at)).toBe('ok')
    expect(gate.admit('task', 'overflow', start + 100)).toBe('rate-limited')
    expect(gate.admit('task', 'later', start + 61_000)).toBe('ok')
    expect(gate.admit('task', 'new', start + 61_001)).toBe('ok')
  })

  it('verifies a raw-body SHA-256 HMAC', () => {
    const body = Buffer.from('payload')
    const signature = createHmac('sha256', 'secret').update(body).digest('hex')
    expect(verifyWebhookHmac('secret', body, signature)).toBe(true)
    expect(verifyWebhookHmac('secret', body, `sha256=${signature}`)).toBe(true)
    expect(verifyWebhookHmac('other', body, signature)).toBe(false)
    expect(verifyWebhookHmac('secret', body, 'nope')).toBe(false)
  })

  it('admits unconfigured replay headers and rejects unknown rows', () => {
    const gate = new WebhookAdmissionGate([{ id: 'task', token: 'secret' }])
    expect(gate.admit('task', undefined, 1_000)).toBe('ok')
    expect(gate.admit('task', undefined, 1_001)).toBe('ok')
    expect(gate.admit('missing', undefined, 1_002)).toBe('unauthorized')
  })

  it('forgets replay keys and rate slots once their windows pass', () => {
    const gate = new WebhookAdmissionGate([{ id: 'task', token: 'secret', dedupeHeader: 'Idempotency-Key' }])
    expect(gate.admit('task', 'one', 1_000)).toBe('ok')
    expect(gate.admit('task', undefined, 2_000)).toBe('ok')
    // Both the replay key and the minute slot are older than their windows, so the next admission forgets them.
    expect(gate.admit('task', 'one', 1_000 + 10 * 60_000 + 1)).toBe('ok')
  })
})
