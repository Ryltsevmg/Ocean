/** Маршрут реального teamwork_spawn на локальных модельных фикстурах. */
import assert from 'node:assert/strict'

/** Проверить выбор координатора отдельно от глобальных настроек и обычного экземпляра spawn. */
export async function checkModelRoutes({ ctx, llm, create, call, events }) {
  const { content } = await ctx.agentPresets.readDocument('teamwork-coordinator')
  assert.doesNotMatch(content, /^\s*agentOptions:/m, 'Пресет не должен задавать маршрут по умолчанию')
  const selected = { provider: 'route-local', model: 'allowed' }
  const unavailable = { ...selected, model: 'unavailable' }
  const unavailableMessage = 'Тестовый адаптер: модель route-local/unavailable недоступна'
  const parentRoute = { provider: 'local', model: 'smoke' }
  const coord = await create('route-policy', 'teamwork-coordinator', agent => {
    agent.session.append('subagent/model-selection-policy', { allowedModels: [selected, unavailable] })
  })
  const noPolicy = await create('route-no-policy', 'teamwork-coordinator')
  const ordinary = await create('route-ordinary', 'ordinary')
  const ordinaryPrompt = 'Назови единицу длины для учебной карточки.'
  const requests = [], children = [], resolutions = []
  ctx.llm.registerAdapter(['local', 'route-local'], new class extends llm.LlmAdapter {
    async listModels(provider) { return ['allowed', 'outside'].map(id => ({ provider, id, name: id })) }
    async resolveModel(provider, id) {
      resolutions.push({ provider, model: id })
      if (provider === unavailable.provider && id === unavailable.model) throw new Error(unavailableMessage)
      return { provider, id, name: id, reasoning: { efforts: ['low', 'high'].map(id => ({ id, name: id })), defaultEffort: 'low' } }
    }
    async *stream(request) {
      requests.push(request)
      const text = request.messages.some(m => m.content.some(b => b.type === 'text' && b.text === ordinaryPrompt))
        ? 'Единица длины — метр.' : 'Маршрут проверен.'
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'text-delta', index: 0, text }
      yield { type: 'block-end', index: 0, block: { type: 'text', text } }
      yield { type: 'finish', reason: { kind: 'stop' } }
    }
  }())
  noPolicy.model.select({ ...parentRoute, reasoningEffort: 'high' })
  noPolicy.followup(llm.createUserMessage({ content: [{ type: 'text', text: 'Проверь маршрут родителя.' }], source: { kind: 'user' } }))
  await noPolicy.whenIdle()
  assert.equal(requests.length, 1)
  const parentRequest = requests.pop()
  assert.deepEqual([parentRequest.sessionId, parentRequest.provider, parentRequest.model, parentRequest.reasoningEffort],
    [noPolicy.id, parentRoute.provider, parentRoute.model, 'high'])
  ctx.on('agent/pre-step', ({ agent }, next) => [coord, noPolicy, ordinary].includes(agent) ? { kind: 'reject' } : next())
  ctx.on('agent/created', ({ agent }) => { children.push(agent) })
  const args = { description: 'Выбор маршрута', prompt: 'Верни краткий текст.' }
  const discover = async (agent, input) => {
    const result = await call(agent, 'list_subagent_models', input)
    assert.equal(result.isError, false, JSON.stringify(result))
    return result.content[0].text
  }
  assert.equal(await discover(coord, {}), 'route-local — route-local')
  assert.equal(await discover(coord, { provider: selected.provider }), 'route-local/allowed — allowed')
  assert.match(await discover(coord, selected), /low \(default\).*\nhigh — high/)
  assert.equal(await discover(noPolicy, { provider: 'local' }), 'local/smoke — smoke')
  assert.equal(ctx.tools.get('list_subagent_models', ordinary), undefined)
  assert.equal(ctx.tools.get('teamwork_spawn', ordinary), undefined)
  const fields = ctx.tools.get('ordinary_spawn', ordinary).parameters
  for (const field of ['provider', 'model', 'reasoning_effort']) assert.ok(!Object.hasOwn(fields, field))
  for (const [agent, tool, selection, reason] of [
    [coord, 'teamwork_spawn', { provider: selected.provider }, /supplied together/],
    [coord, 'teamwork_spawn', { model: selected.model }, /supplied together/],
    [coord, 'teamwork_spawn', { reasoning_effort: 'high' }, /requires both/],
    [coord, 'teamwork_spawn', parentRoute, /not allowed/],
    [coord, 'teamwork_spawn', { ...selected, model: 'outside' }, /not allowed/],
    [noPolicy, 'teamwork_spawn', selected, /limited to the parent route/],
    [ordinary, 'ordinary_spawn', selected, /disabled|unknown|unexpected|additional/i],
  ]) {
    const denied = await call(agent, tool, { ...args, ...selection })
    assert.equal(denied.isError, true, JSON.stringify(denied))
    assert.match(denied.content[0].text, reason)
    assert.equal(children.length, 0)
    assert.equal(requests.length, 0)
  }
  async function checkPreflightFailure(selection, expectedError, expectedResolutions) {
    const before = { resolutions: resolutions.length, children: children.length, streams: requests.length }
    const failure = await call(coord, 'teamwork_spawn', { ...args, ...selection })
    assert.equal(failure.isError, true)
    assert.deepEqual(failure.error, expectedError)
    assert.deepEqual(failure.content, [{ type: 'text', text: `Error: ${expectedError.message}` }])
    assert.deepEqual(resolutions.slice(before.resolutions), expectedResolutions, 'Маршруты, запрошенные при отказе')
    assert.equal(children.length, before.children)
    assert.equal(requests.length, before.streams)
  }
  // Модель с тем же именем у другого зарегистрированного провайдера не разрешена политикой.
  await checkPreflightFailure({ provider: 'local', model: 'allowed' }, {
    message: 'child LLM route "local/allowed" is not allowed for this Session',
  }, [])
  await checkPreflightFailure({ ...selected, reasoning_effort: 'unknown' }, {
    message: 'provider "route-local" model "allowed" does not support reasoning effort "unknown"',
    info: { name: 'LlmError', code: 'UNSUPPORTED_REASONING_EFFORT' },
  }, [selected])
  await checkPreflightFailure(unavailable, { message: unavailableMessage }, [unavailable])

  for (const [agent, selection, expected, effort] of [
    [coord, { ...selected, reasoning_effort: 'high' }, selected, 'high'],
    [coord, {}, parentRoute, 'low'],
    [noPolicy, {}, parentRoute, 'high'],
    [noPolicy, parentRoute, parentRoute, 'low'],
  ]) {
    const before = children.length
    const result = await call(agent, 'teamwork_spawn', { ...args, ...selection })
    assert.equal(result.isError, false, JSON.stringify(result))
    await ctx.subagents.waitForTreeWork(agent)
    assert.equal(children.length, before + 1)
    assert.equal(requests.length, before + 1)
    const child = children[before], request = requests[before]
    assert.equal(child.session.header.parentSession, agent.id)
    assert.equal(child.session.header.isSeeded, false)
    assert.equal(ctx.agentPresets.composedPreset(child.ctx), 'teamwork-reviewer')
    assert.equal(request.sessionId, child.id)
    assert.deepEqual([request.provider, request.model, request.reasoningEffort], [expected.provider, expected.model, effort])
    assert.deepEqual(request.tools.map(tool => tool.name).sort(), ['team_draft_get', 'team_draft_review', 'team_draft_submit', 'team_task_get', 'team_task_list'])
  }
  console.log('PASS: недоступная разрешённая модель вернула ошибку до создания ребёнка без подмены; для той же пары родитель high, наследование high, явный выбор без усилия low.')

  const name = 'ordinary-once'
  const before = children.length
  assert.equal(ctx.agentPresets.composedPreset(ordinary.ctx), 'ordinary')
  assert.equal(ctx.agentTeams.isEnabled(ordinary), false)
  assert.deepEqual(ordinary.model.current(), parentRoute)
  const receipt = await call(ordinary, 'ordinary_spawn', { name, description: 'Разовый вопрос', prompt: ordinaryPrompt })
  assert.equal(receipt.isError, false, JSON.stringify(receipt))
  let deadline
  try {
    await Promise.race([
      (async () => { await ctx.subagents.waitForTreeWork(ordinary); await ordinary.whenIdle() })(),
      new Promise((_, reject) => { deadline = setTimeout(() => reject(new Error('Истёк срок завершения ordinary_spawn')), 30_000) }),
    ])
  } finally { clearTimeout(deadline) }
  assert.equal(children.length, before + 1); assert.equal(requests.length, before + 1)
  const child = children[before], request = requests[before]
  assert.notEqual(child.id, ordinary.id); assert.equal(child.session.header.parentSession, ordinary.id)
  assert.equal(child.session.header.isSeeded, false); assert.equal(ctx.agentPresets.composedPreset(child.ctx), 'ordinary')
  assert.equal(request.sessionId, child.id)
  assert.deepEqual([request.provider, request.model], [parentRoute.provider, parentRoute.model])
  assert.ok(request.messages.some(m => m.source.kind === 'user' && m.role === 'user' && m.content.some(b => b.type === 'text' && b.text === ordinaryPrompt)))
  for (const tool of ['teamwork_spawn', 'list_subagent_models', 'team_draft_get', 'team_draft_review', 'team_draft_submit', 'team_task_get', 'team_task_list']) {
    assert.ok(!request.tools?.some(t => t.name === tool), `Обычному ребёнку не должен объявляться ${tool}`)
  }
  assert.deepEqual(ordinary.model.current(), parentRoute)
  assert.equal(ctx.agentTeams.isEnabled(ordinary), false)
  assert.equal(await ctx.sessions.flush(ordinary.session), true)
  const log = await events(ordinary.id)
  assert.ok(!log.some(e => e.type === 'team/mode'))
  const catalog = log.filter(e => e.type === 'subagent/catalog').map(e => e.data)
  assert.equal(catalog.length, 1); assert.equal(catalog[0].childId, child.id); assert.equal(catalog[0].name, name)
  assert.equal(receipt.content[0].text, `started subagent ${catalog[0].name}`)
  const output = (await events(child.id)).filter(e => e.type === 'assistant/message').at(-1)?.data.message
  assert.deepEqual(output?.content, [{ type: 'text', text: 'Единица длины — метр.' }])
  const inbox = log.flatMap(e => e.type === 'agent/inbox/spliced' ? e.data.inserted : []).filter(m => m.source.kind === 'subagent-settled')
  assert.equal(inbox.length, 1); assert.equal(inbox[0].source.senderSessionId, child.id)
  assert.equal(inbox[0].source.stopReason, 'completed'); assert.deepEqual(inbox[0].content.slice(-1), output.content)
  console.log('PASS: ordinary_spawn доставил разовое поручение и ответ обычному родителю через свежую сессию; маршрут прежний, Team выключена, записей team/mode нет.')
}
