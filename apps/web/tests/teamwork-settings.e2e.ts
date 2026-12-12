/** Project defaults and team policy in the shipped settings surface. */
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { JobId } from '@ocean/ocean-jobs'
import { chromium } from 'playwright'
import { expect, it } from 'vitest'
import { captureStableAria, compareOrRefreshGolden, launchWebScaffold, webSnapshotMode } from './scaffold.ts'
import { newEnglishPage, openSettings } from './support.ts'

it('keeps the selected project’s team and preset across reload and rejects stale settings', async () => {
  const scaffold = await launchWebScaffold()
  try {
    const registry = scaffold.ctx.workspaceRegistry
    const workspace = await registry.create(scaffold.workspaceCwd, 'Team project')
    const browser = await chromium.launch()
    try {
      const page = await newEnglishPage(browser)
      page.setDefaultTimeout(8000)
      await page.goto(scaffold.authenticatedUrl)
      const settings = page.getByRole('dialog', { name: 'Settings' })
      const choose = async () => {
        await openSettings(page, 'en')
        await settings.getByRole('button', { name: 'Agent presets' }).click()
        await settings.getByRole('button', { name: 'Choose a project' }).click()
        await page.getByRole('menuitem', { name: workspace.title }).click()
      }
      await choose()
      await settings.getByRole('button', { name: 'Use global default' }).click()
      await page.getByRole('menuitem', { name: 'Teamwork' }).click()
      await expect.poll(() => registry.getDefaultAgentPreset(workspace.id)).toBe('teamwork-coordinator')
      await settings.getByRole('button', { name: 'Team setup' }).click()
      const editor = page.getByRole('dialog', { name: /^Team setup/ })
      const limit = editor.getByRole('spinbutton', { name: 'Parallel assignments' })
      await limit.fill('2')
      expect(await editor.getByRole('checkbox').count()).toBe(14)
      const tester = editor.getByRole('checkbox', { name: 'QA tester' })
      await tester.focus()
      await page.keyboard.press('Space')
      expect(await tester.isChecked()).toBe(false)
      await editor.getByRole('button', { name: 'Save team' }).click()
      await editor.waitFor({ state: 'detached' })
      const saved = registry.getTeamSettings(workspace.id)!
      expect(saved.maxParallel).toBe(2)
      expect(saved.roles).toHaveLength(13)
      await page.reload()
      await choose()
      await settings.getByRole('button', { name: 'Teamwork', exact: true }).waitFor()
      await settings.getByRole('button', { name: 'Team setup' }).click()
      await expect.poll(() => limit.inputValue()).toBe('2')
      expect(await tester.isChecked()).toBe(false)
      await registry.setTeamSettings(workspace.id, saved.revision, { maxParallel: 1, roles: [] })
      await page.setViewportSize({ width: 390, height: 844 })
      await limit.fill('3')
      await editor.getByRole('button', { name: 'Save team' }).click()
      await editor.getByText(/Another editor changed the team/).waitFor()
      expect(await editor.evaluate(node => node.scrollWidth <= node.clientWidth && node.scrollHeight <= node.clientHeight)).toBe(true)
      expect(await limit.inputValue()).toBe('3')
      expect(registry.getTeamSettings(workspace.id)?.maxParallel).toBe(1)
      await editor.getByRole('button', { name: 'Reload project preset' }).click()
      await expect.poll(() => limit.inputValue()).toBe('1')
      await editor.getByRole('button', { name: 'Reset team' }).click()
      await editor.waitFor({ state: 'detached' })
      expect(registry.getTeamSettings(workspace.id)).toBeUndefined()
      const memory = settings.getByRole('button', { name: 'Project memory' })
      await memory.click()
      const notes = page.getByRole('dialog', { name: /^Project memory/ })
      await notes.getByRole('button', { name: 'Add note' }).click()
      const text = notes.getByRole('textbox', { name: 'Note' })
      const source = notes.getByRole('textbox', { name: 'Source' })
      const confirm = notes.getByRole('button', { name: 'Confirm note' })
      await text.fill('Use fixtures')
      await source.fill('password=example')
      await confirm.click()
      await notes.getByRole('alert').waitFor()
      expect(registry.getKnowledge(workspace.id)).toBeUndefined()
      await source.fill('ADR 12')
      await confirm.click()
      await notes.getByText('Use fixtures', { exact: true }).waitFor()
      await notes.getByRole('button', { name: 'Edit' }).click()
      await text.fill('Use local fixtures')
      await notes.getByRole('button', { name: 'Rule', exact: true }).click()
      await confirm.click()
      await notes.getByText('Use local fixtures', { exact: true }).waitFor()
      expect(await notes.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true)
      await notes.getByRole('button', { name: 'Close' }).first().click()
      const teamChat = settings.getByRole('button', { name: 'Open team chat' })
      await teamChat.press('Enter')
      await settings.waitFor({ state: 'hidden' })
      const id = await registry.reserveTeamChat(workspace.id)
      expect(workspace.sessionIds).toContain(id)
      const lead = scaffold.ctx.agents.get(id)!
      const context = async () => (await scaffold.ctx.systemPrompt.assemble({ agent: lead, scope: lead }))
        .contexts.find(item => item.name === 'teamwork:project-knowledge')?.text
      expect(await context()).toContain(JSON.stringify(registry.getKnowledge(workspace.id)!.entries))
      expect(await context()).toContain('Use local fixtures')
      await expect(scaffold.ctx.agentPresets.select(lead, 'standard')).rejects.toMatchObject({ code: 'agent-preset/locked' })
      const parallel = await Promise.all([scaffold.ctx.sessionController.openTeamChat(workspace.id),
        scaffold.ctx.sessionController.openTeamChat(workspace.id)])
      expect(parallel).toEqual([id, id])
      const trigger = page.locator('[data-subagent-action] button[aria-haspopup=dialog]')
      expect(await trigger.count()).toBe(0)
      await scaffold.ctx.agentTeams.createTask(lead, { subject: 'Retained intake', description: 'Check the same chat' })
      await page.locator('[data-team-strip]').waitFor()
      await page.reload()
      await choose()
      await memory.click()
      await notes.getByText('Use local fixtures', { exact: true }).waitFor()
      await notes.getByRole('button', { name: 'Delete', exact: true }).click()
      await notes.getByRole('button', { name: 'Confirm deletion' }).click()
      await expect.poll(() => registry.getKnowledge(workspace.id)?.entries).toEqual([])
      expect(await context()).toMatch(/\[\]$/)
      await notes.getByRole('button', { name: 'Close' }).first().click()
      await teamChat.click()
      await settings.waitFor({ state: 'hidden' })
      await page.locator('[data-team-strip] button[aria-expanded=false]').press('Enter')
      await page.getByText('Retained intake', { exact: true }).waitFor()
      await page.getByRole('button', { name: 'Task board', exact: true }).click()
      const panel = page.locator('[data-subagent-panel]')
      await panel.getByText('Retained intake', { exact: true }).waitFor()
      await compareOrRefreshGolden(join(import.meta.dirname, 'snapshots/agent-team-panel/blank-board.expected.md'),
        await captureStableAria(page, '[data-subagent-panel]', scaffold.workspaceCwd), webSnapshotMode())
      await panel.getByText('Retained intake', { exact: true }).click()
      await panel.getByText('Check the same chat', { exact: true }).waitFor()
      await page.keyboard.press('Escape')
      await panel.waitFor({ state: 'hidden' })
      expect(lead.session.ownEvents().some(event => event.type === 'turn/start')).toBe(false)
      expect(workspace.sessionIds.filter(key => key.startsWith('session-team-'))).toEqual([id])
    } finally { await browser.close() }
  } finally { await scaffold.close() }
})

