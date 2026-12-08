/** Local model and a single Session append fault for the built SDK process test. */
import { appendFileSync } from 'node:fs'
import { join } from 'node:path'

export const name = 'sdk-ptc-journal-fixture'
export const inject = ['llm', 'tools', 'loader']

export async function apply(ctx, { sessionId, fault }) {
  const { LlmAdapter } = await ctx.loader.import('@ocean/ocean-llm')
  const { defineTool } = await ctx.loader.import('@ocean/ocean-tools')
  const callId = 'sdk-ptc-call'
  const witness = value => appendFileSync(join(process.cwd(), 'journal-witness.jsonl'), JSON.stringify(value) + '\n')
  let requests = 0
  class LocalModel extends LlmAdapter {
    async resolveModel(provider, model) { return { provider, id: model, name: model } }
    async *stream(options) {
      if (options.sessionId !== sessionId) throw new Error('Unexpected fixture Session')
      if (++requests === 1) {
        if (!options.tools?.some(tool => tool.name === 'run_code')) throw new Error('Program tool is not available')
        const args = JSON.stringify({ code: 'await tools.fixture_leaf({})', description: 'Check the nested operation.' })
        yield { type: 'block-start', index: 0, blockType: 'tool-call' }
        yield { type: 'tool-call-delta', index: 0, id: callId, name: 'run_code', argumentsDelta: args }
        yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: callId, name: 'run_code', arguments: args } }
        yield { type: 'finish', reason: { kind: 'tool-calls' } }
        return
      }
      if (requests !== 2) throw new Error('Unexpected extra model request')
      const result = options.messages.find(message => message.role === 'tool' && message.toolCallId === callId)
      if (!result) throw new Error('Missing model-facing tool result')
      witness({ modelContent: result.content })
      const text = 'Fixture turn complete.'
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'text-delta', index: 0, text }
      yield { type: 'block-end', index: 0, block: { type: 'text', text } }
      yield { type: 'finish', reason: { kind: 'stop' } }
    }
  }
  ctx.llm.registerAdapter(['ptc-fixture'], new LocalModel())
  ctx.tools.register(defineTool({ name: 'fixture_leaf', description: 'Record one fixture operation.', parameters: {},
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    execute() { witness('body'); return 'PRIVATE_LEAF_VALUE' },
  }))
  ctx.on('agent/created', ({ agent }) => {
    const session = agent.session
    if (session.id !== sessionId) return
    agent.ctx.effect(function* () {
      const previous = Object.getOwnPropertyDescriptor(session, 'append')
      const original = session.append
      let failNext = fault
      Object.defineProperty(session, 'append', { configurable: true, writable: true, value: function (...args) {
        const [type, data] = args
        if (type === 'tool/ptc-dispatch' && data.rootCallId === callId && data.name === 'fixture_leaf') {
          witness('settle-attempt')
          if (failNext) { failNext = false; throw new Error('PRIVATE_APPEND_CAUSE') }
        }
        return Reflect.apply(original, this, args)
      } })
      yield () => { if (previous) Object.defineProperty(session, 'append', previous); else delete session.append }
    })
  })
  ctx.on('tools/post-execute', (exec, _result, next) => {
    if (exec.agent?.session.id !== sessionId || exec.name !== 'run_code' || exec.callId !== callId) return next()
    witness('post-block')
    return { kind: 'block', feedback: [], info: { name: 'Fixture', code: 'PRIVATE_POST_POLICY' } }
  })
}
