// @vitest-environment jsdom
/** The General Settings row that selects this device's thread notification mode. */
import type { ComponentProps } from 'react'
import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSnapshotStore } from '@ocean/ocean-client-store'
import { makeTranslate } from '@ocean/ocean-client-test-runtime'
import { ThreadNotificationsRow } from '../src/client/ThreadNotificationsRow.tsx'
import { THREAD_NOTIFICATION_MODES, type ThreadNotificationMode } from '../src/client/thread-notifications.ts'
import { en } from '../src/client/locales.ts'

afterEach(cleanup)

describe('ThreadNotificationsRow', () => {
  it('lists every notification mode under the current one and writes a new choice', () => {
    const mode = createSnapshotStore<ThreadNotificationMode>('both')
    const setMode = vi.fn()
    const t = makeTranslate(en)
    const view = render(<ThreadNotificationsRow {...({
      useMode: (select: (value: ThreadNotificationMode) => ThreadNotificationMode) => select(mode.getSnapshot()),
      setMode, t,
    } as ComponentProps<typeof ThreadNotificationsRow>)} />)
    expect(view.getByText(en['notifications.description'])).toBeTruthy()
    const select = view.getByRole('combobox', { name: en['notifications.title'] }) as HTMLSelectElement
    expect([...select.options].map(option => [option.value, option.textContent]))
      .toEqual(THREAD_NOTIFICATION_MODES.map(option => [option, t(`notifications.mode.${option}`)]))
    expect(select.value).toBe('both')
    fireEvent.change(select, { target: { value: 'sound' } })
    expect(setMode).toHaveBeenCalledExactlyOnceWith('sound')
  })
})
