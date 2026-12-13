/** A saved catalog route must reach the configured server when explicitly checked. */
import { once } from 'node:events'
import { createServer } from 'node:http'
import { chromium } from 'playwright'
import { expect, it, vi } from 'vitest'
import { credentialRef } from '@ocean/ocean-credentials'
import { launchWebScaffold, webSnapshotMode } from './scaffold.ts'
import { openSettings } from './support.ts'

it.skipIf(webSnapshotMode() === 'record')('checks saved Z.ai credentials without generating a completion', async () => {
  const calls: string[] = []
  const server = createServer((request, response) => {
    calls.push([request.method, request.url].join(' '))
    const expected = calls.length === 4 ? 'Bearer fixture-work-key' : 'Bearer fixture-saved-key'
    const allowed = request.headers.authorization === expected && calls.length !== 2
    response.writeHead(allowed ? 200 : 401, { 'content-type': 'application/json' })
    response.end(JSON.stringify(allowed ? { data: [{ id: 'glm-5.4' }, { id: 'glm-next', context_length: 80000 }] } : {}))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const address = server.address()
    if (address === null || typeof address === 'string') throw new Error('Missing test endpoint')
    const scaffold = await launchWebScaffold({ deepSeekMissingCredential: true })
    try {
      await scaffold.ctx.settings.mutate('llm-pi-ai', [{
        op: 'set', path: ['providers', 'zai'], value: {
          apiKeyEnv: 'ZAI_API_KEY', baseURL: 'http://127.0.0.1:' + String(address.port) + '/v1',
          models: [{ id: 'glm-5.4' }],
        },
      }])
      await scaffold.ctx.credentials.set(credentialRef('ZAI_API_KEY'), 'fixture-saved-key')
      const browser = await chromium.launch()
      try {
        const page = await browser.newPage({ locale: 'en-US' })
        page.setDefaultTimeout(10000)
        await page.goto(scaffold.authenticatedUrl)
        await openSettings(page, 'en')
        await page.getByRole('button', { name: 'Models', exact: true }).click()
        const check = page.getByRole('button', { name: 'Check zai connection' })
        await check.click()
        await page.getByText('Model list accessible').waitFor()
        await page.emulateMedia({ colorScheme: 'dark' })
        await page.setViewportSize({ width: 390, height: 844 })
        await check.click()
        await page.getByText('Access denied').waitFor()
        await page.setViewportSize({ width: 1280, height: 880 })
        await page.getByRole('button', { name: 'Edit zai' }).click()
        await page.getByText('Customized settings', { exact: true }).click()
        await page.getByRole('button', { name: 'Fetch available models' }).click()
        const candidate = page.getByRole('checkbox', { name: 'glm-next', exact: true })
        await candidate.waitFor()
        expect(await candidate.isChecked()).toBe(false)
        await candidate.check()
        await page.getByRole('button', { name: 'Update list', exact: true }).click()
        await page.getByRole('button', { name: 'Apply', exact: true }).click()
        await check.waitFor()
        expect((await scaffold.ctx.llm.listModels('zai')).map(model => model.id)).toEqual(['glm-5.4', 'glm-next'])
        const edit = page.getByRole('button', { name: 'Edit zai' })
        const account = page.getByRole('combobox', { name: 'Account', exact: true })
        const apply = page.getByRole('button', { name: 'Apply', exact: true })
        await edit.click()
        await account.selectOption({ label: 'Add API key account' })
        await page.getByLabel('Account name', { exact: true }).fill('Work')
        await page.getByLabel('API key', { exact: true }).fill('fixture-work-key')
        await apply.click()
        await page.getByText('Work', { exact: true }).waitFor()
        await check.click()
        await page.getByText('Model list accessible').waitFor()
        await edit.click()
        await account.selectOption({ label: 'Primary' })
        await apply.click()
        await check.click()
        await page.getByText('Model list accessible').waitFor()
        expect(calls).toEqual(Array.from({ length: 5 }, () => 'GET /v1/models'))
      } finally {
        await browser.close()
      }
    } finally {
      await scaffold.close()
    }
  } finally {
    server.close()
  }
})

it.skipIf(webSnapshotMode() === 'record')('carries a provider prompt and answer over the OAuth stream', async () => {
  const scaffold = await launchWebScaffold({})
  try {
    let answer: string | undefined
    const login = vi.spyOn(scaffold.ctx.authorization, 'begin').mockImplementation(async ({ interaction }) => {
      interaction.notify({ message: 'Visit provider', url: 'https://example.invalid/login' })
      answer = await interaction.prompt({ kind: 'secret', message: 'Verification code' })
      return { status: 'authorized' }
    })
    const browser = await chromium.launch()
    try {
      const page = await browser.newPage({ locale: 'en-US', colorScheme: 'dark' })
      page.setDefaultTimeout(10000)
      await page.goto(scaffold.authenticatedUrl)
      await openSettings(page, 'en')
      await page.getByRole('button', { name: 'Models', exact: true }).click()
      await page.getByRole('button', { name: 'Add model provider' }).click()
      await page.getByRole('combobox', { name: 'Provider', exact: true }).selectOption('openai-codex')
      await page.getByRole('button', { name: 'Sign in with ChatGPT' }).click()
      await page.getByLabel('Verification code').fill('sample')
      await page.getByRole('button', { name: 'Continue', exact: true }).click()
      await page.getByText('Signed in via OAuth').waitFor()
      await page.getByText('Access through a provider subscription').waitFor()
      expect(answer).toBe('sample')
      expect(login).toHaveBeenCalledTimes(1)
    } finally {
      login.mockRestore()
      await browser.close()
    }
  } finally {
    await scaffold.close()
  }
})

it.skipIf(webSnapshotMode() === 'record')('shows OpenRouter key credits only on request', async () => {
  const scaffold = await launchWebScaffold({ deepSeekMissingCredential: true })
  const realFetch = globalThis.fetch
  const calls: string[] = []
  const endpoint = 'https://openrouter.ai/api/v1/key'
  const wrapped = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = input instanceof Request ? input.url : String(input)
    if (!url.startsWith('https://openrouter.ai/')) return realFetch(input, init)
    calls.push(url)
    return Response.json(url === endpoint ? { data: { limit_remaining: 3.125 } } : { data: [{ id: 'openai/gpt-4o' }] })
  })
  try {
    await scaffold.ctx.settings.mutate('llm-pi-ai', [{
      op: 'set', path: ['providers', 'openrouter'], value: {
        apiKeyEnv: 'OPENROUTER_API_KEY', models: [{ id: 'openai/gpt-4o' }],
      },
    }])
    await scaffold.ctx.credentials.set(credentialRef('OPENROUTER_API_KEY'), 'fixture-saved-key')
    const browser = await chromium.launch()
    try {
      const page = await browser.newPage({ locale: 'en-US' })
      page.setDefaultTimeout(10000)
      await page.goto(scaffold.authenticatedUrl)
      await openSettings(page, 'en')
      await page.getByRole('button', { name: 'Models', exact: true }).click()
      await page.getByRole('button', { name: 'Edit openrouter', exact: true }).click()
      const check = page.getByRole('button', { name: 'Check key limit' })
      await check.waitFor()
      expect(calls).not.toContain(endpoint)
      await check.click()
      await page.getByText('Key limit remaining · 3.125 credits').waitFor()
      expect(calls.filter(url => url === endpoint)).toHaveLength(1)
    } finally {
      await browser.close()
    }
  } finally {
    wrapped.mockRestore()
    await scaffold.close()
  }
})

