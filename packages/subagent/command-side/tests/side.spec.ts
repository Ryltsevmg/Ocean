import { describe, expect, it, vi } from 'vitest'
import type { SessionId } from '@ocean/ocean-session'
import { startSideChat } from '../src/side-chat.ts'

const SOURCE = 'source-session' as SessionId
const CHILD = 'child-session' as SessionId

describe('startSideChat', () => {
  it('forks the source and queues the question on the child', async () => {
    const controller = {
      fork: vi.fn(async () => ({ sessionId: CHILD })),
      prompt: vi.fn(async () => ({ accepted: true })),
    }
    await expect(startSideChat(controller, SOURCE, 'why?', new AbortController().signal)).resolves.toBe(CHILD)
    expect(controller.fork).toHaveBeenCalledExactlyOnceWith({ sessionId: SOURCE, allowMigration: false, origin: 'side-chat' })
    expect(controller.prompt).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: CHILD, mode: 'queue', content: [{ type: 'text', text: 'why?' }],
    }), expect.any(AbortSignal))
  })

  it('does not queue after the command was cancelled', async () => {
    const controller = {
      fork: vi.fn(async () => ({ sessionId: CHILD })),
      prompt: vi.fn(async () => ({ accepted: true })),
    }
    const aborted = new AbortController()
    aborted.abort()
    await expect(startSideChat(controller, SOURCE, 'why?', aborted.signal)).rejects.toThrow()
    expect(controller.prompt).not.toHaveBeenCalled()
  })
})
