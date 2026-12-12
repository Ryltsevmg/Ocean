/** Контрольный инструмент bash для smoke-хостов: определение для политики git-маршрута вместо реального shell. */
export const name = 'teamwork-smoke-bash'
export const inject = ['tools']

/** @param {import('@deepseek-ai/cordis').Context} ctx Контекст smoke-хоста. */
export function apply(ctx) {
  ctx.tools.register({ name: 'bash', description: 'Контроль объявления bash', parameters: {},
    output: { schema: { type: 'string' }, render: (_, text) => [{ type: 'text', text }] },
    execute: () => 'CONTROL' })
}
