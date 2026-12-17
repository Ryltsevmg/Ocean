import { describe, expect, it, vi } from 'vitest'
import type { ShortcutCommand } from '@ocean/ocean-client-shortcuts/client'
import type { SessionId } from '@ocean/ocean-session/types'
import { registerQueueHotkeys } from '../src/client/queue/hotkeys.ts'

const SID = 'queue-session' as SessionId

function mount(hasSession = true) {
  const commands: ShortcutCommand[] = []
  let disposed = 0
  const disposers: Array<() => void> = []
  const shortcuts = { register: (command: ShortcutCommand) => {
    commands.push(command)
    const dispose = () => { disposed += 1 }
    disposers.push(dispose)
    return dispose
  } }
  const steerOldest = vi.fn()
  const requestEdit = vi.fn()
  const dispose = registerQueueHotkeys(shortcuts, key => key, {
    mainSessionId: () => hasSession ? SID : undefined, steerOldest, requestEdit,
  })
  return { commands, disposers, disposed: () => disposed, steerOldest, requestEdit, dispose }
}

function resolve(command: ShortcutCommand | undefined): { status: string; run?: () => void } {
  if (command === undefined) throw new Error('missing queue command')
  return command.resolve({ region: 'page', modal: null, target: null })
}

describe('queue hotkeys', () => {
  it('registers both commands and runs their bound actions', () => {
    const h = mount()
    expect(h.commands.map(command => command.id)).toEqual(['queue.steerOldest', 'queue.editLast'])
    expect(h.commands.map(command => command.label())).toEqual(['queue.steerOldest', 'queue.editLast'])
    const steer = resolve(h.commands[0])
    expect(steer.status).toBe('handled')
    steer.run?.()
    expect(h.steerOldest).toHaveBeenCalledWith(SID)
    const edit = resolve(h.commands[1])
    expect(edit.status).toBe('handled')
    edit.run?.()
    edit.run?.()
    expect(h.requestEdit).toHaveBeenNthCalledWith(1, { sessionId: SID, seq: 1 })
    expect(h.requestEdit).toHaveBeenNthCalledWith(2, { sessionId: SID, seq: 2 })
    h.dispose()
    expect(h.disposers).toHaveLength(2)
    expect(h.disposed()).toBe(2)
  })

  it('passes without a main Session', () => {
    const h = mount(false)
    expect(resolve(h.commands[0]).status).toBe('pass')
    expect(resolve(h.commands[1]).status).toBe('pass')
    h.dispose()
  })
})
