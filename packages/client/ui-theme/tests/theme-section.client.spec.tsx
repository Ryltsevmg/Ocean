// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { palettes } from '../src/client/palettes.ts'
import { createPalettePicker, ThemeSection } from '../src/client/ThemeSection.tsx'
import type { ThemeRuntime, ThemeTokenOverrides } from '../src/client/index.ts'

afterEach(() => {
  cleanup()
  localStorage.clear()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function fakeTheme() {
  const release = vi.fn()
  const overrideTokens = vi.fn((_name: string, _tokens: ThemeTokenOverrides) => release)
  return { theme: { overrideTokens } as Pick<ThemeRuntime, 'overrideTokens'> as ThemeRuntime, overrideTokens, release }
}

const COPY: Record<string, string> = { 'themes.default': 'Ocean' }
type Props = Parameters<typeof ThemeSection>[0]
const sectionProps = (picker: ReturnType<typeof createPalettePicker>) => ({
  picker,
  t: (key: string) => COPY[key] ?? key,
}) as Props

describe('createPalettePicker', () => {
  it('restores a stored built-in palette and applies its tokens', () => {
    localStorage.setItem('ocean-theme-picker.selection', palettes[0]!.id)
    const { theme, overrideTokens, release } = fakeTheme()
    const picker = createPalettePicker(theme)
    expect(picker.get()).toBe(palettes[0])
    expect(overrideTokens).toHaveBeenCalledExactlyOnceWith('ocean.palette', palettes[0]!.tokens)
    expect(release).not.toHaveBeenCalled()
  })

  it('ignores a stored palette that no longer exists and tolerates denied storage', () => {
    localStorage.setItem('ocean-theme-picker.selection', 'removed')
    const { theme, overrideTokens } = fakeTheme()
    expect(createPalettePicker(theme).get()).toBeUndefined()
    expect(overrideTokens).not.toHaveBeenCalled()

    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('denied') })
    expect(createPalettePicker(theme).get()).toBeUndefined()
  })

  it('switches palettes, ignores repeated selections, and clears back to the stock palette', () => {
    const { theme, overrideTokens, release } = fakeTheme()
    const picker = createPalettePicker(theme)
    const first = palettes[0]!
    const second = palettes[1]!
    picker.select(first)
    expect(picker.get()).toBe(first)
    expect(localStorage.getItem('ocean-theme-picker.selection')).toBe(first.id)
    picker.select(first)
    expect(overrideTokens).toHaveBeenCalledTimes(1)
    picker.select(second)
    expect(picker.get()).toBe(second)
    expect(localStorage.getItem('ocean-theme-picker.selection')).toBe(second.id)
    picker.select(undefined)
    expect(picker.get()).toBeUndefined()
    expect(release).toHaveBeenCalledOnce()
    expect(localStorage.getItem('ocean-theme-picker.selection')).toBe('none')
    picker.select(undefined)
    expect(release).toHaveBeenCalledOnce()
  })

  it('keeps the selection for the page when storage writes are denied', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('denied') })
    const { theme } = fakeTheme()
    const picker = createPalettePicker(theme)
    picker.select(palettes[0])
    expect(picker.get()).toBe(palettes[0])
  })
})

describe('ThemeSection', () => {
  it('renders the stock palette and alternatives, applies a choice, and clears it', () => {
    const { theme } = fakeTheme()
    const picker = createPalettePicker(theme)
    render(<ThemeSection {...sectionProps(picker)} />)
    const stock = screen.getByRole('button', { name: 'Ocean' })
    expect(stock.getAttribute('aria-pressed')).toBe('true')
    const chosen = screen.getByRole('button', { name: palettes[0]!.name })
    expect(chosen.getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(chosen)
    expect(chosen.getAttribute('aria-pressed')).toBe('true')
    expect(stock.getAttribute('aria-pressed')).toBe('false')
    expect(picker.get()).toBe(palettes[0])
    fireEvent.click(stock)
    expect(stock.getAttribute('aria-pressed')).toBe('true')
    expect(picker.get()).toBeUndefined()
  })

  it('starts from the palette already selected by the picker', () => {
    localStorage.setItem('ocean-theme-picker.selection', palettes[2]!.id)
    const { theme } = fakeTheme()
    const picker = createPalettePicker(theme)
    render(<ThemeSection {...sectionProps(picker)} />)
    expect(screen.getByRole('button', { name: palettes[2]!.name }).getAttribute('aria-pressed')).toBe('true')
  })
})
