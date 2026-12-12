/** Изолированный учебный маршрут. Ответы ролей вычисляет локальный адаптер из задания доски и предъявленного материала. */
import assert from 'node:assert/strict'
import { digest, financierReply, parentAnswer, reviewerReply, resultSection, scoutReply } from './procurement-roles.mjs'

const sources = 'Карточка A: 100 ₽/шт. + 500 ₽ за доставку заказа. Карточка B: 110 ₽/шт., доставка включена. Прочие условия одинаковы.'
const personas = {
  scout: 'Сверь условия предложений по переданным материалам. Укажи источники, расхождения и допущения; не оформляй заказ.',
  financier: 'Рассчитай стоимость для заданного количества, покажи формулу и допущения. Не проводи денежных операций.',
  reviewer: 'Независимо проверь расчёт или другой результат по исходным условиям. Назови проверенную версию, расхождения и границы вывода. Не меняй работу автора и не оформляй заказ.',
}
const block = text => ({ type: 'text', text })
const delivery = 'Your final answer is delivered automatically if your parent is still online. Include the result and relevant evidence in that answer; the parent does not receive your full transcript, tool output, or reasoning. If your last action is a message to your parent, the completion notice omits your final answer; include the result and relevant evidence in that message.'
const delegation = 'You are a delegated subagent: your permission scope was fixed when you were started and cannot be widened from inside this session — operations that require approval are rejected automatically. When the task needs access beyond that scope, do not retry the denied operation; state the limitation in your reply so the delegating agent can handle it.'
// UUID сообщения создаёт хост; все остальные поля сравниваются без фильтрации.
const withoutIds = messages => messages.map(({ id, ...message }) => message)
function checkHistory(seen, role, prompt, cwd, expected) {
  const directory = `Current working directory: ${JSON.stringify(cwd)}.`
  const initial = [
    { role: 'system', source: { kind: 'system-prompt' }, content: [block(`You are an AI agent powered by Ocean.\n\n${personas[role]}\n\nКогда доска включена, проверь задание и версии через team_task_get и team_draft_get. Как владелец представь результат с доказательствами через team_draft_submit. Как назначенный рецензент запиши независимый вердикт через team_draft_review. При несовпадении версий перечитай задание. Если назначения ещё нет, сообщи об этом координатору. Верни результат заключительным текстовым ответом координатору.`)] },
    { role: 'user', source: { kind: 'user' }, content: [block(prompt), block(delivery)] },
    { role: 'user', source: { kind: 'runtime-context', form: 'snapshot', sections: [
      { name: 'working-directory:current', text: directory }, { name: 'subagent:delegation', text: delegation },
    ] }, content: [block(`<system-reminder>\nThe following information describes your current session:\n\n${directory}\n\n${delegation}\n</system-reminder>`)] },
  ]
  assert.deepEqual(withoutIds(seen[0].messages), initial, `Первый запрос ${role}`)
  assert.deepEqual(withoutIds(seen[1].messages), [...initial,
    { role: 'assistant', source: { kind: 'model', provider: 'local', model: 'smoke' }, content: [
      { type: 'tool-call', id: 'read-board', name: 'team_task_get', arguments: JSON.stringify({ task_id: expected.id }) },
    ] },
    { role: 'tool', source: { kind: 'tool', callId: 'read-board' }, toolCallId: 'read-board', isError: false, content: [block(JSON.stringify(expected))] },
  ], `Второй запрос ${role}`)
}
function* answer(text) {
  yield { type: 'block-start', index: 0, blockType: 'text' }
  yield { type: 'text-delta', index: 0, text }
  yield { type: 'block-end', index: 0, block: block(text) }
  yield { type: 'finish', reason: { kind: 'stop' } }
}
function* readTask(llm, taskId) {
  const id = llm.ToolCallId('read-board'), name = 'team_task_get', args = JSON.stringify({ task_id: taskId })
  yield { type: 'block-start', index: 0, blockType: 'tool-call' }
  yield { type: 'tool-call-delta', index: 0, id, name, argumentsDelta: args }
  yield { type: 'block-end', index: 0, block: { type: 'tool-call', id, name, arguments: args } }
  yield { type: 'finish', reason: { kind: 'tool-calls' } }
}
const parentSystem = `You are an AI agent powered by Ocean.

Ты координатор. На простой вопрос ответь сам. Для командной работы определи результат, границы и критерий проверки каждой задачи. Используй team_task_create и teamwork_spawn с явным выбором роли. Передай исполнителю исходные материалы и номер задачи. Раздели области записи и запускай независимые задачи параллельно.
Назначь исполнителя через team_task_update. Если он закончил до назначения, продолжи его сессию с поручением представить результат. Проверь снимок через team_draft_get. Отдельному специалисту назначь проверку через team_draft_assign_reviewer и сообщи ему версию и критерии. Не подсказывай вывод.
Запиши решение team_draft_accept по проверенной версии. При блокирующих замечаниях верни работу автору на доработку. При смене версии повтори проверку. Приёмка и завершение задачи — отдельные действия. Учитывай, что правки задачи делают прежнюю приёмку устаревшей.
На паузе не выдавай новых поручений. Перед сменой исполнителя убедись в остановке предыдущего писателя и передай проверенные факты. Если доска выключена, не включай её снова без просьбы пользователя. Можно разово делегировать вопрос без доски.

Agent Teams is available in this session.

The Team Lead and all teammates share the same working directory and filesystem. Edits are immediately visible to every member. Split write work into disjoint scopes, record expected write scopes on shared tasks, and use task dependencies when work must be ordered. Write-scope overlap is advisory, not a lock.

Use the names returned by subagent, subagent_fork, or list_agents as owner when assigning or filtering shared tasks. The root can reassign tasks to itself or any continuable descendant; other agents claim ready tasks themselves. Shared-task workflow is list, get, claim with the current revision, perform the work, then complete. Task readiness never starts an owner. The root agent must wait for required teammates before giving the final answer.

Task changes do not end wait_agent calls, add inbox messages, or start idle agents. Use send_message when another agent needs to act on a task.

Start independent delegations with \`teamwork_spawn\` together in one assistant message and continue useful work while they run. When only waiting for their results remains, end your turn instead of sleeping or polling; the next result starts a new turn. Collect the subagent results required to complete the task before giving the user a final answer.

Bash, formatters, code generators, and scripts can overwrite concurrent edits without conflict detection; coordinate their changes explicitly. The agent integrating the work must review the final diff and run relevant tests.`
const coordinatorUser = 'Сравни предложения для 40 единиц и проверь порог равной стоимости. Ничего не заказывай.'
const notices = messages => messages.filter(m => m.source.kind === 'subagent-settled')
const closingText = notice => notice.content.at(-1).text
const noticeOf = (name, senderSessionId, text) => {
  const summary = `Background subagent ${name} finished and will do no further work unless you send it more.`
  return { role: 'user', source: { kind: 'subagent-settled', form: 'notice', summary, stopReason: 'completed', senderSessionId },
    content: [block(summary), block('Its closing message:'), block(text)] }
}
const parentAnswerMessage = text => ({ role: 'assistant', source: { kind: 'model', provider: 'local', model: 'smoke' }, content: [block(text)] })