it('isolates two coordinators under simultaneous first opens and preserves the reserved blank', async () => {
  const scaffold = await launchWebScaffold()
  try {
    const { workspaceRegistry, sessionController, agentTeams, agents } = scaffold.ctx
    const path = join(scaffold.workspaceCwd, 'second')
    await mkdir(path)
    const a = await workspaceRegistry.create(scaffold.workspaceCwd)
    const b = await workspaceRegistry.create(path)
    const [one, again, other] = await Promise.all([
      sessionController.openTeamChat(a.id), sessionController.openTeamChat(a.id), sessionController.openTeamChat(b.id),
    ])
    expect(one).toBe(again)
    expect(one).not.toBe(other)
    const separate = await sessionController.create({ sessionId: one, workspaceId: a.id, agentPreset: 'standard' })
    expect(separate.sessionId).not.toBe(one)
    expect(a.sessionIds).not.toContain(other)
    expect(b.sessionIds).not.toContain(one)
    const alpha = agents.get(one)!
    const beta = agents.get(other)!
    await agentTeams.createTask(alpha, { subject: 'Alpha', description: 'First project' })
    await agentTeams.createTask(beta, { subject: 'Beta', description: 'Second project' })
    expect(agentTeams.listTasks(alpha).map(task => task.subject)).toEqual(['Alpha'])
    expect(agentTeams.listTasks(beta).map(task => task.subject)).toEqual(['Beta'])
    await workspaceRegistry.archiveSession(one)
    await expect(sessionController.openTeamChat(a.id)).rejects.toMatchObject({ code: 'gateway/bad-request' })
    await workspaceRegistry.unarchiveSession(one)
    expect(await sessionController.openTeamChat(a.id)).toBe(one)
  } finally { await scaffold.close() }
})

