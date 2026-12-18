// @vitest-environment jsdom
/** The General Settings row that clears the browser's cached reviews. */
import type { ComponentProps } from 'react'
import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeTranslate } from '@ocean/ocean-client-test-runtime'
import { ClearCacheRow } from '../src/client/ClearCacheRow.tsx'
import { en } from '../src/client/locales.ts'

afterEach(cleanup)

describe('ClearCacheRow', () => {
  it('clears the cached reviews on request and confirms', () => {
    const clear = vi.fn()
    const view = render(<ClearCacheRow {...({ clear, t: makeTranslate(en) } as ComponentProps<typeof ClearCacheRow>)} />)
    expect(view.queryByRole('status')).toBeNull()
    expect(view.getByText(en['review.clearCacheDescription'])).toBeTruthy()
    fireEvent.click(view.getByRole('button', { name: en['review.clearCache'] }))
    expect(clear).toHaveBeenCalledOnce()
    expect(view.getByRole('status').textContent).toBe(en['review.cacheCleared'])
  })
})
