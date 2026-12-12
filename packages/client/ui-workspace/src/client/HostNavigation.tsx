/** Current Host and pending input across independent Desktop connections. */
import { useState } from 'react'
import { IconCheckOutlineRegular, IconChevronDownOutlineRegular, IconMonitorOutlineRegular, Menu, MenuItemButton, Tooltip } from '@ocean/ocean-client-ui-primitives'
import type { HostEntry, HostNavigationProps } from './hosts.ts'
import css from './HostNavigation.module.css'

/**
 * Render the Host selector in both the expanded sidebar and its compact rail.
 * @param props - Framework-bound Host snapshot, actions and localized labels.
 * @returns Current Host control and navigation menu.
 */
export function HostNavigation({ wide, useHosts, select, retry, t }: HostNavigationProps) {
  const state = useHosts(value => value)
  const [open, setOpen] = useState(false)
  const selection = state.selection
  const current = selection?.entries.find(entry => entry.id === selection.selected)
  const label = current?.id === '' ? t('hosts.local') : current?.label ?? state.address ?? t('hosts.local')
  const caption = URL.parse(label)?.host || label
  const counts = (entry: HostEntry): string => entry.pendingApprovals === undefined || entry.pendingQuestions === undefined
    ? t('hosts.pendingUnknown')
    : t('hosts.pending', { approvals: entry.pendingApprovals, questions: entry.pendingQuestions })
  const totals = selection?.entries.reduce((sum, entry) => ({
    approvals: sum.approvals + (entry.pendingApprovals ?? 0),
    questions: sum.questions + (entry.pendingQuestions ?? 0),
  }), { approvals: 0, questions: 0 }) ?? { approvals: 0, questions: 0 }
  const waiting = totals.approvals + totals.questions
  const description = selection !== undefined && waiting > 0
    ? `${label}. ${selection.label}: ${t('hosts.pending', totals)}`
    : current === undefined ? label : `${label}. ${counts(current)}`
  const trigger = <Tooltip label={description} disabled={wide}>
    <button type="button" className={css.trigger} aria-label={description} title={wide ? label : undefined}
      aria-haspopup="menu" aria-expanded={open} disabled={state.busy} onClick={() => { setOpen(value => !value) }}>
      <IconMonitorOutlineRegular size={16} />
      {wide && <span className={css.caption}>
        {selection !== undefined && <span>{t('hosts.devices')}</span>}
        <span className={css.title}>{caption}</span>
      </span>}
      {waiting > 0 && <span className={css.badge}>{waiting}</span>}
      {wide && selection !== undefined &&
        <IconChevronDownOutlineRegular className={css.chevron} size={14} aria-hidden="true" />}
    </button>
  </Tooltip>
  return <div className={css.root} data-wide={wide || undefined}>
    <Menu open={open} onClose={() => { setOpen(false) }} portal autoFocus className={css.anchor}
      listClassName={css.menu} anchor={trigger}>
      {selection === undefined
        ? <MenuItemButton onSelect={() => { setOpen(false) }}>{label}</MenuItemButton>
        : selection.entries.map((entry) => {
          const name = entry.id === '' ? t('hosts.local') : entry.label
          const route = URL.parse(name)
          const title = route?.host ? route.host + route.pathname.replace(/\/$/, '') : name
          const pending = entry.pendingApprovals === undefined || entry.pendingQuestions === undefined
            ? undefined : entry.pendingApprovals + entry.pendingQuestions
          const selected = entry.id === selection.selected
          return <MenuItemButton key={entry.id} current={selected} aria-label={`${name}. ${counts(entry)}`}
            onSelect={() => { setOpen(false); select(entry.id) }}>
            <span className={css.entry}>
              <span className={css.title} title={name}>{title}</span>
              {pending === undefined
                ? <span className={css.pending}>{counts(entry)}</span>
                : pending > 0 && <span className={css.badge} title={counts(entry)}>{pending}</span>}
              {selected && <IconCheckOutlineRegular size={16} aria-hidden="true" />}
            </span>
          </MenuItemButton>
        })}
      {selection !== undefined && <MenuItemButton separatorBefore onSelect={() => { setOpen(false); select() }}>
        {t('hosts.addDevice')}
      </MenuItemButton>}
    </Menu>
    {state.error !== undefined && <div role="status" className={css.error}>
      <button type="button" className={css.retry} onClick={retry} title={t(`hosts.error.${state.error}`)}>
        {wide ? t(`hosts.error.${state.error}`) : t('hosts.retry')}
      </button>
    </div>}
  </div>
}
