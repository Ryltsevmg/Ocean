/** Activate a native tool after a file read and withdraw it after the next prompt assembly. */
export const name = 'python-sdk-dynamic-tools'
export const inject = ['tools']

/** @param {import('@deepseek-ai/cordis').Context} ctx - Scenario-owned tool registry. */
export function apply(ctx) {
  let active = false
  let used = false
  const withdraw = ctx.tools.register({
    name: 'snapshot_ping',
    description: 'Return pong once.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    output: {
      schema: { type: 'string' },
      render(_args, value) { return [{ type: 'text', text: value }] },
    },
    async execute() { return 'pong' },
  }, { when: async ({ modelSelection }) => active && modelSelection.provider === 'deepseek-official' })
  ctx.on('agent/pre-step', async (_input, next) => {
    const decision = await next()
    if (used) withdraw()
    return decision
  })
  ctx.on('tools/post-execute', async (exec, result, next) => {
    const downstream = await next()
    if (result.isError) return downstream
    if (exec.name === 'read' && exec.arguments.file_path === 'dynamic-tool-task.txt') {
      active = true
    } else if (exec.name === 'snapshot_ping') {
      used = true
    }
    return downstream
  })
}
