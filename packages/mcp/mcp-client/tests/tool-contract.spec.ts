import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import {
  createMcpToolContractScope, mcpToolContractOf, McpToolContract, McpToolContractChangedError,
  McpToolContractReviewStaleError, MAX_TOOL_DESCRIPTION_BYTES,
} from '@ocean/ocean-mcp-client/src/tool-contract.ts'

const tool = (name = 'report', description = 'Read the report') => ({
  name,
  description,
  inputSchema: { type: 'object', properties: { page: { type: 'number' } } },
})

const containing = (text: string): string => expect.stringContaining(text) as string

describe('MCP tool contract pinning', () => {
  it('accepts equivalent snapshots without regard to tool or object-key order', () => {
    const contract = new McpToolContract()
    contract.accept([tool(), tool('list')])
    expect(() =>{  contract.accept([
      tool('list'),
      { ...tool(), inputSchema: { properties: { page: { type: 'number' } }, type: 'object' } },
    ]) }).not.toThrow()
  })

  it('does not replace the baseline with an unreviewed revision', () => {
    const contract = new McpToolContract()
    contract.accept([tool()])
    expect(() =>{  contract.accept([tool('report', 'Read an updated report')]) }).toThrow(McpToolContractChangedError)
    expect(() =>{  contract.accept([tool('report', 'Read an updated report')]) }).toThrow(McpToolContractChangedError)
    expect(() =>{  contract.accept([tool()]) }).not.toThrow()
  })

  it('rejects additions, removals and changed schema fields', () => {
    const contract = new McpToolContract()
    contract.accept([tool()])
    for (const candidate of [
      [],
      [tool(), tool('list')],
      [{ ...tool(), inputSchema: { type: 'object' } }],
      [{ ...tool(), outputSchema: { type: 'object' } }],
      [{ ...tool(), execution: { taskSupport: 'required' } }],
    ]) {
      expect(() =>{  contract.accept(candidate) }).toThrow(McpToolContractChangedError)
    }
  })

  it('bounds descriptions by UTF-8 bytes before accepting any snapshot', () => {
    const contract = new McpToolContract()
    expect(() =>{  contract.accept([tool('report', '😀'.repeat(MAX_TOOL_DESCRIPTION_BYTES / 4 + 1))]) }).toThrow('too large')
    expect(() =>{  contract.accept([tool('report', '😀'.repeat(MAX_TOOL_DESCRIPTION_BYTES / 4))]) }).not.toThrow()
  })

  it('rejects a listing that is not lossless JSON', () => {
    const contract = new McpToolContract()
    expect(() =>{  contract.accept([{ ...tool(), inputSchema: { type: 'object', default: Number.NaN } }]) })
      .toThrow('not lossless JSON')
  })

  it('captures detached contract data instead of retaining live schema aliases', () => {
    const contract = new McpToolContract()
    const first = tool()
    contract.accept([first])
    first.inputSchema.properties.page.type = 'string'
    expect(() =>{  contract.accept([first]) }).toThrow(McpToolContractChangedError)
    expect(() =>{  contract.accept([tool()]) }).not.toThrow()
  })
})

