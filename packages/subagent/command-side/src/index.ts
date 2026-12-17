/** Start a forked side chat from the current Session with `/side <question>`. */
import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { CommandInvocation, CommandResult } from '@ocean/ocean-commands'
import type { SessionId } from '@ocean/ocean-session'
import type { Branded } from '@ocean/ocean-brand'

/** Stable Loader identity. */
export const name = 'command-side'

/** The command registry this plugin adds `/side` to. */
export const inject = ['commands']

type SideRequestId = Branded<'session-request-id'>

interface SideController {
  fork(request: { sessionId: SessionId; allowMigration?: boolean; origin?: 'side-chat' }): Promise<{ sessionId: SessionId }>
  prompt(request: {
    requestId: SideRequestId
    sessionId: SessionId
    mode: 'queue' | 'steer'
    content: readonly { type: 'text'; text: string }[]
  }, signal?: AbortSignal): Promise<unknown>
}

/**
 * Fork a source Session and deliver one question as its first user message.
 * @param controller - Host Session controller.
 * @param source - Session the side chat forks from.
 * @param question - non-empty question.
 * @param signal - command lifetime.
 * @returns the child Session identity.
 */
export async function startSideChat(
  controller: SideController, source: SessionId, question: string, signal: AbortSignal,
): Promise<SessionId> {
  // The child records its source, so the source can list it and the archive gate can follow it.
  const child = await controller.fork({ sessionId: source, allowMigration: false, origin: 'side-chat' })
  signal.throwIfAborted()
  await controller.prompt({
    requestId: randomUUID() as SideRequestId,
    sessionId: child.sessionId,
    mode: 'queue',
    content: [{ type: 'text', text: question }],
  }, signal)
  return child.sessionId
}

function execute(invocation: CommandInvocation): Promise<CommandResult> {
  const question = invocation.rawInput.trim()
  if (question === '') return Promise.resolve({ kind: 'error', text: 'Usage: /side <question>' })
  const controller = invocation.agent.ctx.get('sessionController') as SideController | undefined
  if (controller === undefined) return Promise.resolve({ kind: 'error', text: 'Side chats require an interactive Host.' })
  return startSideChat(controller, invocation.agent.session.id, question, invocation.signal)
    .then(child => ({ kind: 'success' as const, text: `Side chat started: ${child}` }))
    .catch((error: unknown) => ({ kind: 'error' as const, text: `Could not start the side chat: ${error instanceof Error ? error.message : String(error)}` }))
}

/**
 * Register `/side` for every composed command adapter.
 * @param ctx - Host context carrying the command registry.
 */
export function apply(ctx: Context): void {
  ctx.commands.register({
    name: 'side',
    description: 'Start a side chat from this conversation',
    input: { hint: '<question>' },
    recordInput: false,
    handler: execute,
  })
}
