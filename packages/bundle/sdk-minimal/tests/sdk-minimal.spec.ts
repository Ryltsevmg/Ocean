/** The standalone SDK-minimal bundle's complete declared Cordis tree. */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as yaml from 'js-yaml'
import { describe, expect, it } from 'vitest'
import { entryListSchema } from '@deepseek-ai/cordis-plugin-include'

function packageName(specifier: string): string {
  return specifier.startsWith('@') ? specifier.split('/').slice(0, 2).join('/') : specifier.split('/')[0]!
}

describe('ocean-sdk-minimal bundle', () => {
  it('declares one standalone allowlisted tree with every row dependency', () => {
    const root = fileURLToPath(new URL('..', import.meta.url))
    const manifest = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>
      ocean?: { bundle?: { patch?: string } }
    }
    expect(manifest.ocean?.bundle?.patch).toBe('./cordis.patch.yml')
    const patches = yaml.load(
      readFileSync(resolve(root, manifest.ocean!.bundle!.patch!), 'utf8'),
      { schema: entryListSchema },
    ) as Array<{ insert?: Array<{ id?: string; inject?: string[]; name?: string; config?: Record<string, unknown>; disabled?: unknown }> }>
    expect(patches).toHaveLength(1)
    const rows = patches[0]?.insert ?? []
    expect(rows.find(row => row.id === 'session-log-deepseek')?.disabled).toBe(true)
    expect(rows.map(row => [row.id, row.name])).toEqual([
      ['sdk-app-startup', '@ocean/ocean-sdk-app'],
      ['sdk-jsonrpc-server', '@ocean/ocean-sdk-jsonrpc-server'],
      ['deepseek-llm-api-extensions', '@ocean/ocean-deepseek-llm-api-extensions'],
      ['session-log-deepseek', '@ocean/ocean-session-log-deepseek'],
      ['plugin-package-inventory-deepseek', '@ocean/ocean-plugin-package-inventory-deepseek'],
      ['llm-deepseek', '@ocean/ocean-llm-deepseek-api-key'],
      ['sandbox', '@ocean/ocean-sandbox-local'],
      ['filesystem', '@ocean/ocean-fs-local'],
      ['attachment-local', '@ocean/ocean-attachment-local'],
      ['tool-fs', '@ocean/ocean-tool-fs'],
      ['working-directory', '@ocean/ocean-working-directory'],
      ['tool-working-directory', '@ocean/ocean-tool-working-directory'],
      ['session-projection', '@ocean/ocean-session-projection'],
      ['token-meter', '@ocean/ocean-token-meter'],
      ['compaction-basic', '@ocean/ocean-compaction-basic'],
      ['image-offload', '@ocean/ocean-compaction-image-offload'],
      ['sandbox-policy', '@ocean/ocean-sandbox-policy'],
      ['subprocess', '@ocean/ocean-subprocess-local'],
      ['pty', '@ocean/ocean-terminal'],
      ['terminal-bash', '@ocean/ocean-terminal-bash'],
      ['terminal-pwsh', '@ocean/ocean-terminal-bash'],
      ['timer', '@deepseek-ai/cordis-plugin-timer'],
      ['llm', '@ocean/ocean-llm'],
      ['session', '@ocean/ocean-session'],
      ['session-title', '@ocean/ocean-session-title'],
      ['system-prompt', '@ocean/ocean-system-prompt'],
      ['tools', '@ocean/ocean-tools'],
      ['tool-executor-native', '@ocean/ocean-tool-executor-native'],
      ['mcp-resources', '@ocean/ocean-mcp-resources'],
      ['agent', '@ocean/ocean-agent'],
      ['llm-retry', '@ocean/ocean-llm-retry'],
      ['jobs', '@ocean/ocean-jobs-local'],
      ['agent-loop', '@ocean/ocean-agent-loop'],
      ['persistent-bash', '@ocean/ocean-tool-bash-persistent'],
      ['persistent-pwsh', '@ocean/ocean-tool-pwsh-persistent'],
      ['sessions', '@ocean/ocean-session-persistence-jsonl'],
      ['session-checkpoint-policy', '@ocean/ocean-session-checkpoint-policy'],
    ])
    expect(rows.find(row => row.id === 'sdk-app-startup')?.config).toEqual({ profile: 'sdk-minimal' })
    expect(rows.find(row => row.id === 'sdk-jsonrpc-server')).toMatchObject({
      inject: ['sdkAppStartup', 'loader'],
      config: { maxTokensAsSuccess: false },
    })
    expect(rows.find(row => row.id === 'llm-deepseek')?.config).toEqual({
      apiKeyEnv: 'DEEPSEEK_API_KEY',
      defaultContextWindow: { __jsExpr: 'Number(process.env.OCEAN_CONTEXT_WINDOW ?? 1000000)' },
      streamIdleTimeoutMs: 172800000,
    })
    expect(rows.find(row => row.id === 'system-prompt')?.config).toEqual({
      includeHarnessIdentity: false,
      includeRuntimeContext: false,
      personaPrefix: { __jsExpr: "process.env.OCEAN_SYSTEM_PROMPT ?? 'You are a helpful software engineer assistant.'" },
    })
    expect(rows.find(row => row.id === 'agent-loop')?.config).toEqual({ agents: [] })
    expect(rows.find(row => row.id === 'tool-fs')?.config).toEqual({ read: false, readImage: true, write: false, edit: false })
    expect(rows.find(row => row.id === 'compaction-basic')?.config).toBeUndefined()
    expect(rows.find(row => row.id === 'terminal-bash')).toMatchObject({
      disabled: { __jsExpr: "process.platform === 'win32'" },
    })
    expect(rows.find(row => row.id === 'terminal-pwsh')).toMatchObject({
      disabled: { __jsExpr: "process.platform !== 'win32'" },
      config: { shellDialect: 'pwsh', timeoutMs: 300000 },
    })
    expect(Object.keys(manifest.dependencies ?? {}).sort()).toEqual(
      [...new Set(rows.map(row => row.name).filter((name): name is string => name !== undefined).map(packageName))].sort(),
    )
  })
})
