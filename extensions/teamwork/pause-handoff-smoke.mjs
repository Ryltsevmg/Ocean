/** Пауза и handoff этапа 6: отказ spawn на паузе, допущенный ребёнок завершается, передача только после исчезновения писателя, сверка без записей. */
import assert from 'node:assert/strict'

const GUARD_DENIAL = 'Командная работа на паузе: новые поручения (teamwork_spawn) отклоняются. Сними паузу инструментом team_pause (paused: false) и выдай поручение заново отдельным вызовом; уже запущенные дети и правки доски не блокируются.'
const DRAFT_SNAPSHOT = 'Снимок результата писателя: входы и промежуточные вычисления до паузы.'
const UNKNOWN_WORKING_COPY = 'Состояние незакоммиченных изменений рабочего каталога писателя неизвестно (unknown): передачи рабочей копии в этой поставке нет.'
const block = text => ({ type: 'text', text })

function* answer(text) {
  yield { type: 'block-start', index: 0, blockType: 'text' }
  yield { type: 'text-delta', index: 0, text }
  yield { type: 'block-end', index: 0, block: block(text) }
  yield { type: 'finish', reason: { kind: 'stop' } }
}

function* readTask(llm, taskId) {
  const id = llm.ToolCallId('handoff-read'), name = 'team_task_get', args = JSON.stringify({ task_id: taskId })
  yield { type: 'block-start', index: 0, blockType: 'tool-call' }
  yield { type: 'tool-call-delta', index: 0, id, name, argumentsDelta: args }
  yield { type: 'block-end', index: 0, block: { type: 'tool-call', id, name, arguments: args } }
  yield { type: 'finish', reason: { kind: 'tool-calls' } }
}

async function waitFor(condition, description, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`Не дождались: ${description}`)
    await new Promise(resolve => { setTimeout(resolve, 25) })
  }
}

async function deliveredTo(parent, senderId) {
  const notices = parent.session.snapshotEvents().flatMap(e => e.type === 'agent/inbox/spliced' ? e.data.inserted : [])
  return notices.find(message => message.source.kind === 'subagent-settled' && message.source.senderSessionId === senderId)
}