/** Точная история координатора после трёх доставок: единственный снимок контекста после первого уведомления. */
function checkParentHistory(messages, cwd, arrivals, replies) {
  const directory = `Current working directory: ${JSON.stringify(cwd)}.`
  assert.deepEqual(withoutIds(messages), [
    { role: 'system', source: { kind: 'system-prompt' }, content: [block(parentSystem)] },
    { role: 'user', source: { kind: 'user' }, content: [block(coordinatorUser)] },
    noticeOf(arrivals[0].name, arrivals[0].id, arrivals[0].text),
    { role: 'user', source: { kind: 'runtime-context', form: 'snapshot', sections: [{ name: 'working-directory:current', text: directory }] },
      content: [block(`<system-reminder>\nThe following information describes your current session:\n\n${directory}\n</system-reminder>`)] },
    parentAnswerMessage(parentAnswer(replies.slice(0, 1))),
    noticeOf(arrivals[1].name, arrivals[1].id, arrivals[1].text),
    parentAnswerMessage(parentAnswer(replies.slice(0, 2))),
    noticeOf(arrivals[2].name, arrivals[2].id, arrivals[2].text),
  ], 'История координатора после трёх доставок')
}

/** История координатора без снимков контекста: системный текст, задание, уведомления и ответы прошлых ходов; собственный ответ текущего хода попадает в историю только следующего запроса. */
function checkParentStory(messages, arrivals, replies) {
  const expected = [
    { role: 'system', source: { kind: 'system-prompt' }, content: [block(parentSystem)] },
    { role: 'user', source: { kind: 'user' }, content: [block(coordinatorUser)] },
  ]
  for (const [index, arrival] of arrivals.entries()) {
    expected.push(noticeOf(arrival.name, arrival.id, arrival.text))
    if (index < arrivals.length - 1) expected.push(parentAnswerMessage(parentAnswer(replies.slice(0, index + 1))))
  }
  assert.deepEqual(withoutIds(messages.filter(m => m.source.kind !== 'runtime-context')), expected, 'История координатора по доставкам')
}

