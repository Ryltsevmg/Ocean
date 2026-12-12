/** Гвард паузы координатора: teamwork_spawn отклоняется, пока Team на паузе. */
export const name = 'teamwork-pause-guard'
export const inject = ['agentTeams', 'tools']

/** @param {import('@deepseek-ai/cordis').Context} ctx Контекст композиции координатора. */
export function apply(ctx) {
  ctx.tools.guard(({ agent, name }) => {
    if (name !== 'teamwork_spawn' || !agent || !ctx.agentTeams.isPaused(agent)) return undefined
    return 'Командная работа на паузе: новые поручения (teamwork_spawn) отклоняются. Сними паузу инструментом team_pause (paused: false) и выдай поручение заново отдельным вызовом; уже запущенные дети и правки доски не блокируются.'
  })
}
