/** Keyboard-driven command palette over the shortcut catalog. */
import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { IconCloseOutlineRegular, MenuSurface, Modal, ShortcutKeys, rankByName } from '@ocean/ocean-client-ui-primitives'
import type { InjectFace, PropsLocale, PropsRuntime, PropsStore } from '@ocean/ocean-client-ui-slots'
import type { ObservableSnapshot } from '@ocean/ocean-client-store'
import type { ShortcutCatalogEntry, Shortcuts } from '@ocean/ocean-client-shortcuts/client'
import type { createPaletteStore } from './palette-store.ts'
import css from './Palette.module.css'

/** Command execution and live catalog supplied by the plugin body. */
export interface PaletteInjected {
  invoke: Shortcuts['invoke']
  hooks: { catalog: ObservableSnapshot<readonly ShortcutCatalogEntry[]> }
}

/** Composed props of the root command palette overlay. */
export type CommandPaletteProps = PropsRuntime<'shell.overlay'>
  & PropsStore<ReturnType<typeof createPaletteStore>>
  & InjectFace<PaletteInjected>
  & PropsLocale<'shortcuts'>

/**
 * Render the searchable command list and run the selected command as a menu action.
 * @param props - palette store, shortcut catalog, invocation callback and copy.
 * @returns the palette dialog, or no dialog while closed.
 */
export function CommandPalette({
  useStore, actions, useCatalog, invoke, t,
}: CommandPaletteProps): ReactNode {
  const { open, query, active } = useStore(state => state)
  const catalog = useCatalog(rows => rows)
  const search = useRef<HTMLInputElement>(null)
  const entries = catalog.map(row => ({
    ...row, names: [row.label, ...row.aliases, row.keys.join(''), row.aria ?? ''],
  }))
  const ranked = rankByName(entries.flatMap(row => row.names.map(name => ({ name, label: row.label, row }))), query.trim())
  const matches = [...new Set(ranked.map(match => match.row))]
  const selected = Math.min(active, Math.max(0, matches.length - 1))
  useLayoutEffect(() => {
    if (open) search.current?.focus()
  }, [open])
  const run = (index: number): void => {
    const row = matches[index]
    if (row === undefined) return
    actions.close()
    invoke(row.id, { source: 'menu', region: 'page', modal: null, target: document.activeElement })
  }
  return <Modal open={open} onClose={actions.close} title={t('palette.title')}
    headless shortcutModal="command-palette" className={css.dialog as string}>
    <div className={css.panel}>
      <header className={css.header}>
        <input ref={search} className={css.search} type="search" aria-label={t('palette.placeholder')}
          placeholder={t('palette.placeholder')} value={query} autoFocus data-modal-autofocus
          onChange={(event) => { actions.search(event.target.value) }}
          onKeyDown={(event) => {
            if (event.key === 'ArrowDown') { event.preventDefault(); actions.move(1, matches.length) }
            else if (event.key === 'ArrowUp') { event.preventDefault(); actions.move(-1, matches.length) }
            else if (event.key === 'Enter') { event.preventDefault(); run(selected) }
          }} />
        <button type="button" className={css.close} aria-label={t('palette.close')} onClick={actions.close}>
          <IconCloseOutlineRegular size={14} />
        </button>
      </header>
      <MenuSurface>
        <ul className={css.list} role="listbox" aria-label={t('palette.title')}>
          {matches.map((row, index) => <li key={row.id} role="option" aria-selected={index === selected}>
            <button type="button" className={css.row} data-active={index === selected}
              onClick={() => { run(index) }}>
              <span className={css.label}>{row.label}</span>
              {row.keys.length > 0 && <ShortcutKeys keys={row.keys} className={css.keys} />}
            </button>
          </li>)}
        </ul>
      </MenuSurface>
      {matches.length === 0 && <p className={css.empty} role="status">{t('palette.empty')}</p>}
      <p className={css.hint}>{t('palette.hint')}</p>
    </div>
  </Modal>
}