it.skipIf(webSnapshotMode() === 'record')('shows the saved Coding Plan quota and DeepSeek balance on demand', async () => {
  const scaffold = await launchWebScaffold({ deepSeekMissingCredential: true })
  const realFetch = globalThis.fetch
  const calls: string[] = []
  const wrapped = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = input instanceof Request ? input.url : String(input)
    if (url === 'https://api.z.ai/api/monitor/usage/quota/limit') {
      calls.push('quota')
      return Response.json({ success: true, data: { level: 'Pro', limits: [
        { type: 'CREDIT_LIMIT', unit: 3, number: 5, percentage: 46 },
      ] } })
    }
    if (url === 'https://api.deepseek.com/user/balance') {
      calls.push('balance')
      return Response.json({ is_available: true, balance_infos: [{ currency: 'USD', total_balance: '4.25' }] })
    }
    if (url.startsWith('https://api.z.ai/') || url.startsWith('https://api.deepseek.com/')) {
      return Response.json({ data: [{ id: 'glm-5.4' }] })
    }
    return realFetch(input, init)
  })
  try {
    await scaffold.ctx.settings.mutate('llm-pi-ai', [{
      op: 'set', path: ['providers', 'zai'], value: { apiKeyEnv: 'ZAI_API_KEY' },
    }])
    for (const ref of ['ZAI_API_KEY', 'DEEPSEEK_API_KEY']) await scaffold.ctx.credentials.set(credentialRef(ref), 'fixture')
    const browser = await chromium.launch()
    try {
      const page = await browser.newPage({ locale: 'en-US' })
      page.setDefaultTimeout(10000)
      await page.goto(scaffold.authenticatedUrl)
      await openSettings(page, 'en')
      const click = async (name: string) => page.getByRole('button', { name, exact: true }).click()
      await click('Models')
      await click('Edit zai')
      expect(calls).toEqual([])
      await click('Check usage')
      expect(await page.getByRole('progressbar', { name: '5h' }).getAttribute('value')).toBe('46')
      await click('Cancel')
      await click('Edit DeepSeek (deepseek-official)')
      await click('Check balance')
      await page.getByText('4.25 USD').waitFor()
      expect(calls).toEqual(['quota', 'balance'])
    } finally {
      await browser.close()
    }
  } finally {
    wrapped.mockRestore()
    await scaffold.close()
  }
})
