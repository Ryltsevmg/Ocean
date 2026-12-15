import { describe, expect, it } from 'vitest'
import { BrowseError, Config, inputs, operation, resolveConnection } from './sources.ts'

const config = {
  endpoint: 'http://127.0.0.1:19988', tokenFile: '/private/relay-token', browser: 'chrome-test',
  allowedOrigins: ['https://example.com'], timeoutMs: 1_000, handoffTimeoutMs: 5_000, maxResponseBytes: 10_000,
}

function codeOf(run: () => unknown): string | undefined {
  try { run() } catch (error: unknown) { return (error as { code?: string }).code }
  return undefined
}

describe('browser connection configuration', () => {
  it('normalizes a loopback relay and deduplicates exact HTTPS origins', () => {
    expect(resolveConnection({ ...config, allowedOrigins: ['https://example.com', 'https://example.com'] }))
      .toEqual({ ...config, allowedOrigins: ['https://example.com'] })
  })

  it.each([
    'http://example.com', 'http://localhost:19988', 'http://127.0.0.1:1/path', 'http://user@127.0.0.1:1',
    'http://127.0.0.1:1/?x=1', 'https://127.0.0.1:1', 'http://127.0.0.1:1/#fragment', 'http://127.0.0.1',
  ])('rejects an unusable relay endpoint %s', (endpoint) => {
    expect(codeOf(() => resolveConnection({ ...config, endpoint }))).toBe('BROWSE_CONFIG_INVALID')
  })

  it.each([
    { tokenFile: 'relative-token' }, { tokenFile: '' }, { browser: '   ' }, { browser: '' },
    { handoffTimeoutMs: 999 }, { handoffTimeoutMs: 600_001 }, { handoffTimeoutMs: 1.5 },
    { timeoutMs: 99 }, { timeoutMs: 120_001 }, { timeoutMs: 1.5 },
    { maxResponseBytes: 1_023 }, { maxResponseBytes: 1_000_001 }, { maxResponseBytes: 1.5 },
  ])('rejects invalid connection limits %j', (overrides) => {
    expect(codeOf(() => resolveConnection({ ...config, ...overrides }))).toBe('BROWSE_CONFIG_INVALID')
  })

  it.each([
    ['empty', []], ['required-origin', ['*']], ['origin-path', ['https://example.com/path']],
    ['loopback-ip', ['http://127.0.0.1']], ['file', ['file:///tmp']], ['wildcard-host', ['https://*.example.com']],
    ['local-host', ['https://printer.local']], ['credentials', ['https://user:pass@example.com']],
    ['too-many', Array.from({ length: 101 }, (_, index) => `https://site${index}.example.com`)],
  ])('rejects %s origin allowlists', (_label, allowedOrigins) => {
    expect(() => resolveConnection({ ...config, allowedOrigins })).toThrow()
  })

  it('rejects an origin with an IP literal', () => {
    expect(codeOf(() => resolveConnection({ ...config, allowedOrigins: ['https://93.184.216.34'] }))).toBe('BROWSE_ORIGIN_REJECTED')
  })
})

describe('fixed browser operations', () => {
  it('compiles navigate with destination and landed-origin checks', () => {
    const source = operation('navigate', { url: 'https://example.com/a' }, config.allowedOrigins)
    expect(source).toContain('await page.goto("https://example.com/a");')
    expect(source).toContain('Page is outside the approved origins')
  })

  it.each(['snapshot', 'click', 'fill', 'handoff'])('guards %s against a landed foreign origin', (method) => {
    const input = method === 'click' ? { ref: 'e12' }
      : method === 'fill' ? { ref: 'e12', text: 'hello' }
        : method === 'handoff' ? { message: 'Complete sign-in.' } : {}
    expect(operation(method, input, config.allowedOrigins)).toContain('Page is outside the approved origins')
  })

  it('serializes model text as a JSON literal and checks password fields', () => {
    const text = '"); globalThis.pwned = true; //'
    const source = operation('fill', { ref: 'e12', text }, config.allowedOrigins)
    expect(source).toContain(JSON.stringify(text))
    expect(source).toContain('password')
    expect(source).toContain('Use human handoff for sensitive input')
  })

  it('rejects foreign navigation, credentials and unknown operations', () => {
    expect(codeOf(() => operation('navigate', { url: 'https://evil.test' }, config.allowedOrigins))).toBe('BROWSE_ORIGIN_REJECTED')
    expect(codeOf(() => operation('navigate', { url: 'https://user:pass@example.com/a' }, config.allowedOrigins))).toBe('BROWSE_ORIGIN_REJECTED')
    expect(codeOf(() => operation('execute', { code: 'process.exit()' }, config.allowedOrigins))).toBe('BROWSE_OPERATION_UNKNOWN')
  })

  it('rejects model-supplied session selectors and malformed references', () => {
    expect(() => operation('snapshot', { session: 'foreign' }, config.allowedOrigins)).toThrow()
    expect(() => operation('click', { ref: 'e1"); evil(); //' }, config.allowedOrigins)).toThrow()
    expect(() => operation('fill', { ref: 'e1', text: 42 }, config.allowedOrigins)).toThrow()
    expect(() => operation('handoff', { message: '' }, config.allowedOrigins)).toThrow()
    expect(() => operation('navigate', { url: 'https://example.com/' + 'a'.repeat(8_200) }, config.allowedOrigins)).toThrow()
  })

  it('exposes the exact narrow input schemas', () => {
    expect(inputs.snapshot.parse({})).toEqual({})
    expect(inputs.click.parse({ ref: 'e1' })).toEqual({ ref: 'e1' })
    expect(() => inputs.handoff.parse({ message: 'x'.repeat(1_001) })).toThrow()
  })
})

describe('profile configuration schema', () => {
  it('keeps tools inert by default and validates explicit settings', () => {
    const defaults = Config({})
    expect(defaults).toMatchObject({
      enabled: false, endpoint: 'http://127.0.0.1:19988', tokenFile: '', browser: '',
      allowedOrigins: [], handoffTimeoutMs: 300_000, timeoutMs: 30_000, maxResponseBytes: 262_144,
    })
    expect(Config({ enabled: true, timeoutMs: 100 }).timeoutMs).toBe(100)
    expect(() => Config({ timeoutMs: 99 })).toThrow()
    expect(() => Config({ handoffTimeoutMs: 999 })).toThrow()
    expect(() => Config({ maxResponseBytes: 1_023 })).toThrow()
  })
})

describe('browser failure class', () => {
  it('carries a stable machine-routable code', () => {
    const error = new BrowseError('BROWSE_CONFIG_INVALID', 'bad configuration')
    expect(error).toBeInstanceOf(Error)
    expect(error.code).toBe('BROWSE_CONFIG_INVALID')
    expect(error.message).toBe('bad configuration')
  })
})
