/** Selected text carried into a newly opened side chat's composer. */
import type { SessionId } from '@ocean/ocean-session/types'

const pending = new Map<SessionId, string>()

/**
 * Remember a quote until its side chat tab mounts.
 * @param sessionId - child Session that will receive it.
 * @param quote - selected text.
 */
export function setPendingQuote(sessionId: SessionId, quote: string): void {
  pending.set(sessionId, quote)
}

/**
 * Take and forget one pending quote.
 * @param sessionId - child Session.
 * @returns the quote, or undefined when none was selected.
 */
export function takePendingQuote(sessionId: SessionId): string | undefined {
  const quote = pending.get(sessionId)
  pending.delete(sessionId)
  return quote
}
