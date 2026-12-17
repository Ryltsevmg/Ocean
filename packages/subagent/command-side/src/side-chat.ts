/** Fork a source Session and deliver one question as the side chat's first user message. */
import { randomUUID } from 'node:crypto'
import type { SessionId } from '@ocean/ocean-session'
import type { Branded } from '@ocean/ocean-brand'

type SideRequestId = Branded<'session-request-id'>

/** The Host Session controller surface `/side` drives: fork, then prompt. */
export interface SideController {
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
