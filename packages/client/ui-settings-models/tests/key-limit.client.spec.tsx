// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { KeyLimit } from '../src/client/KeyLimit.tsx'
import { en } from '../src/client/locales.ts'

afterEach(cleanup)

it('checks credits only on demand and distinguishes zero, no cap and failure', async () => {
  const read = vi.fn<() => Promise<{ remaining: number | null } | undefined>>()
    .mockResolvedValueOnce({ remaining: 0 }).mockResolvedValueOnce({ remaining: null }).mockResolvedValueOnce(undefined)
  render(<KeyLimit provider="openrouter" read={read} disabled={false} t={key => en[key]} />)
  expect(read).not.toHaveBeenCalled()
  const check = screen.getByRole('button')
  fireEvent.click(check)
  expect(check.hasAttribute('disabled')).toBe(true)
  expect(await screen.findByText(en.keyLimitRemaining.replace('{credits}', '0'))).toBeTruthy()
  expect(read).toHaveBeenCalledWith('openrouter')
  fireEvent.click(check)
  expect(await screen.findByText(en.keyLimitNone)).toBeTruthy()
  fireEvent.click(check)
  expect(await screen.findByText(en.keyLimitFailed)).toBeTruthy()
  expect(screen.queryByText(en.keyLimitNone)).toBeNull()
})

it('shows the reported tier, reset period, spending cap and daily free quota', async () => {
  const read = async () => ({
    remaining: 3, limit: 10, reset: 'monthly' as const, usage: 27, isFreeTier: false,
    freeRequests: { remaining: 5, limit: 50 },
  })
  render(<KeyLimit provider="openrouter" read={read} disabled={false} t={key => en[key]} />)
  fireEvent.click(screen.getByRole('button'))
  const status = await screen.findByRole('status')
  expect(status.textContent).toContain('Key cap 10 · Resets monthly · Lifetime usage 27 · Paid tier')
  expect(status.textContent).toContain('Free requests left today 5/50')
})

it('separates plan usage and balances from uncapped keys', async () => {
  const read = async () => ({
    remaining: null, plan: 'Pro', windows: [{ label: '5h', usedPercent: 73, resetsAt: 2000000000000 }],
    balances: [{ currency: 'USD', amount: 0 }],
  })
  render(<KeyLimit provider="openai-codex" read={read} disabled={false} t={key => en[key]} />)
  fireEvent.click(screen.getByRole('button'))
  const status = await screen.findByRole('status')
  expect(status.textContent).toContain('Pro')
  expect(status.textContent).toContain('0 USD')
  expect(screen.getByRole('progressbar', { name: '5h' }).getAttribute('value')).toBe('73')
  expect(status.querySelector('time')?.dateTime).toBe(new Date(2000000000000).toISOString())
  expect(screen.queryByText(en.keyLimitNone)).toBeNull()
})