describe('operator contract review', () => {
  it('only admits an exactly re-fetched revision and never reuses a replaced review', () => {
    const contract = new McpToolContract()
    contract.accept([tool()])
    expect(() =>{  contract.accept([tool('report', 'Version two')]) }).toThrow(McpToolContractChangedError)
    const stale = contract.review()
    if (stale === undefined) throw new Error('expected a review')
    expect(stale.changes).toEqual([{ name: 'report', before: containing('Read the report'), after: containing('Version two') }])

    expect(() =>{  contract.accept([tool('report', 'Version three')], stale.revision) }).toThrow()
    const current = contract.review()
    if (current === undefined) throw new Error('expected a review')
    expect(current.revision).not.toBe(stale.revision)
    expect(() =>{  contract.accept([tool('report', 'Version three')], stale.revision) }).toThrow()
    expect(() =>{  contract.accept([tool('report', 'Version three')], current.revision) }).not.toThrow()
    expect(contract.review()).toBeUndefined()
    expect(() =>{  contract.accept([tool('report', 'Version three')]) }).not.toThrow()
  })

  it('refuses an approved revision that reverted to the trusted baseline', () => {
    const contract = new McpToolContract()
    contract.accept([tool()])
    expect(() =>{  contract.accept([tool('report', 'Version two')]) }).toThrow(McpToolContractChangedError)
    const review = contract.review()
    if (review === undefined) throw new Error('expected a review')
    expect(() =>{  contract.accept([tool()], review.revision) }).toThrow(McpToolContractReviewStaleError)
    expect(contract.review()).toBeUndefined()
  })

  it('cannot approve a review that only fits as individual changes', () => {
    const contract = new McpToolContract()
    const baseline = tool()
    contract.accept([baseline])
    // Mirrors MAX_REVIEW_BYTES in tool-contract.ts.
    const limit = 96 * 1024
    // Mirror prepareReview's byte accounting for ASCII-only values.
    const display = (value: unknown): string => JSON.stringify(value, undefined, 2)
    const normalized = (candidate: { name: string; description: string; inputSchema: unknown }) => ({
      name: candidate.name,
      description: candidate.description,
      inputSchema: candidate.inputSchema,
      outputSchema: null,
      taskSupport: null,
    })
    const candidate = (padding: number): { name: string; description: string; inputSchema: unknown } => ({
      name: 'report',
      description: 'Read the report',
      inputSchema: { type: 'object', padding: 'x'.repeat(padding) },
    })
    const change = (padding: number) => ({
      name: 'report',
      before: display(normalized(baseline)),
      after: display(normalized(candidate(padding))),
    })
    const size = (item: ReturnType<typeof change>): number => Buffer.byteLength(JSON.stringify(item))
    const envelope = (item: ReturnType<typeof change>): number => Buffer.byteLength(JSON.stringify({ revision: 'x'.repeat(36), changes: [item] }))
    // Ten bytes under the per-change bound; the review envelope's re-escaping and
    // revision make the complete review exceed it, so only the envelope rejects.
    const padding = limit - 10 - size(change(0))
    expect(size(change(padding))).toBeLessThanOrEqual(limit)
    expect(envelope(change(padding))).toBeGreaterThan(limit)
    expect(() =>{  contract.accept([candidate(padding)]) }).toThrow(McpToolContractChangedError)
    expect(contract.review()).toBeUndefined()
  })

  it('cannot approve an incomplete display and escapes visual control characters', () => {
    const contract = new McpToolContract()
    contract.accept([tool()])
    expect(() =>{  contract.accept([tool('report', 'Better\u202e report')]) }).toThrow(McpToolContractChangedError)
    expect(contract.review()?.changes[0]?.after).toContain('\\u202e')
    expect(contract.review()?.changes[0]?.after).not.toContain('\u202e')

    // Astral-plane format characters are escaped in brace form.
    expect(() =>{  contract.accept([tool('report', 'Better\u{E0001} report')]) }).toThrow(McpToolContractChangedError)
    expect(contract.review()?.changes[0]?.after).toContain('\\u{e0001}')

    expect(() =>{  contract.accept([
      ...Array.from({ length: 10 }, (_, index) => tool(`report-${index}`, 'x'.repeat(MAX_TOOL_DESCRIPTION_BYTES))),
    ]) }).toThrow(McpToolContractChangedError)
    expect(contract.review()).toBeUndefined()
  })
})

describe('contract trust scope', () => {
  it('shares one pinned contract across supervisors bound to the same host scope', () => {
    const bind = createMcpToolContractScope()
    const scope = bind(new Context())
    const fallback = new McpToolContract()
    const shared = mcpToolContractOf(scope, fallback)
    expect(shared).not.toBe(fallback)
    expect(mcpToolContractOf(scope, new McpToolContract())).toBe(shared)
    expect(mcpToolContractOf(new Context(), fallback)).toBe(fallback)
  })
})
