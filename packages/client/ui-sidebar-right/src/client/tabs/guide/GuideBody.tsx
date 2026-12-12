/** Providers can replace the entire new tab or individual cards. */
import { useState } from 'react'
import { Menu, IconEllipsisOutlineRegular } from '@ocean/ocean-client-ui-primitives'
import type { ShortcutCatalogEntry } from '@ocean/ocean-client-shortcuts/client'
import type { ReactNode } from 'react'
import type { ObservableSnapshot } from '@ocean/ocean-client-store'
import type {
  ChainRenderOpts, HookContextOf, InjectFace, PropsLocale, PropsRenderSlots, PropsRuntime,
} from '@ocean/ocean-client-ui-slots'
import type { SidebarRightGuideActionsOwnerProps } from '../../contract/slots.ts'
import type { SidebarRightGuideBox } from '../../tab-registry.ts'
import { CubeGlyph } from './GuideTitle.tsx'
import { FIXED_GUIDE_KIND, guideEntryId } from './guide-pins.ts'
import css from './GuideBody.module.css'

/** What the guide body needs from its host beyond the framework shares. */
export interface GuideInjected {
  /** The registry's guide entries in `order`; observable, so a type registering later appears. */
  readonly hooks: {
    readonly shortcuts: ObservableSnapshot<readonly ShortcutCatalogEntry[]>
    readonly guideEntries: ObservableSnapshot<readonly SidebarRightGuideBox[]>
    /** Unpinned `kind:id` card ids held in memory until plugin reload. */
    readonly entryPins: ObservableSnapshot<readonly string[]>
    /** Whether `sidebar.right.tab.guide.actions` has registrations. */
    readonly entryActions: ObservableSnapshot<boolean>
  }
  /**
   * Show or unpin one guide card; cards of kind `files` are ignored.
   * @param id - `kind:id` card id.
   * @param pinned - Whether the card shows on the guide.
   */
  readonly setPinned: (id: string, pinned: boolean) => void
}

/** The guide body's composed props: the tab it draws, its chain child, and the entries. */
export type GuideBodyProps =
  & PropsRuntime<'sidebar.right.pane.tab'>
  & PropsRenderSlots<'sidebar.right.tab.guide' | 'sidebar.right.tab.guide.entry' | 'sidebar.right.tab.guide.actions'>
  & InjectFace<GuideInjected> & PropsLocale<'sidebarRight'>

/** Entry count past which the guide drops the capsules' descriptions to stay light. */
const MAX_DESCRIBED_ENTRIES = 4

/** One entry capsule: the contributing type's glyph and title, and its description while the guide is short. */
function EntryBox({ entry, described, onPick, shortcut }: {
  shortcut: ShortcutCatalogEntry | undefined
  entry: SidebarRightGuideBox
  described: boolean
  onPick: (entry: SidebarRightGuideBox) => void
}): ReactNode {
  const Icon = entry.icon ?? CubeGlyph
  const description = described ? entry.description?.() : undefined
  return (
    <button
      type="button"
      className={css.entry}
      data-sidebar-right-guide-entry={entry.kind}
      title={shortcut?.keys.join(' ')} aria-keyshortcuts={shortcut?.aria}
      onClick={() => { onPick(entry) }}
    >
      <span className={css.entryIcon}>
        <Icon size={description === undefined ? 22 : 26} className={entry.icon === undefined ? css.placeholderInk : undefined} />
      </span>
      <span>
        <span className={css.entryTitle}>{entry.title()}</span>
        {description !== undefined && <span className={css.entryDescription}>{description}</span>}
      </span>
    </button>
  )
}

type GuideMoreMenuProps =
  Omit<SidebarRightGuideActionsOwnerProps, 'onDismiss'>
  & Pick<GuideBodyProps, 'renderSlot'>
  & { readonly label: string }

/** The Open heading hosts the menu contributed by guide action providers. */
function GuideMoreMenu({ label, entries, onOpen, onPinnedChange, renderSlot }: GuideMoreMenuProps): ReactNode {
  const [open, setOpen] = useState(false)
  const onDismiss = (): void => { setOpen(false) }
  return (
    <Menu open={open} onClose={onDismiss} portal autoFocus minWidthFromAnchor align="end"
      className={css.moreAnchor} listClassName={css.moreMenu}
      anchor={(
        <button type="button" className={css.more} aria-label={label} aria-haspopup="menu" aria-expanded={open}
          onClick={() => { setOpen(value => !value) }}>
          <IconEllipsisOutlineRegular size={16} />
        </button>
      )}>
      {renderSlot('sidebar.right.tab.guide.actions', { entries, onOpen, onPinnedChange, onDismiss })}
    </Menu>
  )
}

/** The guide tab's body, replaceable through its chain child. */
export function GuideBody({
  useTabInfo, useGuideEntries, renderSlot, renderSlotChain, useShortcuts, useEntryPins, useEntryActions, setPinned, t,
}: GuideBodyProps): ReactNode {
  const shortcuts = useShortcuts(entries => entries)
  const { tab } = useTabInfo()
  const entries = useGuideEntries(entries => entries)
  const unpinned = useEntryPins(ids => ids)
  const hasEntryActions = useEntryActions(registered => registered)
  // A new page replaces the guide; a page already in its pane is revealed, and the guide then closes itself.
  const open = (kind: string): void => {
    tab.actions.openTab(kind, { replaceTab: true })
    tab.actions.close()
  }
  const visibleEntries = entries.filter(entry => entry.kind === FIXED_GUIDE_KIND || !unpinned.includes(guideEntryId(entry)))
  const renderEntry = (entry: SidebarRightGuideBox): ReactNode => {
    const described = visibleEntries.length <= MAX_DESCRIBED_ENTRIES
    const description = described ? entry.description?.() : undefined
    return <div key={JSON.stringify([entry.providerId, entry.id])} className={css.entryCell}>
      {renderSlot('sidebar.right.tab.guide.entry', {
        entryId: entry.id, kind: entry.kind, title: entry.title(),
        ...description === undefined ? {} : { description },
      }, {
        entryKey: entry.providerId, hookContext: useTabInfo,
        fallback: <EntryBox entry={entry} described={described} shortcut={shortcuts.find(shortcut => shortcut.id === entry.commandId)}
          onPick={(selected) => { open(selected.kind) }} />,
      })}
    </div>
  }
  const options = {
    hookContext: useTabInfo,
    fallback: (
      <div className={css.guide} data-sidebar-right-guide>
        <div className={css.content}>
          {visibleEntries.filter(entry => entry.kind === FIXED_GUIDE_KIND).map(renderEntry)}
          <div className={css.heading}>
            {t('tab.guide.open')}
            {hasEntryActions && (
              <GuideMoreMenu
                label={t('tab.guide.more')}
                entries={entries.filter(entry => entry.kind !== FIXED_GUIDE_KIND)
                  .map(entry => ({ id: guideEntryId(entry), label: entry.title(), pinned: !unpinned.includes(guideEntryId(entry)) }))}
                onOpen={(id) => {
                  const entry = entries.find(candidate => guideEntryId(candidate) === id)
                  if (entry !== undefined) open(entry.kind)
                }}
                onPinnedChange={setPinned}
                renderSlot={renderSlot}
              />
            )}
          </div>
          <div className={css.cards}>
            {visibleEntries.filter(entry => entry.kind !== FIXED_GUIDE_KIND).map(renderEntry)}
          </div>
        </div>
      </div>
    ),
  } satisfies ChainRenderOpts & { hookContext: HookContextOf<'sidebar.right.tab.guide'> }
  return renderSlotChain('sidebar.right.tab.guide', {}, options)
}
