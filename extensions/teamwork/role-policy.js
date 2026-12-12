/** Доступ к заданиям и версиям результата для текстовых специалистов. */
import { NativeToolExecutor } from '@ocean/ocean-tool-executor-native'

export const name = 'teamwork-role-policy'
export const inject = ['tools', 'systemPrompt']

/** @param {import('@deepseek-ai/cordis').Context} ctx Контекст пресета роли. */
export function apply(ctx) {
  const names = ['team_task_list', 'team_task_get', 'team_draft_get', 'team_draft_submit', 'team_draft_review']
  const board = new Set(names.map(name => {
    const definition = ctx.tools.get(name)
    if (!definition) throw new Error(`Нет штатного глобального инструмента доски: ${name}`)
    return definition
  }))
  ctx.tools.restrict({ allow: names })
  // Локальная регистрация не должна подменять разрешённый инструмент хоста.
  class BoardExecutor extends NativeToolExecutor {
    describe(definitions) { return super.describe(definitions.filter(definition => board.has(definition))) }
  }
  ctx.tools.setExecutor(new BoardExecutor(ctx))
  ctx.tools.guard(({ agent, name, toolSet }) => {
    if (!agent || !board.has(ctx.tools.executable(name, agent, toolSet))) return 'Этот инструмент недоступен выбранной роли.'
  })
  ctx.systemPrompt.section({ name: 'team:policy', order: ctx.systemPrompt.getSectionOrder('TEAM_POLICY'),
    text: 'Когда доска включена, проверь задание и версии через team_task_get и team_draft_get. Как владелец представь результат с доказательствами через team_draft_submit. Как назначенный рецензент запиши независимый вердикт через team_draft_review. При несовпадении версий перечитай задание. Если назначения ещё нет, сообщи об этом координатору. Верни результат заключительным текстовым ответом координатору.' })
}
