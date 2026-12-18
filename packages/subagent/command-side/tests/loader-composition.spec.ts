/** `/side` discovered and executed through the real Loader and command plane. */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Loader, { type ModuleLoaderV2 } from '@deepseek-ai/cordis-plugin-loader'
import Include from '@deepseek-ai/cordis-plugin-include'
import { unsupportedInbox, unsupportedModel } from '@ocean/ocean-agent-loop-testkit'
import type { Agent } from '@ocean/ocean-agent'
import CommandRuntime from '@ocean/ocean-commands'
import { Session, SessionId } from '@ocean/ocean-session'
import * as commandSide from '../src/index.ts'

const SOURCE = SessionId('loader-side-source')
const CHILD = SessionId('loader-side-child')

let root: string | undefined
let context: Context | undefined

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
  if (root !== undefined) await rm(root, { recursive: true, force: true })
  root = undefined
})

/** A registered-command Agent double: the command plane reads its Session and Context alone. */
function commandAgent(ctx: Context, session: Session): Agent {
  return {
    id: session.id, session, ctx, options: {}, status: 'idle',
    model: unsupportedModel(), inbox: unsupportedInbox(),
    send: () => {}, followup: () => {}, steer: () => {}, inject: () => {}, cancel: () => {},
    runMaintenance: task => task(new AbortController().signal), whenIdle: () => Promise.resolve(),
  }
}

/** Boot the two-row composition through the real Loader; the caller provides Host services afterwards. */
async function compose(): Promise<Context> {
  root = await mkdtemp(join(tmpdir(), 'ocean-command-side-loader-'))
  const configPath = join(root, 'cordis.yml')
  await writeFile(configPath, ["- name: '@ocean/ocean-commands'", "- name: '@ocean/ocean-command-side'", ''].join('\n'))

  const ctx = new Context()
  ctx.baseUrl = pathToFileURL(root).href + '/'
  await ctx.plugin(Loader)
  ctx.loader.builtins.include = Include
  const modules = new Map<string, unknown>([
    ['@ocean/ocean-commands', CommandRuntime],
    ['@ocean/ocean-command-side', commandSide],
  ])
  // Only the two composed rows resolve; every other member stays unused in this composition.
  const internal: ModuleLoaderV2 = {
    version: 'v2',
    loadCache: new Map(),
    async import(specifier: string) {
      if (!modules.has(specifier)) throw new Error(`unexpected Loader import: ${specifier}`)
      return modules.get(specifier)
    },
    register: vi.fn(),
    getOrCreateModuleJob: vi.fn(),
    resolveSync: vi.fn(),
    load: vi.fn(),
  }
  ctx.loader.internal = internal
  await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(configPath).href } })
  await ctx.loader.await()
  context = ctx
  return ctx
}

describe('command-side real Loader composition', () => {
  it('discovers /side and starts a side chat through the assembled command plane', async () => {
    const context = await compose()
    const controller = { fork: vi.fn(async () => ({ sessionId: CHILD })), prompt: vi.fn(async () => ({ accepted: true })) }
    context.provide('sessionController', controller)

    const agent = commandAgent(context, Session.create(SOURCE))
    const session = agent.session
    expect(context.commands.list(agent)).toEqual([expect.objectContaining({
      definitionId: '@ocean/ocean-command-side', name: 'side', description: 'Start a side chat from this conversation',
    })])

    const execution = await context.commands.execute(agent, '/side why is the build red?', [], new AbortController().signal)
    if (execution === undefined) throw new Error('Loader composition did not resolve /side')
    const text = `Side chat started: ${CHILD}`
    expect(execution.result).toEqual({ kind: 'success', text, createdSessionId: CHILD })
    expect(session.snapshotEvents()[1]?.data).toEqual({ commandId: execution.commandId, kind: 'success', text })
    expect(controller.fork).toHaveBeenCalledExactlyOnceWith({ sessionId: SOURCE, allowMigration: false, origin: 'side-chat' })
    expect(controller.prompt).toHaveBeenCalledWith(expect.objectContaining({ sessionId: CHILD, mode: 'queue' }), expect.any(AbortSignal))
    // The question reaches the child alone: the source log carries the command lifecycle without the input.
    expect(session.snapshotEvents().map(event => event.type)).toEqual(['command/run', 'command/done'])

    controller.prompt.mockRejectedValueOnce(new Error('queue failed'))
    const failed = await context.commands.execute(agent, '/side why?', [], new AbortController().signal)
    expect(failed?.result).toEqual({ kind: 'error', text: 'Could not start the side chat: queue failed' })
    // A failure that is not an Error still reaches the composer as text.
    controller.prompt.mockRejectedValueOnce('plain refusal')
    const odd = await context.commands.execute(agent, '/side why?', [], new AbortController().signal)
    expect(odd?.result).toEqual({ kind: 'error', text: 'Could not start the side chat: plain refusal' })

    const usage = await context.commands.execute(agent, '/side   ', [], new AbortController().signal)
    expect(usage?.result).toEqual({ kind: 'error', text: 'Usage: /side <question>' })
  })

  it('refuses the command on a Host without an interactive session controller', async () => {
    const context = await compose()
    const agent = commandAgent(context, Session.create(SOURCE))
    const refused = await context.commands.execute(agent, '/side why?', [], new AbortController().signal)
    expect(refused?.result).toEqual({ kind: 'error', text: 'Side chats require an interactive Host.' })
  })
})