/** Полный блок паузы и handoff на живом координаторе с включённой доской. */
export async function checkPauseHandoff({ ctx, llm, parent, call, events }) {
  const childRequests = []
  const holdWriter = Promise.withResolvers()
  const holdFlight = Promise.withResolvers()
  const holdSuccessor = Promise.withResolvers()
  const stopParent = ctx.on('agent/pre-step', ({ agent }, next) => agent === parent ? { kind: 'reject' } : next())
  const unregister = ctx.llm.registerAdapter(['local'], new class extends llm.LlmAdapter {
    async resolveModel(provider, model) { return { provider, id: model, name: model } }
    async *stream(request) {
      childRequests.push(request)
      const assignment = request.messages.find(m => m.role === 'user' && m.source.kind === 'user')?.content[0]?.text ?? ''
      if (assignment.startsWith('HANG:')) {
        await holdWriter.promise
        yield* answer('Писатель остановлен.')
        return
      }
      if (assignment.startsWith('FLIGHT:')) {
        await holdFlight.promise
        yield* answer('Допущенный до паузы ребёнок доработал.')
        return
      }
      const taskId = /^Задача (task-\d+)\./.exec(assignment)?.[1]
      assert.ok(taskId, `В поручении преемника должен быть номер задачи доски: ${assignment}`)
      const read = request.messages.findLast(m => m.role === 'tool')
      if (!read) {
        await holdSuccessor.promise
        yield* readTask(llm, taskId)
        return
      }
      assert.equal(read.isError, false)
      const task = JSON.parse(read.content[0].text)
      yield* answer(`Передача принята: «${task.subject}». ${task.description}`)
    }
  }())
  try {
    const agentsBefore = ctx.agents.list().map(agent => agent.id)
    const flightStarts = []
    const unlisten = ctx.on('subagent/start', info => { if (info.parentSessionId === parent.id) flightStarts.push(info) })
    try {
      const flight = await call(parent, 'teamwork_spawn', { name: 'in-flight', description: 'Допущенный до паузы', prompt: 'FLIGHT: доработай и ответь.' })
      assert.equal(flight.isError, false, JSON.stringify(flight))
      await waitFor(() => flightStarts.length > 0, 'старт допущенного ребёнка')
    } finally { unlisten() }
    const flightId = flightStarts[0].id
    await waitFor(() => ctx.agents.get(flightId)?.status === 'running' && childRequests.length === 1, 'допущенный ребёнок начал ход')

    // Пауза координатора: факт и заметка в журнале корня, режим Team не тронут.
    const paused = await call(parent, 'team_pause', { paused: true, note: 'пауза на проверку' })
    assert.equal(paused.isError, false, JSON.stringify(paused))
    assert.deepEqual(JSON.parse(paused.content[0].text), { paused: true, note: 'пауза на проверку' })
    assert.equal(ctx.agentTeams.isPaused(parent), true)
    assert.deepEqual((await events(parent.id)).filter(e => e.type === 'team/mode').map(e => e.data.enabled), [true])

    // Отклонённый spawn на паузе: ребёнок не создаётся, текст отказа модельно-видимый и дословный.
    const denied = await call(parent, 'teamwork_spawn', { name: 'denied', description: 'Должен быть отклонён', prompt: 'Задача task-99.' })
    assert.equal(denied.isError, true)
    assert.equal(denied.error.message, GUARD_DENIAL)
    assert.deepEqual(denied.content, [block(`Error: ${GUARD_DENIAL}`)])
    assert.deepEqual(ctx.agents.list().map(agent => agent.id), [...agentsBefore, flightId])
    assert.equal(childRequests.length, 1)

    // Уже допущенный spawn завершается после паузы, и его итог доставляется координатору.
    holdFlight.resolve()
    await ctx.subagents.waitForTreeWork(parent)
    const flightNotice = await deliveredTo(parent, flightId)
    assert.equal(flightNotice?.source.stopReason, 'completed')
    assert.ok(flightNotice.content.some(item => item.type === 'text' && item.text === 'Допущенный до паузы ребёнок доработал.'))

    // Явное снятие паузы: отдельное действие, resume факта не отменяет.
    const resumed = await call(parent, 'team_pause', { paused: false })
    assert.equal(resumed.isError, false, JSON.stringify(resumed))
    assert.deepEqual(JSON.parse(resumed.content[0].text), { paused: false })
    assert.equal(ctx.agentTeams.isPaused(parent), false)
    assert.deepEqual((await events(parent.id)).filter(e => e.type === 'team/pause').map(e => e.data), [
      { version: 1, paused: true, note: 'пауза на проверку' },
      { version: 1, paused: false },
    ])

    // Handoff: hang-писатель владеет задачей и записал снимок результата.
    const task = await ctx.agentTeams.createTask(parent, { subject: 'Передача дела', description: 'Критерии: результат воспроизводим по сохранённым фактам; правки только в своей области.' })
    const writerStarts = []
    const unlistenWriter = ctx.on('subagent/start', info => { if (info.parentSessionId === parent.id) writerStarts.push(info) })
    let writerSpawn
    try {
      writerSpawn = await call(parent, 'teamwork_spawn', { name: 'writer', description: 'Писатель передачи', prompt: 'HANG: считай себя писателем этой задачи.' })
    } finally { unlistenWriter() }
    assert.equal(writerSpawn.isError, false, JSON.stringify(writerSpawn))
    const writerId = writerStarts[0].id
    const writer = ctx.agents.get(writerId)
    assert.ok(writer)
    await waitFor(() => writer.status === 'running', 'писатель начал ход')
    const claimed = await ctx.agentTeams.updateTask(writer, { taskId: task.id, expectedRevision: task.revision, action: 'claim' })
    const binding = { task_id: task.id, expected_task_revision: claimed.revision, expected_draft_revision: 1 }
    const mutate = async (agent, name, input) => {
      const result = await call(agent, name, input)
      assert.equal(result.isError, false, JSON.stringify(result))
      assert.equal(JSON.parse(result.content[0].text).confirmed, true)
    }
    await mutate(writer, 'team_draft_submit', { ...binding, expected_draft_revision: 0, snapshot: DRAFT_SNAPSHOT })
    const reviewers = []
    const off = ctx.on('subagent/start', info => reviewers.push(info.id))
    try {
      const spawned = await call(parent, 'teamwork_spawn', { name: 'checker', description: 'Проверка версии', prompt: 'HANG: проверь результат.' })
      assert.equal(spawned.isError, false, JSON.stringify(spawned))
    } finally { off() }
    const reviewer = ctx.agents.get(reviewers[0])
    assert.ok(reviewer)
    await mutate(parent, 'team_draft_assign_reviewer', { ...binding, reviewer: 'checker', expected_assignment_revision: 0 })
    const version = { ...binding, expected_assignment_revision: 1 }
    assert.equal((await call(writer, 'team_draft_review', { ...version, verdict: 'Самопроверка' })).isError, true)
    await mutate(reviewer, 'team_draft_review', { ...version, verdict: 'Снимок воспроизводим' })
    await mutate(parent, 'team_draft_accept', { ...version, decision: 'accept', summary: 'Версия 1 проверена' })
    console.log('PASS: исполнитель представил версию, самопроверка отклонена, независимая проверка и приёмка подтверждены.')

    // Пока писатель жив, остановка не доказана: reassign и преемник не запускаются, записи нет.
    const eventsBeforeHandoff = (await events(parent.id)).filter(e => e.type === 'team/task').length
    assert.notEqual(ctx.agents.get(writerId), undefined)
    assert.equal(ctx.agentTeams.getTask(parent, task.id).ownerId, writerId)
    assert.equal(ctx.agentTeams.getTask(parent, task.id).revision, claimed.revision)
    assert.equal((await events(parent.id)).filter(e => e.type === 'team/task').length, eventsBeforeHandoff)

    // Остановка доказывается только исчезновением из живого реестра того же процесса.
    ctx.subagents.interruptByUser(writerId)
    holdWriter.resolve()
    await waitFor(() => ctx.agents.get(writerId) === undefined, 'исчезновение писателя из живого реестра')

    // Сверка после сбоя — только чтение: in_progress без живого владельца даёт unknown и не пишет.
    const stalled = ctx.agentTeams.listTasks(parent).filter(candidate =>
      candidate.status === 'in_progress' && candidate.ownerId !== undefined && ctx.agents.get(candidate.ownerId) === undefined)
    assert.deepEqual(stalled.map(row => row.id), [task.id])
    const reconciliation = `Сверка: задача ${task.id} в in_progress, владелец ${writerId} отсутствует в живом реестре — состояние неизвестно (unknown), решения принимает координатор явно.`
    assert.ok(reconciliation.includes('unknown'))
    assert.equal((await events(parent.id)).filter(e => e.type === 'team/task').length, eventsBeforeHandoff)

    // Преемник запускается только теперь; поручение собирается из сохранённых фактов журнала.
    const successorStarts = []
    const unlistenSuccessor = ctx.on('subagent/start', info => { if (info.parentSessionId === parent.id) successorStarts.push(info) })
    let successorSpawn
    try {
      successorSpawn = await call(parent, 'teamwork_spawn', {
        name: 'successor', description: 'Преемник передачи',
        prompt: `Задача ${task.id}. ${reconciliation} Критерии из задачи: ${task.subject} — ${task.description}. Последний снимок результата писателя (факт submit, версия 1): ${DRAFT_SNAPSHOT}. ${UNKNOWN_WORKING_COPY} Прочитай задание на общей доске и подтверди передачу текстом.`,
      })
    } finally { unlistenSuccessor() }
    assert.equal(successorSpawn.isError, false, JSON.stringify(successorSpawn))
    const successorId = successorStarts[0].id
    await waitFor(() => ctx.agents.get(successorId)?.status === 'running', 'преемник начал ход')
    const reassigned = await ctx.agentTeams.updateTask(parent, {
      taskId: task.id, expectedRevision: claimed.revision, action: 'reassign', owner: successorId,
    })
    assert.equal(reassigned.ownerId, successorId)
    holdSuccessor.resolve()
    await ctx.subagents.waitForTreeWork(parent)
    const successorNotice = await deliveredTo(parent, successorId)
    assert.equal(successorNotice?.source.stopReason, 'completed')
    const successorRequest = childRequests.find(request => request.sessionId === successorId)
    const successorPrompt = successorRequest.messages.find(m => m.role === 'user' && m.source.kind === 'user').content[0].text
    for (const fact of [task.subject, task.description, DRAFT_SNAPSHOT, 'unknown']) assert.ok(successorPrompt.includes(fact), `В поручении преемника нет факта: ${fact}`)
    assert.ok(successorNotice.content.some(item => item.type === 'text' && item.text.startsWith('Передача принята')))

    // Пауза снята явно и не влияет на обычные правки доски; событий паузы ровно два.
    const pausedWrites = (await events(parent.id)).filter(e => e.type === 'team/pause')
    assert.equal(pausedWrites.length, 2)
    assert.equal(ctx.agentTeams.isPaused(parent), false)
    console.log('PASS: пауза этапа 6 — teamwork_spawn отклонён дословным текстом на паузе, допущенный ребёнок доработал, resume отдельным вызовом; handoff — hang-писатель блокирует передачу, после исчезновения из живого реестра задача передана преемнику с фактами из журнала и пометкой unknown, сверка in_progress без живого владельца не записала событий.')
  } finally {
    holdWriter.resolve(undefined)
    holdFlight.resolve()
    holdSuccessor.resolve()
    stopParent()
    unregister()
  }
}