it('reopens two project chats after Host teardown without starting work or losing a pause', async () => {
  const stateRoot = await realpath(await mkdtemp(join(tmpdir(), 'ocean-intake-')))
  try {
    const first = await launchWebScaffold({ stateRoot })
    const prepare = async (name: string, paused: boolean) => {
      const { workspaceRegistry, sessionController, agents, agentTeams } = first.ctx
      const path = join(stateRoot, name)
      await mkdir(path)
      const workspace = await workspaceRegistry.create(path)
      await workspaceRegistry.setTeamSettings(workspace.id, null, { maxParallel: paused ? 1 : 2, roles: [] })
      const id = await sessionController.openTeamChat(workspace.id)
      const lead = agents.get(id)!
      const task = await agentTeams.createTask(lead, { subject: name, description: 'Verify ' + name })
      await agentTeams.updateTask(lead, { action: 'claim', taskId: task.id, expectedRevision: task.revision })
      if (paused) await agentTeams.setPaused(lead, { paused: true })
      else lead.session.append('job/registered', {
        owner: id, kind: 'bash', jobId: JobId('bash-before-restart'), label: 'Unconfirmed execution', startedAt: 10,
      })
      await first.ctx.sessions.flush(lead.session)
      return { workspaceId: workspace.id, id, name, paused }
    }
    const projects = []
    try {
      projects.push(await prepare('alpha', true), await prepare('beta', false))
    } finally { await first.close() }
    const second = await launchWebScaffold({ stateRoot })
    try {
      const { sessionController, agents, agentTeams, workspaceRegistry } = second.ctx
      for (const { workspaceId, id, name, paused } of projects) {
        expect(workspaceRegistry.getTeamSettings(workspaceId)?.maxParallel).toBe(paused ? 1 : 2)
        expect(await sessionController.openTeamChat(workspaceId)).toBe(id)
        expect(agents.get(id)).toBeUndefined()
        const result = await sessionController.resolveAgent(id)
        if ('error' in result) throw result.error
        expect(agentTeams.isPaused(result.agent)).toBe(paused)
        expect(agentTeams.listTasks(result.agent)).toMatchObject([
          { subject: name, status: 'in_progress', ownerId: id, revision: 2 },
        ])
        const report = await agentTeams.getRecovery(result.agent)
        expect(report.paused).toBe(paused)
        expect(report.tasks).toMatchObject([{ revision: 2, phase: paused ? 'paused' : 'attention' }])
        expect(report.members).toEqual([{ id, phase: 'idle', activeJobs: 0, uncertainJobs: paused ? 0 : 1 }])
        expect(result.agent.session.ownEvents().some(event => event.type === 'turn/start')).toBe(false)
      }
    } finally { await second.close() }
  } finally { await rm(stateRoot, { recursive: true, force: true }) }
})
