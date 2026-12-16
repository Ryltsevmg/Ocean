import { describe, expect, it } from 'vitest'
import { WebhookAdmissionGate } from '../src/webhook.ts'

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

  it('admits unconfigured replay headers and rejects unknown rows', () => {
    const gate = new WebhookAdmissionGate([{ id: 'task', token: 'secret' }])
    expect(gate.admit('task', undefined, 1_000)).toBe('ok')
    expect(gate.admit('task', undefined, 1_001)).toBe('ok')
    expect(gate.admit('missing', undefined, 1_002)).toBe('unauthorized')
  })
})
