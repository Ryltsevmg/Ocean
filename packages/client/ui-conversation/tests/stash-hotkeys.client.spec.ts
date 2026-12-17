import { describe, expect, it, vi } from 'vitest'
import type { ShortcutCommand } from '@ocean/ocean-client-shortcuts/client'
import { SessionId } from '@ocean/ocean-session/types'
import { registerStashHotkey } from '../src/client/stash-hotkeys.ts'

describe('stash hotkey', () => {
  it('stashes or restores the main Session draft', () => {
    let command: ShortcutCommand | undefined
    const toggle = vi.fn()
    const dispose = registerStashHotkey(
      { register: (candidate) => { command = candidate; return () => { command = undefined } } },
      key => key,
      () => SessionId('main'),
      toggle,
    )
    const binding = { code: 'KeyS', modifiers: ['primary'] }
    expect(command?.defaults).toStrictEqual({
      'desktop:macos': binding,
      'desktop:windows': binding,
      'desktop:linux': binding,
    })
    expect(command?.resolve({} as never)).toMatchObject({ status: 'handled' })
    const resolution = command?.resolve({} as never)
    if (resolution?.status === 'handled') resolution.run()
    expect(toggle).toHaveBeenCalledWith(SessionId('main'))
    dispose()
    expect(command).toBeUndefined()
  })

  it('passes when no Session is selected', () => {
    let command: ShortcutCommand | undefined
    registerStashHotkey({ register: (candidate) => { command = candidate; return () => {} } }, key => key, () => undefined, vi.fn())
    expect(command?.resolve({} as never)).toEqual({ status: 'pass' })
  })
})
