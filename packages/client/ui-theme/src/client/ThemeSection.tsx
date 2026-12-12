/** Browser-local palette selection shared by successive mounts of Settings. */
import { useState } from 'react'
import { IconCheckOutlineRegular } from '@ocean/ocean-client-ui-primitives'
import type { PropsLocale, PropsRuntime } from '@ocean/ocean-client-ui-slots'
import type { ThemeRuntime } from './index.ts'
import { palettes } from './palettes.ts'
import css from './ThemeSection.module.css'

const key = 'ocean-theme-picker.selection'

/**
 * Restore the picker preference independently of the light/dark mode.
 * @param theme - Runtime that owns this page's alias layers.
 * @returns Current selection and the action used by the settings panel.
 */
export function createPalettePicker(theme: ThemeRuntime) {
  let stored: string | null = null
  try {
    stored = globalThis.localStorage.getItem(key)
  } catch (_error) {
    // Browsers denying storage start with the stock palette.
  }
  let current = palettes.find(item => item.id === stored)
  let release = current && theme.overrideTokens('ocean.palette', current.tokens)
  return {
    get: () => current,
    select(item: typeof current) {
      if (item === current) return
      if (item) release = theme.overrideTokens('ocean.palette', item.tokens)
      else release?.()
      current = item
      try {
        globalThis.localStorage.setItem(key, item?.id ?? 'none')
      } catch (_error) {
        // A blocked write keeps this selection for the current page.
      }
    },
  }
}

type Props = PropsRuntime<'settings.section'> & PropsLocale<'settings.theme'> & {
  picker: ReturnType<typeof createPalettePicker>
}

/**
 * Preview both variants using the same alias colors as the live page.
 * @param props - Section translations and page selection.
 * @returns The stock palette and built-in alternatives.
 */
export function ThemeSection({ picker, t }: Props) {
  const [selected, setSelected] = useState(picker.get)
  return (
    <div className={css.grid}>
      {[undefined, ...palettes].map(item => (
        <button
          key={item?.id ?? 'none'}
          type="button"
          className={css.choice}
          aria-pressed={item === selected}
          onClick={() => { picker.select(item); setSelected(item) }}
        >
          <span className={css.preview} aria-hidden="true">
            {(['light', 'dark'] as const).map(mode => (
              <span key={mode} className={css.sample} style={{
                background: item?.tokens['--dsw-alias-bg-layer-1']?.[mode] ?? (mode === 'light' ? '#fff' : '#101925'),
                color: item?.tokens['--dsw-alias-label-primary']?.[mode] ?? (mode === 'light' ? '#111' : '#eff4f8'),
                borderColor: item?.tokens['--dsw-alias-state-business-primary']?.[mode] ?? (mode === 'light' ? '#1766bc' : '#6fb3f2'),
              }} />
            ))}
          </span>
          <span className={css.label}>
            {item?.name ?? t('themes.default')}
            {item === selected && <IconCheckOutlineRegular size={16} />}
          </span>
        </button>
      ))}
    </div>
  )
}
