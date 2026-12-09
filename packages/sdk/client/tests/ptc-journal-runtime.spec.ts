import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, onTestFinished } from 'vitest'
import type { SessionEvent } from '@ocean/ocean-session'
import { DeepSeekHarness, type HarnessNotification } from '../src/index.ts'

const built = (path: string) => new URL(`../../../../${path}`, import.meta.url)
const bin = fileURLToPath(built('apps/cli/lib/bin.js'))
const runtime = built('packages/ptc-runtime/ptc-runtime-node/lib/index.js')
const executor = built('packages/core/tool-executor-ptc/lib/index.js')
const plugin = new URL('./fixtures/ptc-journal/plugin.mjs', import.meta.url)

// This lane must not silently substitute the CLI source launcher for the built program.
describe.skipIf(!existsSync(bin))('PTC journal failure through the built SDK runtime', () => {
  it.each([false, true])('returns the post policy unless the nested Session append fails (fault: %s)', async (fault) => {
    const root = await mkdtemp(join(tmpdir(), 'ocean-sdk-ptc-journal-'))
    const home = join(root, 'home'), oceanHome = join(root, 'ocean'), cwd = join(root, 'workspace')
    const sessionId = `sdk-ptc-${fault ? 'fault' : 'control'}`
    let close: (() => Promise<void>) | undefined
    const primary: unknown[] = []
    try {
      await Promise.all([home, oceanHome, cwd].map(dir => mkdir(dir)))
      const patch = join(root, 'runtime.patch.yml')
      await writeFile(patch, JSON.stringify([
        { id: 'llm-deepseek', disabled: true }, { id: 'llm-retry', disabled: true }, { id: 'tool-executor-native', disabled: true },
        { insert: [
          { id: 'ptc-runtime', name: runtime.href }, { id: 'tool-executor-ptc', name: executor.href },
          { id: 'sdk-ptc-journal-fixture', name: plugin.href, config: { sessionId, fault } },
        ] },
      ]))
      const env: NodeJS.ProcessEnv = { HOME: home, USERPROFILE: home, OCEAN_TELEMETRY_DISABLED: '1',
        PATH: [dirname(process.execPath), ...(process.platform === 'win32' ? [] : ['/usr/bin', '/bin'])].join(delimiter),
        TMPDIR: root, TEMP: root, TMP: root,
        ...process.platform === 'win32' && { SystemRoot: process.env.SystemRoot, ComSpec: process.env.ComSpec },
      }
      const harness = new DeepSeekHarness({ oceanBin: bin, profile: 'sdk-minimal', patches: [patch], oceanHome, processCwd: cwd, cwd,
        env, provider: 'ptc-fixture', model: 'local', initializeTimeoutMs: 60_000, requestTimeoutMs: 60_000 })
      close = () => harness.close()
      onTestFinished(close)
      const observed: HarnessNotification[] = []
      const result = await harness.session(sessionId).run('Run the fixture operation once.', { onNotification: (n) => { observed.push(n) } })
      expect(result.finalResponse).toBe('Fixture turn complete.')
      expect(result.finishReason).toBe('completed')
      const message = 'Outcome unknown. Check the affected state before retrying.'
      const content = fault ? [{ type: 'text', text: message }] : []
      const witness = (await readFile(join(cwd, 'journal-witness.jsonl'), 'utf8')).trimEnd().split('\n').map((line): unknown => JSON.parse(line))
      expect(witness).toEqual(['body', 'settle-attempt', 'post-block', { modelContent: content }])
      const callId = 'sdk-ptc-call'
      // Plugin events cross JSON-RPC without adding the plugin as an SDK client dependency.
      const ofType = (type: string) => result.events.filter(e => e.type === type)
      const started = ofType('tool/ptc-dispatch-start')
      expect(started).toHaveLength(1)
      expect(started[0]?.data).toMatchObject({ rootCallId: callId, name: 'fixture_leaf' })
      const settled = ofType('tool/ptc-dispatch')
      expect(settled).toHaveLength(fault ? 0 : 1)
      if (!fault) expect(settled[0]?.data).toMatchObject({ rootCallId: callId, name: 'fixture_leaf', isError: false })
      // Plugin events cross JSON-RPC with untyped data; narrow the field this assertion selects by.
      const toolResultOf = (event: SessionEvent): event is Extract<SessionEvent, { type: 'tool/result' }> => event.type === 'tool/result'
        && typeof event.data.message.toolCallId === 'string' && event.data.message.toolCallId === callId
      const events = result.events.filter(toolResultOf)
      expect(events).toHaveLength(1)
      const target = events[0]!
      // The message id is generated per run; pin its type and compare the rest of the envelope exactly.
      const messageId = target.data.message.id
      expect(typeof messageId).toBe('string')
      expect(target.data).toEqual({
        turn: 1,
        step: 1,
        message: { id: messageId, role: 'tool', source: { kind: 'tool', callId }, toolCallId: callId, isError: true, content },
        error: fault ? { name: 'HarnessError', code: 'PTC_DISPATCH_LOG_FAILED' } : { name: 'Fixture', code: 'PRIVATE_POST_POLICY' },
      })
      // The SDK may validate or copy event objects: match the wire event by its sequence, not reference identity.
      for (const notifications of [result.notifications, observed]) {
        const received = notifications.filter(n => n.method === 'session.event' && n.params.sessionId === sessionId)
          .map(n => n.params.event).filter(e => typeof e === 'object' && e !== null && 'seq' in e && e.seq === target.seq)
        expect(received).toEqual([target])
      }
      if (fault) expect(JSON.stringify(target)).not.toMatch(/PRIVATE_(?:LEAF_VALUE|APPEND_CAUSE|POST_POLICY)/u)
    } catch (error) {
      primary.push(error)
      throw error
    } finally {
      try { await close?.() } catch (error) {
        throw new AggregateError([...primary, error], `SDK shutdown was not confirmed; retained ${root}`)
      }
      try { await rm(root, { recursive: true, force: true }) } catch (error) {
        throw new AggregateError([...primary, error], `Could not remove SDK test directory ${root}`)
      }
    }
  }, 150_000)
})
