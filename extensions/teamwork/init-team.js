/** Инициализация штатной доски внутри композиции координатора Ocean 1.1.8. */
export const name = 'teamwork-init'
export const inject = ['agentTeams', 'sessionProjections', 'sessions']

/** @param {import('@deepseek-ai/cordis').Context} ctx Контекст композиции координатора. */
export function apply(ctx) {
  ctx.on('agent/created', async ({ agent, source, signal }) => {
    if (source === 'startup') await initialize(agent, signal)
  })
  ctx.on('agent-preset/initialize', agent => initialize(agent))

  async function initialize(agent, signal) {
    const { session } = agent
    if (session.header.origin === 'subagent' || session.header.parentSession !== undefined || session.header.isSeeded) return

    // В 1.1.8 публичный isEnabled() не различает false и отсутствие выбора.
    const state = ctx.sessionProjections.stateOf(session, 'agentTeam')
    if (!state || state.id !== session.id || state.inheritedEventCount !== 0 || !Array.isArray(state.tasks)
        || !Number.isSafeInteger(state.nextTaskNumber) || state.nextTaskNumber < 1
        || ('enabled' in state && typeof state.enabled !== 'boolean')) {
      throw new Error('Некорректное или отсутствующее состояние проекции agentTeam (Ocean 1.1.8)')
    }
    if (state.failure !== undefined) throw new Error(`Ошибка проекции agentTeam: ${state.failure}`)
    if (state.enabled === undefined) await ctx.agentTeams.setEnabled(agent, true, signal)
    // setEnabled в 1.1.8 дожидается flush, но не передаёт его boolean вызывающему коду.
    if (!await ctx.sessions.flush(session)) throw new Error('Нет участника session/flush: сохранение режима Team не подтверждено')
  }
}
