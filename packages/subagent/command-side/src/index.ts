/** Start a forked side chat from the current Session with `/side <question>`. */
import type { Context } from '@deepseek-ai/cordis'
import { CommandDefinitionId, type CommandInvocation, type CommandResult } from '@ocean/ocean-commands'
import { startSideChat, type SideController } from './side-chat.ts'

/** Stable Loader identity. */
export const name = 'command-side'

/** The command registry this plugin adds `/side` to. */
export const inject = ['commands']

function execute(invocation: CommandInvocation): Promise<CommandResult> {
  const question = invocation.rawInput.trim()
  if (question === '') return Promise.resolve({ kind: 'error', text: 'Usage: /side <question>' })
  const controller = invocation.agent.ctx.get('sessionController') as SideController | undefined
  if (controller === undefined) return Promise.resolve({ kind: 'error', text: 'Side chats require an interactive Host.' })
  return startSideChat(controller, invocation.agent.session.id, question, invocation.signal)
    .then(child => ({ kind: 'success' as const, text: `Side chat started: ${child}`, createdSessionId: child }))
    .catch((error: unknown) => ({ kind: 'error' as const, text: `Could not start the side chat: ${error instanceof Error ? error.message : String(error)}` }))
}

/**
 * Register `/side` for every composed command adapter.
 * @param ctx - Host context carrying the command registry.
 */
export function apply(ctx: Context): void {
  ctx.commands.register({
    definitionId: CommandDefinitionId('@ocean/ocean-command-side'),
    name: 'side',
    description: 'Start a side chat from this conversation',
    input: { hint: '<question>' },
    recordInput: false,
    handler: execute,
  })
}
