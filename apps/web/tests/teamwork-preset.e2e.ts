/** Built-in coordinator, specialist permissions and mode persistence in the shipped Web tree. */
import { chromium } from 'playwright'
import { expect, it } from 'vitest'
import { TeamId } from '@ocean/ocean-agent-team'
import { ToolCallId } from '@ocean/ocean-llm'
import { SessionId } from '@ocean/ocean-session'
import { launchWebScaffold } from './scaffold.ts'
import { connectFreshWorkspace, newEnglishPage } from './support.ts'

const coordinator = 'teamwork-coordinator'

it('offers one coordinator, initializes a blank board once and isolates specialist tools', async () => {
  const scaffold = await launchWebScaffold()
  try {
    const { ctx } = scaffold
    const presets = (await ctx.agentPresets.list()).filter(preset => preset.id.startsWith('teamwork-'))
    expect(presets.filter(preset => preset.broken)).toEqual([])
    expect(presets.filter(preset => !preset.hidden).map(preset => preset.id)).toEqual([coordinator])
    expect(presets.filter(preset => preset.hidden)).toHaveLength(14)
    const create = (agentPreset: string) => ctx.agents.create({
      sessionId: SessionId('test-' + agentPreset),
      meta: { cwd: scaffold.workspaceCwd, agentPreset },
      setup: agentCtx => ctx.agentPresets.mount(agentCtx, agentPreset).then(() => undefined),
      agentOptions: ctx.agentDefaultModel.currentSelection(),
    })
    for (const id of ['standard', coordinator, 'teamwork-analyst', 'teamwork-engineer', 'teamwork-qa', 'teamwork-code-reviewer']) {
      const handle = await create(id)
      try {
        const { agent } = handle
        const available = async () => {
          const tools = await ctx.tools.resolve({
            agent, modelSelection: ctx.agentDefaultModel.currentSelection(), signal: new AbortController().signal,
          })
          try {
            if (id === coordinator) {
              const prompt = await ctx.systemPrompt.assemble({ agent, scope: agent, toolSet: tools })
              const discovery = prompt.contexts.find(entry => entry.name === 'tool-discovery')?.text
              expect(discovery).toContain('teamwork_spawn')
              expect(discovery).not.toContain('plugin_manager')
            }
            return ctx.tools.schemas(agent, tools).map(tool => tool.name).sort()
          } finally {
            tools.dispose()
          }
        }
        expect(await available()).not.toContain('team_task_commit')
        if (id === 'standard') {
          expect(ctx.agentTeams.isEnabled(agent)).toBe(false)
          await ctx.agentPresets.select(agent, coordinator)
          expect(ctx.agentTeams.isEnabled(agent)).toBe(true)
          await ctx.agentTeams.setEnabled(agent, false)
          await ctx.agentPresets.select(agent, 'standard')
          await ctx.agentPresets.select(agent, coordinator)
          expect(ctx.agentTeams.isEnabled(agent)).toBe(false)
          expect(agent.session.ownEvents().filter(event => event.type === 'team/mode')).toHaveLength(2)
        } else if (id === coordinator) {
          expect(ctx.agentTeams.isEnabled(agent)).toBe(true)
          expect(ctx.tools.schemas(agent).map(tool => tool.name)).toContain('teamwork_spawn')
        } else {
          await ctx.agentTeams.setEnabled(agent, true)
          const allowed = ['cua_run_code', 'team_task_list', 'team_task_get', 'team_draft_get', 'team_draft_submit', 'team_draft_review']
          if (id !== 'teamwork-analyst') allowed.push(process.platform === 'win32' ? 'pwsh' : 'bash')
          expect(await available()).toEqual(allowed.sort())
          const task = await ctx.agentTeams.createTask(agent, { subject: 'Edit', description: 'Fix', writeScopes: ['src'] })
          const assigned = await ctx.agentTeams.updateTask(agent, { taskId: task.id, expectedRevision: task.revision, action: 'claim' })
          expect(await available()).toEqual(allowed)
          agent.session.append('team/worktree', {
            version: 1, teamId: TeamId(agent.id),
            worktree: {
              taskId: task.id, taskRevision: assigned.revision, ownerId: agent.id,
              repository: scaffold.workspaceCwd, path: scaffold.workspaceCwd,
              baseSha: 'a'.repeat(40), headSha: 'a'.repeat(40), branch: 'codex/team-' + 'b'.repeat(32),
            },
          })
          if (id === 'teamwork-engineer') allowed.push('team_task_commit')
          expect(await available()).toEqual(allowed.sort())
        }
      } finally {
        await handle.dispose()
      }
    }
    const browser = await chromium.launch()
    try {
      const page = await newEnglishPage(browser)
      await page.goto(scaffold.authenticatedUrl)
      await page.getByRole('button', { name: 'Standard mode', exact: true }).click()
      await page.getByRole('menuitem', { name: /Teamwork/ }).click()
      await page.getByRole('button', { name: 'Teamwork', exact: true }).waitFor()
      await connectFreshWorkspace(page, scaffold.workspaceCwd)
      const lead = ctx.agents.list()[0]!
      // Selecting the preset in the composer reaches the lead Session asynchronously on a slower Host.
      await expect.poll(() => ctx.agentPresets.composedPreset(lead.ctx)).toBe(coordinator)
      expect(ctx.agentTeams.isEnabled(lead)).toBe(true)
      const workspace = ctx.workspaceRegistry.list().find(candidate => candidate.sessionIds.includes(lead.id))!
      await ctx.workspaceRegistry.setTeamSettings(workspace.id, null, {
        roles: [{ preset: 'teamwork-analyst' }], maxParallel: 1,
      })
      const call = async (name: string, args: Record<string, string>) => {
        const batch = await ctx.tools.execute({
          agent: lead, signal: new AbortController().signal,
          calls: [{ type: 'tool-call', id: ToolCallId(name), name, arguments: JSON.stringify(args) }],
        })
        return batch.results[0]!.result
      }
      const roster = await call('list_agent_presets', {})
      expect(roster.isError).toBe(false)
      expect(JSON.stringify(roster.content)).toContain('teamwork-analyst')
      expect(JSON.stringify(roster.content)).not.toContain('teamwork-reviewer')
      const denied = await call('teamwork_spawn', {
        name: 'review', agent_preset: 'teamwork-reviewer', description: 'Check the quote', prompt: 'Review the comparison',
      })
      expect(denied.isError).toBe(true)
      expect(JSON.stringify(denied.content)).toContain('enabled for this project')
      expect(ctx.agents.list()).toHaveLength(1)
      const task = await ctx.agentTeams.createTask(lead, {
        subject: 'Compare supplier offers', description: 'Include delivery for forty units',
      })
      const strip = page.locator('[data-team-strip]')
      const summary = strip.locator('button[aria-expanded]')
      await summary.focus()
      await page.keyboard.press('Enter')
      await strip.getByText(task.subject).waitFor()
      for (const width of [1440, 390]) {
        if (width === 390) await page.getByRole('button', { name: 'Collapse sidebar', exact: true }).click()
        await page.setViewportSize({ width, height: 900 })
        await expect.poll(() => strip.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
        await summary.click({ trial: true })
        if (process.env.OCEAN_VISUAL_QA) await page.screenshot({ path: `.artifacts/teamwork-${width}.png`, animations: 'disabled' })
      }
      const pause = strip.locator('[data-team-pause-toggle]')
      await pause.click()
      await strip.locator('[data-team-paused]').waitFor()
      await ctx.agentTeams.updateTask(lead, { taskId: task.id, action: 'delete', expectedRevision: task.revision })
      await expect.poll(() => summary.isDisabled()).toBe(true)
      await pause.click()
      await strip.locator('[data-team-paused]').waitFor({ state: 'hidden' })
      await strip.getByRole('button', { name: 'Add assignment' }).press('Enter')
      const dialog = page.getByRole('dialog', { name: 'Add assignment' })
      await dialog.getByLabel('Goal').fill('Check transport')
      await dialog.getByLabel('Acceptance criteria').fill('Compare delivery at forty units')
      await dialog.getByRole('combobox').selectOption('high')
      expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
      await dialog.getByRole('button', { name: 'Add to queue' }).press('Enter')
      await dialog.waitFor({ state: 'hidden' })
      const priority = strip.getByRole('combobox', { name: /Check transport/u })
      await expect.poll(() => priority.inputValue()).toBe('high')
      await priority.selectOption('low')
      await expect.poll(() => ctx.agentTeams.listTasks(lead)[0]?.priority).toBe('low')
      expect(ctx.agentTeams.listTasks(lead)).toMatchObject([{ subject: 'Check transport', status: 'pending', revision: 2 }])
    } finally {
      await browser.close()
    }
  } finally {
    await scaffold.close()
  }
})