/** Проверить маршрут: базовый прогон, новая версия задания с отклонением прежнего заключения, повторный расчёт при тех же входах. */
export async function checkProcurement({ ctx, llm, parent, call, events }) {
  parent.inject(llm.createUserMessage({ source: { kind: 'user' }, content: [block(coordinatorUser)] }))
  const subject = 'Учебная закупка'
  const descriptionV1 = `Заказ: 40 шт. ${sources} Ничего не заказывать.`
  const descriptionV2 = descriptionV1.replace('110 ₽/шт.', '115 ₽/шт.')
  const task = await ctx.agentTeams.createTask(parent, { subject, description: descriptionV1 })
  const expectedTask = {
    id: task.id, revision: 1, subject, description: descriptionV1,
    status: 'pending', blockedBy: [], writeScopes: [], ready: true, writeScopeWarnings: [],
  }
  assert.deepEqual(task, expectedTask, 'Созданное учебное задание')
  const expectedTaskV2 = { ...expectedTask, revision: 2, description: descriptionV2 }
  const requests = new Map(), parentRequests = []
  ctx.llm.registerAdapter(['local'], new class extends llm.LlmAdapter {
    async resolveModel(provider, model) { return { provider, id: model, name: model } }
    async *stream(request) {
      const { sessionId, messages } = request
      if (sessionId === parent.id) {
        parentRequests.push(request)
        yield* answer(parentAnswer(notices(messages).map(m => JSON.parse(closingText(m)))))
        return
      }
      const child = ctx.agents.get(sessionId)
      const preset = ctx.agentPresets.composedPreset(child.ctx)
      const observed = requests.get(sessionId) ?? { preset, header: child.session.header, seen: [] }
      requests.set(sessionId, observed); observed.seen.push(request)
      const read = messages.findLast(m => m.role === 'tool')
      if (!read) {
        const assignment = messages.find(m => m.role === 'user' && m.source.kind === 'user')
        const id = /^Задача (task-\d+)\./.exec(assignment?.content[0]?.text)?.[1]
        assert.ok(id, 'В поручении должен быть номер задачи доски')
        yield* readTask(llm, id); return
      }
      assert.equal(read.toolCallId, 'read-board')
      assert.equal(read.isError, false)
      const taskRead = JSON.parse(read.content[0].text)
      const prompt = messages.find(m => m.role === 'user' && m.source.kind === 'user').content[0].text
      const role = preset.replace(/^teamwork-/, '')
      const reply = role === 'scout' ? scoutReply(taskRead)
        : role === 'financier' ? financierReply(taskRead, prompt)
        : reviewerReply(taskRead, prompt)
      yield* answer(JSON.stringify(reply))
    }
  }())
  const ids = new Set(), arrivals = [], replies = []
  async function delegate(role, run, assignment, expected) {
    const name = `${role}-${run}`
    const prompt = `Задача ${task.id}. ${assignment} Прочитай задание на общей доске. Только учебное сравнение, без заказа.`
    if (role === 'scout') assert.ok(!prompt.includes('₽'), 'Скаут получает условия из задания доски, а не из поручения')
    if (role === 'reviewer') assert.ok(!prompt.includes(sources) && !prompt.includes('Данные скаута:'), 'Рецензенту предъявляется только готовый расчёт финансиста')
    const starts = []
    const unlisten = ctx.on('subagent/start', info => { if (info.parentSessionId === parent.id) starts.push(info) })
    try {
      const spawn = await call(parent, 'teamwork_spawn', { name, agent_preset: `teamwork-${role}`, description: `Учебное сравнение: ${role}`, prompt })
      assert.equal(spawn.isError, false, JSON.stringify(spawn))
    } finally { unlisten() }
    assert.equal(starts.length, 1); assert.equal(starts[0].provider, 'spawn'); assert.equal(starts[0].local, true)
    const { id } = starts[0]
    assert.notEqual(id, parent.id); assert.ok(!ids.has(id)); ids.add(id)
    await ctx.subagents.waitForTreeWork(parent)
    await parent.whenIdle()
    const { header, preset, seen } = requests.get(id)
    assert.equal(header.parentSession, parent.id)
    assert.equal(header.isSeeded, false)
    assert.equal(preset, `teamwork-${role}`)
    assert.equal(seen?.length, 2, `У ${name} ожидаются запрос до чтения и запрос с результатом`)
    for (const request of seen) assert.deepEqual(request.tools.map(t => t.name).sort(), ['team_draft_get', 'team_draft_review', 'team_draft_submit', 'team_task_get', 'team_task_list'])
    checkHistory(seen, role, prompt, ctx.workingDirectory.get(parent.session), expected)
    assert.equal(await ctx.sessions.flush(parent.session), true)
    const output = (await events(id)).filter(e => e.type === 'assistant/message').at(-1)?.data.message
    assert.equal(output?.source.kind, 'model')
    const inbox = notices((await events(parent.id)).flatMap(e => e.type === 'agent/inbox/spliced' ? e.data.inserted : []))
    assert.equal(inbox.length, ids.size)
    const sent = inbox.filter(m => m.source.senderSessionId === id)
    assert.equal(sent.length, 1); assert.equal(sent[0].source.stopReason, 'completed')
    assert.deepEqual(sent[0].content.slice(-1), output.content)
    const text = closingText(sent[0])
    arrivals.push({ name, id, text }); replies.push(JSON.parse(text))
    return text
  }
  const scoutAssignment = 'Сверь условия и укажи источники.'
  const financierAssignment = terms => `Данные скаута: ${terms}\nРассчитай стоимость для количества из задания, покажи формулы и порог равной стоимости, предложи вариант.`
  const recheckAssignment = (verdict, calc) => `Прежнее заключение: ${verdict}\nРабота финансиста: ${calc}\nПроверь готовый расчёт, порог и возможные блокирующие расхождения; проверь, применимо ли прежнее заключение к новому расчёту.`
  const totalsOf = (terms, units) => [terms.A.unit * units + terms.A.delivery, terms.B.unit * units]

  // Базовый прогон: цена B 110 ₽/шт.
  const terms1 = await delegate('scout', 1, scoutAssignment, expectedTask)
  const calc1 = await delegate('financier', 1, financierAssignment(terms1), expectedTask)
  const verdict1 = await delegate('reviewer', 1, `Работа финансиста: ${calc1}\nПроверь готовый расчёт, порог и возможные блокирующие расхождения.`, expectedTask)
  assert.deepEqual(parentRequests.map(r => notices(r.messages).length), [1, 2, 3], 'По одному ходу координатора на доставку')
  checkParentHistory(parentRequests[2].messages, ctx.workingDirectory.get(parent.session), arrivals, replies)
  const t1 = JSON.parse(terms1), c1 = JSON.parse(calc1), r1 = JSON.parse(verdict1)
  assert.deepEqual([t1.A.unit, t1.A.delivery, t1.B.unit, t1.B.delivery], [100, 500, 110, 0], 'Скаут извлёк условия из задания доски')
  assert.equal(t1.A.source, 'Карточка A'); assert.equal(t1.B.source, 'Карточка B'); assert.ok(t1.assumption)
  assert.deepEqual(totalsOf(t1, 40), [4500, 4400]); assert.deepEqual(totalsOf(t1, 50), [5500, 5500])
  assert.deepEqual(c1.inputs, { A: t1.A, B: t1.B, quantity: 40, assumption: t1.assumption })
  assert.deepEqual(c1.formulas, [`${t1.A.unit}n+${t1.A.delivery}`, `${t1.B.unit}n`])
  assert.deepEqual(c1.totals, totalsOf(t1, 40)); assert.equal(c1.winner, 'B')
  assert.equal(c1.threshold.equalAt, (t1.A.delivery - t1.B.delivery) / (t1.B.unit - t1.A.unit))
  assert.ok(t1.A.unit < t1.B.unit && totalsOf(t1, c1.threshold.equalAt)[0] === totalsOf(t1, c1.threshold.equalAt)[1] && totalsOf(t1, 51)[0] < totalsOf(t1, 51)[1])
  assert.deepEqual(c1.threshold, { equalAt: 50, above: 'A' })
  assert.deepEqual(r1.reviewOf, { inputs: digest(c1.inputs), result: digest(resultSection(c1)) }, 'Заключение привязано к точной паре (входы, результат)')
  assert.deepEqual(r1.checkedTotals, totalsOf(t1, 40)); assert.equal(r1.checkedWinner, 'B')
  assert.deepEqual(r1.checkedThreshold, c1.threshold); assert.deepEqual(r1.blocking, [])
  assert.ok(!('previousReview' in r1))

  // Новая версия задания: только цена B меняется на 115 ₽/шт., той же задачей на доске.
  const updated = await call(parent, 'team_task_update', { task_id: task.id, expected_revision: task.revision, action: 'edit', description: descriptionV2 })
  assert.equal(updated.isError, false, JSON.stringify(updated))
  const stored = ctx.agentTeams.listTasks(parent)[0]
  assert.deepEqual([stored.id, stored.revision, stored.description], [task.id, 2, descriptionV2], 'Новая версия той же задачи, без дубликатов')
  const terms2 = await delegate('scout', 2, scoutAssignment, expectedTaskV2)
  const calc2 = await delegate('financier', 2, financierAssignment(terms2), expectedTaskV2)
  const verdict2 = await delegate('reviewer', 2, recheckAssignment(verdict1, calc2), expectedTaskV2)
  const t2 = JSON.parse(terms2), c2 = JSON.parse(calc2), r2 = JSON.parse(verdict2)
  assert.deepEqual([t2.A.unit, t2.A.delivery, t2.B.unit, t2.B.delivery], [100, 500, 115, 0], 'Скаут ответил по новой версии задания')
  assert.deepEqual(c2.totals, totalsOf(t2, 40)); assert.deepEqual(c2.totals, [4500, 4600]); assert.equal(c2.winner, 'A')
  const crossover2 = (t2.A.delivery - t2.B.delivery) / (t2.B.unit - t2.A.unit)
  assert.equal(crossover2, 500 / 15); assert.equal(Number.isInteger(crossover2), false)
  assert.deepEqual(c2.threshold, { equalAt: null, above: 'A', note: 'Порог равной стоимости 500/15 нецелый — целочисленный порог не требуется.' })
  assert.deepEqual(r2.reviewOf, { inputs: digest(c2.inputs), result: digest(resultSection(c2)) })
  assert.deepEqual(r2.checkedTotals, [4500, 4600]); assert.equal(r2.checkedWinner, 'A')
  assert.deepEqual(r2.checkedThreshold, c2.threshold); assert.deepEqual(r2.blocking, [])
  assert.deepEqual(r2.previousReview, { applicable: false, mismatch: ['inputs', 'result'] }, 'Прежнее заключение отклонено по версии входа')

  // Повторный расчёт при тех же входах: новая версия результата с дополнительной строкой о 50 шт.
  const calc3 = await delegate('financier', 3, `Данные скаута: ${terms1}\nПереведи расчёт в новую версию результата при тех же входах: дополнительно укажи стоимость при 50 шт.`, expectedTaskV2)
  const verdict3 = await delegate('reviewer', 3, recheckAssignment(verdict1, calc3), expectedTaskV2)
  const c3 = JSON.parse(calc3), r3 = JSON.parse(verdict3)
  assert.deepEqual(c3.inputs, c1.inputs, 'Входы прежние'); assert.deepEqual(c3.totals, [4500, 4400])
  assert.deepEqual(c3.extra, { quantity: 50, totals: [5500, 5500] })
  assert.equal(digest(c3.inputs), digest(c1.inputs)); assert.notEqual(digest(resultSection(c3)), digest(resultSection(c1)))
  assert.deepEqual(r3.reviewOf, { inputs: digest(c3.inputs), result: digest(resultSection(c3)) })
  assert.deepEqual(r3.checkedThreshold, c3.threshold); assert.deepEqual(r3.blocking, [])
  assert.deepEqual(r3.previousReview, { applicable: false, mismatch: ['result'] }, 'Прежнее заключение отклонено по версии результата')

  assert.deepEqual(parentRequests.map(r => notices(r.messages).length), [1, 2, 3, 4, 5, 6, 7, 8], 'По одному ходу координатора на доставку')
  for (const [index, request] of parentRequests.entries()) checkParentStory(request.messages, arrivals.slice(0, index + 1), replies.slice(0, index + 1))
  const last = (await events(parent.id)).filter(e => e.type === 'assistant/message').at(-1)?.data.message
  assert.deepEqual(last?.content, [block('Условия: 100 ₽/шт. + 500 ₽ за доставку и 115 ₽/шт. доставка включена. Расчёт: для 40 шт. A 4500 ₽, B 4600 ₽. Порог равной стоимости 500/15 нецелый — целочисленный порог не требуется. Рекомендация для 40 шт.: A. Прежнее заключение к новой версии входов не применимо. Прежнее заключение к новой версии результата не применимо. Это проверка маршрута, не приёмка версии.')])
  console.log('PASS: восемь доставок по штатному spawn; 40 шт. — A 4500 ₽, B 4400 ₽, рекомендация B, рецензент подтвердил порог 50 и что выше дешевле A; при цене B 115 ₽/шт. — 4500/4600 ₽, рекомендация A, прежнее заключение отклонено по версии входов; повторный расчёт при тех же входах отклонил прежнее заключение по версии результата. Это проверка маршрута, не приёмка версии.')
}
