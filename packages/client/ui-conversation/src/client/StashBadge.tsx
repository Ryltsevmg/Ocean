/** Composer badge for the local draft stash. */
import type { ObservableSnapshot } from '@ocean/ocean-client-store'
import type { InjectFace, PropsLocale, PropsRuntime } from '@ocean/ocean-client-ui-slots'
import css from './StashBadge.module.css'

/** Stash count and restore action supplied by the conversation owner. */
export interface StashBadgeInjected {
  hooks: { count: ObservableSnapshot<number> }
  restore: () => void
}

/**
 * Render the stash count only when a draft is stashed.
 * @param props - count, restore action, and localized copy.
 * @returns the composer badge, or null.
 */
export function StashBadge({ useCount, restore, t }:
  PropsRuntime<'conversation.composer.dock'> & PropsLocale<'conversation'> & InjectFace<StashBadgeInjected>) {
  const count = useCount(value => value)
  if (count === 0) return null
  return <button type="button" className={css.badge} aria-label={t('stash.restore')} title={t('stash.restore')} onClick={restore}>
    {count}
  </button>
}
