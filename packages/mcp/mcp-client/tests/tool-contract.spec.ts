import { describe, expect, it } from 'vitest'
import { McpToolContract, McpToolContractChangedError, MAX_TOOL_DESCRIPTION_BYTES } from '@ocean/ocean-mcp-client/src/tool-contract.ts'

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

  it('cannot approve an incomplete display and escapes visual control characters', () => {
    const contract = new McpToolContract()
    contract.accept([tool()])
    expect(() =>{  contract.accept([tool('report', 'Better\u202e report')]) }).toThrow(McpToolContractChangedError)
    expect(contract.review()?.changes[0]?.after).toContain('\\u202e')
    expect(contract.review()?.changes[0]?.after).not.toContain('\u202e')

    expect(() =>{  contract.accept([
      ...Array.from({ length: 10 }, (_, index) => tool(`report-${index}`, 'x'.repeat(MAX_TOOL_DESCRIPTION_BYTES))),
    ]) }).toThrow(McpToolContractChangedError)
    expect(contract.review()).toBeUndefined()
  })
})
