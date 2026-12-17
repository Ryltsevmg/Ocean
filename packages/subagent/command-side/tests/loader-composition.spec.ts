/** `/side` discovered and executed through the real Loader and command plane. */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import Include from '@deepseek-ai/cordis-plugin-include'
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

describe('command-side real Loader composition', () => {
  it('discovers /side and starts a side chat through the assembled command plane', async () => {
    root = await mkdtemp(join(tmpdir(), 'ocean-command-side-loader-'))
    const configPath = join(root, 'cordis.yml')
    await writeFile(configPath, ["- name: '@ocean/ocean-commands'", "- name: '@ocean/ocean-command-side'", ''].join('\n'))

    context = new Context()
    context.baseUrl = pathToFileURL(root).href + '/'
    await context.plugin(Loader)
    context.loader.builtins.include = Include
    const modules = new Map<string, unknown>([
      ['@ocean/ocean-commands', CommandRuntime],
      ['@ocean/ocean-command-side', commandSide],
    ])
    context.loader.internal = {
      version: 'v2',
      async import(specifier: string) {
        if (!modules.has(specifier)) throw new Error(`unexpected Loader import: ${specifier}`)
        return modules.get(specifier)
      },
    } as unknown as NonNullable<typeof context.loader.internal>
    await context.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(configPath).href } })
    await context.loader.await()
    const controller = { fork: vi.fn(async () => ({ sessionId: CHILD })), prompt: vi.fn(async () => ({ accepted: true })) }
    context.provide('sessionController', controller)

    const session = Session.create(SOURCE)
    const agent = {
      session, status: 'idle', options: {}, ctx: context, reserveTurnAdmission: () => () => undefined,
    } as unknown as Agent
    expect(context.commands.list(agent)).toEqual([expect.objectContaining({
      definitionId: '@ocean/ocean-command-side', name: 'side', description: 'Start a side chat from this conversation',
    })])

    const execution = await context.commands.execute(agent, '/side why is the build red?', [], new AbortController().signal)
    if (execution === undefined) throw new Error('Loader composition did not resolve /side')
    expect(execution.result).toEqual({ kind: 'success', text: `Side chat started: ${CHILD}` })
    expect(controller.fork).toHaveBeenCalledExactlyOnceWith({ sessionId: SOURCE, allowMigration: false, origin: 'side-chat' })
    expect(controller.prompt).toHaveBeenCalledWith(expect.objectContaining({ sessionId: CHILD, mode: 'queue' }), expect.any(AbortSignal))
    // The question reaches the child alone: the source log carries the command lifecycle without the input.
    expect(session.snapshotEvents().map(event => event.type)).toEqual(['command/run', 'command/done'])

    const usage = await context.commands.execute(agent, '/side   ', [], new AbortController().signal)
    expect(usage?.result).toEqual({ kind: 'error', text: 'Usage: /side <question>' })
  })
})
