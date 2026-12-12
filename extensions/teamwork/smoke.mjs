/** Изолированная проверка локального bundle на установленных артефактах Ocean. */
import { globSync } from 'node:fs'
import assert from 'node:assert/strict'
import { checkProcurement } from './procurement-smoke.mjs'
import { checkModelRoutes } from './model-route-smoke.mjs'
import { checkPauseHandoff } from './pause-handoff-smoke.mjs'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createRequire, registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const workspace = process.argv.includes('--workspace')
const bundle = JSON.parse(await readFile(new URL('./package.json', import.meta.url), 'utf8'))
function moduleResolver() {
  if (!workspace) {
    assert.ok(process.versions.electron && process.env.OCEAN_INSTALL_DIR, 'Нужны установленный Electron и OCEAN_INSTALL_DIR')
    const installed = createRequire(join(process.env.OCEAN_INSTALL_DIR, 'package.json'))
    assert.equal(installed('./package.json').version, bundle.engines.ocean)
    return installed.resolve
  }
  const root = fileURLToPath(new URL('../../', import.meta.url))
  const byName = new Map(globSync('packages/*/*/package.json', { cwd: root }).map(path => {
    const local = createRequire(join(root, path))
    return [local('./package.json').name, local.resolve]
  }))
  return name => (byName.get(name) ?? createRequire(join(root, 'package.json')).resolve)(name)
}
const resolveModule = moduleResolver()
const load = name => import(pathToFileURL(resolveModule(name)).href)
const boot = await load('@ocean/ocean-app-boot')
const llm = await load('@ocean/ocean-llm')
// Временный хост не установлен: для его bare imports используем реальные package exports.
// Обе политики роли импортируют @ocean/ocean-tool-executor-native из комплекта — их parentURL в списке.
const policyUrls = ['./role-policy.js', './role-policy-git.js'].map(p => new URL(p, import.meta.url).href)
function installedModules(dir) {
  const tmpUrl = pathToFileURL(dir + '/').href
  return registerHooks({ resolve(specifier, context, next) {
    if ((context.parentURL?.startsWith(tmpUrl) || policyUrls.includes(context.parentURL)) && specifier.startsWith('@')) {
      const local = specifier === bundle.name || specifier.startsWith(`${bundle.name}/`)
      const file = local ? createRequire(import.meta.url).resolve(specifier) : resolveModule(specifier)
      return next(pathToFileURL(file).href, context)
    }
    return next(specifier, context)
  } })
}
const roles = ['teamwork-scout', 'teamwork-financier', 'teamwork-reviewer']
// Первая поставка каталога: только текстовые специалисты — тем же restrict-политике и persona-инструкции из матрицы ролей.
const catalogRoles = ['teamwork-analyst', 'teamwork-architect', 'teamwork-designer', 'teamwork-marketer', 'teamwork-product-manager', 'teamwork-ops', 'teamwork-security', 'teamwork-generalist']
// Поставка 5.1: роли код-маршрута со второй политикой (доска + bash) — вне checkRolePolicy, их права проверяет git-route-блок.
const gitRoles = ['teamwork-engineer', 'teamwork-code-reviewer']
const allRoles = [...roles, ...catalogRoles]
const coord = 'teamwork-coordinator'
const model = { provider: 'local', model: 'smoke' }
let ctx
const [patch] = boot.bundlePatchPaths(dirname(fileURLToPath(import.meta.url)), bundle.ocean.bundle)
async function start({ team = true, teamTools = team, spawn = true, ordinarySpawn = false, omitFlushListener = false } = {}) {
  const row = (name, config) => ({ id: name, name: `@ocean/ocean-${name}`, config })
  const host = [row('llm'), row('session'), row('session-query'), row('session-projection'), row('session-persistence-jsonl', { root: join(dir, 'logs') }),
    row('system-prompt', { personaPrefix: '' }), row('tools'), row('tool-executor-native'), row('agent'), row('agent-loop', { agents: [] }),
    row('agent-preset-registry', { default: 'ordinary' }), row('agent-preset', { id: 'ordinary', plugins: [] }),
    row('fs-local'), row('working-directory', { defaultDirectory: dir }), row('subagent'),
    // Контрольный bash для активации пресетов git-маршрута: как board-инструменты, он должен существовать при старте хоста.
    { id: 'smoke-bash', name: '@local/ocean-teamwork/smoke-bash-probe' }]
  if (team) host.push(row('agent-team'))
  if (teamTools) host.push(row('tool-agent-team'))
  if (spawn) host.push(row('subagent-spawn-in-process', { providerName: 'spawn' }))
  if (ordinarySpawn) host.push(row('tool-subagent', { provider: 'spawn', toolName: 'ordinary_spawn' }))
  const config = join(dir, 'host.json')
  await writeFile(config, JSON.stringify(host))
  ctx = await boot.boot('teamwork-smoke', config, boot.loadOverlayPatches('teamwork-smoke', patch), host => {
    if (omitFlushListener) host.on('internal/listener', name => name === 'session/flush' ? () => {} : undefined)
  })
}
const create = async (sessionId, preset, setup, meta) => (await ctx.agents.create({ sessionId, meta: { agentPreset: preset, ...meta }, agentOptions: model,
  setup: async (scope, agent) => { await ctx.agentPresets.mount(scope, preset); await setup?.(agent) },
})).agent
const resume = async (resumeSessionId, preset) => (await ctx.agents.resume({ resumeSessionId, agentOptions: model,
  setup: async scope => { await ctx.agentPresets.mount(scope, preset) },
})).agent
async function events(id) {
  const handle = await ctx.sessionPersistence.open(id, 'read')
  try { return (await handle.read()).events } finally { await handle.close() }
}
async function modes(id) { return (await events(id)).filter(e => e.type === 'team/mode').map(e => e.data.enabled) }
const signal = new AbortController().signal
const resolveTools = agent => ctx.tools.resolve({ agent, modelSelection: model, signal })
async function dispatch(agent, toolSet, name, args = {}) {
  const calls = [{ type: 'tool-call', id: llm.ToolCallId(name), name, arguments: JSON.stringify(args) }]
  return (await ctx.tools.execute({ agent, toolSet, calls, signal })).results[0].result
}
async function call(agent, name, args) {
  const toolSet = await resolveTools(agent)
  try { return await dispatch(agent, toolSet, name, args) } finally { toolSet.dispose() }
}
const boardTools = ['team_draft_get', 'team_draft_review', 'team_draft_submit', 'team_task_get', 'team_task_list']
const probeCalls = []
function registerProbe(scope, name) {
  return scope.tools.register({ name, description: 'Контроль вызова', parameters: {},
    output: { schema: { type: 'string' }, render: (_, text) => [{ type: 'text', text }] },
    execute: () => { probeCalls.push(name); return 'CONTROL' } })
}
async function advertised(agent) {
  const toolSet = await resolveTools(agent)
  try {
    const assembly = await ctx.systemPrompt.assemble({ agent, scope: agent, modelSelection: model, signal, toolSet })
    return assembly.tools.map(t => t.name).sort()
  } finally { toolSet.dispose() }
}
async function checkRolePolicy(ordinary) {
  registerProbe(ctx, 'global_probe')
  const agents = []
  for (const role of allRoles) {
    const agent = await create(`policy-${role}`, role)
    await ctx.agentTeams.setEnabled(agent, true)
    const task = await ctx.agentTeams.createTask(agent, { subject: 'Контроль', description: 'Без изменений' })
    agents.push({ agent, task })
    await advertised(agent)
  }
  registerProbe(ctx, 'later_global_probe')
  for (const name of ['global_probe', 'later_global_probe']) {
    assert.ok((await advertised(ordinary)).includes(name))
    assert.equal((await call(ordinary, name, {})).isError, false)
  }
  for (const { agent, task } of agents) {
    registerProbe(agent.ctx, 'same_scope_probe')
    assert.ok(ctx.tools.get('same_scope_probe', agent), 'Локальная регистрация остаётся видимой в реестре')
    const localDenied = await dispatch(agent, undefined, 'same_scope_probe')
    assert.equal(localDenied.isError, true)
    assert.match(JSON.stringify(localDenied), /Этот инструмент недоступен выбранной роли/)
    assert.equal(ctx.tools.get('later_global_probe', agent), undefined)
    for (const [name, input] of [['global_probe', {}], ['later_global_probe', {}], ['same_scope_probe', {}],
      ['team_task_create', { subject: 'Лишняя', description: 'Не создавать' }],
      ['team_task_update', { task_id: task.id, expected_revision: task.revision, action: 'claim' }]]) {
      assert.equal((await call(agent, name, input)).isError, true, `${agent.id}: выполнен ${name}`)
    }
    assert.deepEqual(probeCalls, ['global_probe', 'later_global_probe'])
    assert.deepEqual(ctx.agentTeams.listTasks(agent), [task])
    assert.deepEqual(await advertised(agent), boardTools)
    for (const [name, input] of [['team_task_get', { task_id: task.id }], ['team_task_list', {}]]) {
      const read = await call(agent, name, input)
      assert.equal(read.isError, false)
      assert.match(JSON.stringify(read), /Без изменений/)
    }
    const unshadow = registerProbe(agent.ctx, 'team_task_get')
    try {
      assert.deepEqual(await advertised(agent), boardTools.filter(name => name !== 'team_task_get'))
      assert.equal((await call(agent, 'team_task_get', {})).isError, true)
    } finally { unshadow() }
    const admitted = await resolveTools(agent)
    try {
      await ctx.agentTeams.setEnabled(agent, false)
      assert.deepEqual(await advertised(agent), [])
      const stale = await dispatch(agent, admitted, 'team_task_get', { task_id: task.id })
      assert.equal(stale.isError, true)
      assert.match(JSON.stringify(stale), /TEAM_DISABLED|enable Agent Teams/)
      assert.equal((await dispatch(agent, undefined, 'team_task_get', { task_id: task.id })).isError, true)
      assert.equal((await call(agent, 'team_task_list', {})).isError, true)
    } finally { admitted.dispose() }
    assert.deepEqual(probeCalls, ['global_probe', 'later_global_probe'])
  }
  console.log('PASS: одиннадцать ролей (три учебные и восемь каталога) — штатное чтение, отказы без изменения доски/счётчиков, точные объявления, Team off. Обычный чат сохранил оба контрольных инструмента.')
}
async function checkCoordinatorPrompt() {
  let request
  const unregister = ctx.llm.registerAdapter(['local'], new class extends llm.LlmAdapter {
    async resolveModel(provider, model) { return { provider, id: model, name: model } }
    async *stream(input) {
      request = input
      yield { type: 'finish', reason: { kind: 'stop' } }
    }
  }())
  try {
    for (const [preset, enabled] of [[coord, true], [coord, false], ['ordinary', false]]) {
      const agent = await create(`prompt-${preset}-${enabled}`, preset, a => {
        if (preset === coord && !enabled) a.session.append('team/mode', { enabled: false })
      })
      request = undefined
      agent.followup(llm.createUserMessage({ content: [{ type: 'text', text: 'Сравни предложения.' }], source: { kind: 'user' } }))
      await agent.whenIdle()
      assert.equal(request?.sessionId, agent.id)
      const system = request.messages.filter(m => m.role === 'system').flatMap(m => m.content.map(b => b.text)).join('\n')
      for (const cue of ['Ты координатор.', 'Используй team_task_create и teamwork_spawn', 'Запиши решение team_draft_accept', 'На паузе не выдавай новых поручений', 'не включай её снова без просьбы пользователя']) {
        assert.equal(system.includes(cue), preset === coord, `${agent.id}: ${cue}`)
      }
      assert.equal(request.tools?.some(t => t.name === 'team_task_list') ?? false, enabled)
      assert.equal(request.tools?.some(t => t.name === 'teamwork_spawn') ?? false, preset === coord)
      await ctx.sessions.flush(agent.session)
      assert.deepEqual(await modes(agent.id), preset === coord ? [enabled] : [])
    }
  } finally { unregister() }
  console.log('PASS: системный текст координатора в запросах при Team on/off, сохранённый off не изменён, ordinary без инструкций пилота.')
}
const gate = Promise.withResolvers()
let hook
const dir = await mkdtemp(join(await realpath(tmpdir()), 'teamwork-smoke-'))
try {
  hook = installedModules(dir)
  await start()
  await checkCoordinatorPrompt()
  const roster = await ctx.agentPresets.list()
  assert.deepEqual(roster.filter(r => r.id.startsWith('teamwork-') && !r.hidden).map(r => r.id), [coord])
  assert.deepEqual(roster.filter(r => r.hidden).map(r => r.id).sort(), [...allRoles, ...gitRoles].sort())
  for (const row of roster) assert.equal(row.broken, undefined, row.broken)
  assert.equal(ctx.agentPresets.defaultId, 'ordinary')
  const blank = await create('blank', 'ordinary')
  assert.deepEqual(await modes(blank.id), [])
  await checkRolePolicy(blank)
  await ctx.agentPresets.select(blank, coord)
  await ctx.agentPresets.select(blank, coord)
  await ctx.sessions.flush(blank.session)
  assert.equal(ctx.agentTeams.isEnabled(blank), workspace)
  await ctx.agentTeams.setEnabled(blank, false)
  await ctx.agentPresets.select(blank, 'ordinary')
  await ctx.agentPresets.select(blank, coord)
  assert.deepEqual(await modes(blank.id), workspace ? [true, false] : [])
  for (const enabled of [false, true]) {
    const selected = await create(`already-${enabled}`, coord, a => a.session.append('team/mode', { enabled }))
    await ctx.sessions.flush(selected.session)
    assert.deepEqual(await modes(selected.id), [enabled])
  }
  await assert.rejects(create('damaged', coord, a => a.session.append('team/mode', { enabled: 'invalid' })), /agentTeam/)
  assert.deepEqual(await modes('damaged'), ['invalid'])
  const failFlush = ctx.on('session/flush', session => { if (session.id === 'failed-save') throw new Error('smoke: failed flush') })
  try { await assert.rejects(create('failed-save', coord), /failed flush/) } finally { failFlush() }
  assert.equal(ctx.agents.get('failed-save'), undefined)
  const parent = await create('parent', coord)
  assert.deepEqual(await modes(parent.id), [true])
  const inherited = await create('child-coordinator', coord, undefined, { parentSession: parent.id, origin: 'subagent' })
  assert.deepEqual(await modes(inherited.id), [])
  const prefix = await events(parent.id)
  const fork = (await ctx.agents.create({ sessionId: 'seeded-fork', seed: prefix, inheritedEventCount: prefix.length,
    meta: { isSeeded: true, parentSession: parent.id, agentPreset: coord }, agentOptions: model,
    setup: async scope => { await ctx.agentPresets.mount(scope, coord) },
  })).agent
  assert.equal(ctx.agentTeams.isEnabled(fork), false)
  assert.deepEqual(await modes(fork.id), [true]) // Только унаследованное событие исходного чата.
  const task = await ctx.agentTeams.createTask(parent, { subject: 'Расчёт', description: 'Проверить результат' })
  assert.equal((await call(parent, 'team_task_list', {})).isError, false)
  const list = await call(parent, 'list_agent_presets', {})
  assert.equal(list.isError, false)
  for (const id of allRoles) assert.ok(JSON.stringify(list).includes(id))
  const args = { name: 'reviewer', description: 'Проверка условий', prompt: 'Проверь исходные условия.' }
  const agentsBefore = ctx.agents.list().map(a => a.id)
  const denied = await call(parent, 'teamwork_spawn', { ...args, agent_preset: coord })
  assert.deepEqual(ctx.agents.list().map(a => a.id), agentsBefore)
  assert.equal(denied.isError, true)
  assert.match(JSON.stringify(denied), /enum|agent_preset/)
  const marker = 'PARENT_ONLY_1704'
  parent.session.append('user/message', llm.createUserMessage({ content: [{ type: 'text', text: marker }], source: { kind: 'user' } }), { surfaceOp: 'append' })
  const started = Promise.withResolvers()
  let child
  ctx.on('agent/created', ({ agent }) => {
    child = agent
    registerProbe(agent.ctx, 'child_local_probe')
  })
  ctx.on('agent/pre-step', ({ agent }, next) => agent === parent ? { kind: 'reject' } : next())
  const unregisterChildAdapter = ctx.llm.registerAdapter(['local'], new class extends llm.LlmAdapter {
    async resolveModel(provider, model) { return { provider, id: model, name: model } }
    async *stream(request) {
      started.resolve(request)
      await gate.promise
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'text-delta', index: 0, text: 'Проверено.' }
      yield { type: 'block-end', index: 0, block: { type: 'text', text: 'Проверено.' } }
      yield { type: 'finish', reason: { kind: 'stop' } }
    }
  }())
  const accepted = await call(parent, 'teamwork_spawn', args)
  assert.equal(accepted.isError, false, JSON.stringify(accepted))
  const modelRequest = await started.promise
  assert.deepEqual(modelRequest.tools.map(t => t.name).sort(), boardTools)
  const request = JSON.stringify(modelRequest)
  assert.ok(request.includes(args.prompt) && request.includes('Независимо проверь расчёт') && !request.includes(marker))
  assert.equal(ctx.agentPresets.composedPreset(child.ctx), 'teamwork-reviewer')
  assert.equal(child.session.header.isSeeded, false)
  assert.deepEqual(await modes(child.id), [])
  assert.deepEqual(ctx.agentTeams.listTasks(child), [task])
  const deniedTool = await call(child, 'teamwork_spawn', args)
  assert.equal(deniedTool.isError, true)
  for (const name of ['child_local_probe', 'global_probe']) assert.equal((await call(child, name, {})).isError, true)
  assert.deepEqual(probeCalls, ['global_probe', 'later_global_probe'])
  const childRead = await call(child, 'team_task_get', { task_id: task.id })
  assert.equal(childRead.isError, false)
  assert.match(JSON.stringify(childRead), /Проверить результат/)
  gate.resolve()
  await ctx.subagents.waitForTreeWork(parent)
  const delivered = parent.session.snapshotEvents().flatMap(e => e.type === 'agent/inbox/spliced' ? e.data.inserted : [])
  const notice = delivered.find(message =>
    message.source.kind === 'subagent-settled' && message.source.senderSessionId === child.id)
  assert.equal(notice?.source.stopReason, 'completed')
  assert.ok(notice.content.some(block => block.type === 'text' && block.text === 'Проверено.'))
  console.log('PASS: отдельный in-process рецензент, свежая история, точные request.tools несмотря на local-регистрацию, родителю доставлен итоговый текст.')
  // Первая поставка каталога: тот же spawn принимает каждый новый пресет, ребёнок читает задание корня и отвечает текстом.
  function* catalogAnswer(text) {
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text }
    yield { type: 'block-end', index: 0, block: { type: 'text', text } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
  function* catalogReadBoard(taskId) {
    const id = llm.ToolCallId('catalog-read'), name = 'team_task_get', args = JSON.stringify({ task_id: taskId })
    yield { type: 'block-start', index: 0, blockType: 'tool-call' }
    yield { type: 'tool-call-delta', index: 0, id, name, argumentsDelta: args }
    yield { type: 'block-end', index: 0, block: { type: 'tool-call', id, name, arguments: args } }
    yield { type: 'finish', reason: { kind: 'tool-calls' } }
  }
  const catalogRequests = []
  const unregisterCatalogAdapter = (() => {
    unregisterChildAdapter()
    return ctx.llm.registerAdapter(['local'], new class extends llm.LlmAdapter {
      async resolveModel(provider, model) { return { provider, id: model, name: model } }
      async *stream(request) {
        catalogRequests.push(request)
        const preset = ctx.agentPresets.composedPreset(ctx.agents.get(request.sessionId).ctx)
        const read = request.messages.findLast(m => m.role === 'tool')
        if (!read) {
          const assignment = request.messages.find(m => m.role === 'user' && m.source.kind === 'user')?.content[0]?.text ?? ''
          if (preset === 'teamwork-generalist' && !['Предмет:', 'Границы:', 'Критерий:'].every(cue => assignment.includes(cue))) {
            yield* catalogAnswer('Уточните предмет, границы и критерий результата поручения.')
            return
          }
          const taskId = /^Задача (task-\d+)\./.exec(assignment)?.[1]
          assert.ok(taskId, `В поручении для ${preset} должен быть номер задачи доски`)
          yield* catalogReadBoard(taskId); return
        }
        assert.equal(read.toolCallId, 'catalog-read'); assert.equal(read.isError, false)
        const taskRead = JSON.parse(read.content[0].text)
        yield* catalogAnswer(`Прочитал задание «${taskRead.subject}»: ${taskRead.description} Ответ текстом; операции вне чтения доски недоступны.`)
      }
    }())
  })()
  try {
    const catalogCues = {
      'teamwork-analyst': ['Проанализируй переданные данные', 'Не исправляй исходные данные ради результата'],
      'teamwork-architect': ['варианты решения с зависимостями, рисками и критерием выбора', 'Не меняй систему и не утверждай решение вместо координатора'],
      'teamwork-designer': ['с состояниями экранов и наблюдаемыми критериями проверки', 'Макет не отрисовывай и визуальную проверку не заявляй'],
      'teamwork-marketer': ['с источниками, допущениями и пометками о непроверенных утверждениях', 'не публикуй, не запускай кампаний и не расходуй средства'],
      'teamwork-product-manager': ['постановку, приоритеты, критерии принятия и открытые вопросы в пределах запроса', 'Не меняй задачи и не объявляй решение утверждённым'],
      'teamwork-ops': ['План не выполняй', 'не перезапускай и не развёртывай сервисы'],
      'teamwork-security': ['модель угроз в границах задания', 'Секреты не ищи и активное воздействие не проводи'],
      'teamwork-generalist': ['предмет, границы и критерий результата', 'запроси уточнение', 'Прав специалистов не бери'],
    }
    for (const role of catalogRoles) {
      const assignment = role === 'teamwork-generalist'
        ? 'Предмет: задание на доске. Границы: только чтение доски и текстовый ответ. Критерий: в ответе назван предмет задания.'
        : 'Текстовая проверка каталога.'
      const prompt = `Задача ${task.id}. ${assignment} Прочитай задание на общей доске. Только проверка каталога, без заказа.`
      const starts = []
      const unlisten = ctx.on('subagent/start', info => { if (info.parentSessionId === parent.id) starts.push(info) })
      let spawn
      try {
        spawn = await call(parent, 'teamwork_spawn', { name: role.replace('teamwork-', ''), agent_preset: role, description: 'Первая поставка каталога', prompt })
      } finally { unlisten() }
      assert.equal(spawn.isError, false, JSON.stringify(spawn))
      assert.equal(starts.length, 1)
      const id = starts[0].id
      const child = ctx.agents.get(id)
      assert.equal(child.session.header.parentSession, parent.id)
      assert.equal(child.session.header.isSeeded, false)
      assert.equal(ctx.agentPresets.composedPreset(child.ctx), role)
      // Ребёнок ещё жив: listTasks принимает только точного живого исполнителя.
      assert.deepEqual(ctx.agentTeams.listTasks(child), [task])
      assert.deepEqual(await modes(id), [])
      await ctx.subagents.waitForTreeWork(parent)
      const childRequests = catalogRequests.filter(request => request.sessionId === id)
      assert.deepEqual(childRequests.map(request => request.tools.map(tool => tool.name).sort()), [boardTools, boardTools])
      const system = childRequests[0].messages.filter(m => m.role === 'system').flatMap(m => m.content.map(b => b.text)).join('\n')
      for (const cue of ['team_draft_submit', 'team_draft_review', ...catalogCues[role]]) assert.ok(system.includes(cue), `${role}: ${cue}`)
      const delivered = parent.session.snapshotEvents().flatMap(e => e.type === 'agent/inbox/spliced' ? e.data.inserted : [])
      const notice = delivered.find(message => message.source.kind === 'subagent-settled' && message.source.senderSessionId === id)
      assert.equal(notice?.source.stopReason, 'completed')
      assert.ok(notice.content.some(block => block.type === 'text' && block.text.startsWith('Прочитал задание')), `${role}: текстовый ответ`)
    }
    // Универсал без предмета/границ/критерия: уточнение без чтения доски и без инструментов.
    const vagueStarts = []
    const unlistenVague = ctx.on('subagent/start', info => { if (info.parentSessionId === parent.id) vagueStarts.push(info) })
    let vagueSpawn
    try {
      vagueSpawn = await call(parent, 'teamwork_spawn', { name: 'universal-clarify', agent_preset: 'teamwork-generalist', description: 'Поручение без критерия', prompt: 'Посмотри, всё ли в порядке с учебным сравнением.' })
    } finally { unlistenVague() }
    assert.equal(vagueSpawn.isError, false, JSON.stringify(vagueSpawn))
    await ctx.subagents.waitForTreeWork(parent)
    const vagueId = vagueStarts[0].id
    const vagueRequests = catalogRequests.filter(request => request.sessionId === vagueId)
    assert.equal(vagueRequests.length, 1)
    assert.deepEqual(vagueRequests[0].tools.map(tool => tool.name).sort(), boardTools)
    const vagueDelivered = parent.session.snapshotEvents().flatMap(e => e.type === 'agent/inbox/spliced' ? e.data.inserted : [])
    const vagueNotice = vagueDelivered.find(message => message.source.kind === 'subagent-settled' && message.source.senderSessionId === vagueId)
    assert.equal(vagueNotice?.source.stopReason, 'completed')
    assert.ok(vagueNotice.content.some(block => block.type === 'text' && block.text === 'Уточните предмет, границы и критерий результата поручения.'))
    assert.deepEqual(probeCalls, ['global_probe', 'later_global_probe'])
  } finally { unregisterCatalogAdapter() }
  console.log('PASS: каталог первой поставки — восемь пресетов приняты teamwork_spawn, у каждого ребёнка пять инструментов доски, персона по матрице, задание корня прочитано и текст доставлен; универсал с предметом/границами/критерием прочитал задание, а без них запросил уточнение без вызова инструментов.')
  for (const role of gitRoles) {
    const member = await create('check-' + role, role)
    await ctx.agentTeams.setEnabled(member, true)
    assert.deepEqual(await advertised(member), ['bash', ...boardTools])
  }
  await checkPauseHandoff({ ctx, llm, parent: await create('pause-handoff', coord), call, events })
  await ctx.agentTeams.setEnabled(parent, false)
  assert.deepEqual(await modes(parent.id), [true, false])
  await ctx.fiber.dispose()
  await start()
  for (const [id, expected] of [['parent', [true, false]], ['blank', workspace ? [true, false] : []]]) {
    const restored = await resume(id, coord)
    assert.equal(ctx.agentTeams.isEnabled(restored), false)
    assert.deepEqual(await modes(id), expected)
  }
  const restored = ctx.agents.get('parent')
  await ctx.agentTeams.setEnabled(restored, true)
  assert.deepEqual(ctx.agentTeams.listTasks(restored), [task])
  await checkProcurement({ ctx, llm, parent: await create('procurement', coord), call, events })
  await ctx.fiber.dispose()
  await start({ ordinarySpawn: true })
  await checkModelRoutes({ ctx, llm, create, call, events })
  await ctx.fiber.dispose()
  await start({ omitFlushListener: true })
  const ordinary = await create('no-listener-ordinary', 'ordinary')
  assert.equal(await ctx.sessions.flush(ordinary.session), false)
  await assert.rejects(create('no-listener-coordinator', coord), /session\/flush/)
  assert.equal(ctx.agents.get('no-listener-coordinator'), undefined)
  await ctx.fiber.dispose()
  await start({ team: false, spawn: false })
  assert.match((await ctx.agentPresets.resolve(coord)).broken, /agentTeams/)
  await assert.rejects(create('missing-team', coord), /agentTeams/)
  await ctx.fiber.dispose()
  await start({ spawn: false, teamTools: false })
  for (const role of allRoles) {
    assert.match((await ctx.agentPresets.resolve(role)).broken, /Нет штатного глобального инструмента доски/)
    await assert.rejects(create(`missing-reads-${role}`, role), /Нет штатного глобального инструмента доски/)
  }
  const partial = await create('partial-host', coord)
  assert.deepEqual(await modes(partial.id), [true])
  for (const [name, input] of [['teamwork_spawn', args], ['team_task_list', {}]]) {
    assert.equal(ctx.tools.get(name, partial), undefined)
    assert.equal((await call(partial, name, input)).isError, true)
  }
  console.log('PASS: реальные patch/роли, Team startup/off/restore/blank, отказ при ошибках; без рабочего профиля и сети.')
} finally {
  gate.resolve()
  try { await ctx?.fiber.dispose() } finally {
    try { hook?.deregister() } finally {
      assert.equal(await realpath(dir), dir)
      assert.equal(dirname(dir), await realpath(tmpdir()))
      assert.match(basename(dir), /^teamwork-smoke-/)
      await rm(dir, { recursive: true })
    }
  }
}
