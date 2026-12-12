/** Workspace search and explicit HTTP(S) navigation from a new tab. */
import { useEffect, useState, type ReactNode } from 'react'
import type {} from '@ocean/ocean-client-ui-sidebar-browser/client'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@ocean/ocean-client-ui-slots'
import { IconFolderOpenOutlineRegular, IconSearchOutlineRegular } from '@ocean/ocean-client-ui-primitives'
import { sessionFileAddress } from '@ocean/ocean-util-workspace-path'
import type { SearchWorkspace } from './search-workspace.ts'
import { failureLine } from './workspace-tree.ts'
import css from './FilesGuide.module.css'

/** Registry availability and search scoped to the current session. */
export interface GuideSearch {
  readonly hooks: {
    readonly browser: HostObservable<boolean>
    readonly canOpen: HostObservable<(address: string) => boolean>
  }
  /** @param cwd - Preference root. @param query - File query. @param signal - Search lifetime. @returns Workspace matches. */
  readonly find: (cwd: string, query: string, signal: AbortSignal) => ReturnType<SearchWorkspace>
}

type Props = PropsRuntime<'sidebar.right.tab.guide.entry'> & PropsLocale<'sidebarFiles'> & InjectFace<GuideSearch>

function pageUrl(query: string): string | undefined {
  const value = /^(?:localhost|127\.0\.0\.1|\[::1\])(:\d+)?([/?#]|$)/i.test(query) ? 'http://' + query : query
  if (!/^https?:\/\//i.test(value) || !URL.canParse(value)) return
  const url = new URL(value)
  if (!url.username && !url.password) return url.href
}

/**
 * Open a workspace result or replace the guide with a browser tab.
 * @param props - Tab actions, search service and localized copy.
 * @returns Search field, file tree shortcut and matching files.
 */
export function FilesGuide({ useTabInfo, useSessions, sessionId, useBrowser, useCanOpen, find, t, title, kind }: Props): ReactNode {
  const { tab } = useTabInfo()
  const cwd = useSessions(sessions => sessions.byId[sessionId]?.cwd)
  const browser = useBrowser(value => value)
  const canOpen = useCanOpen(check => check)
  const [input, setInput] = useState('')
  const [result, setResult] = useState<{ cwd: string; query: string; paths: string[]; error?: string }>()
  const query = input.trim()
  const url = browser ? pageUrl(query) : undefined
  const searching = query !== '' && !/^\w+:\/\//.test(query) && url === undefined && cwd !== undefined
  useEffect(() => {
    if (!searching) return
    const controller = new AbortController()
    const timer = setTimeout(() => {
      void find(cwd, query, controller.signal).then((answer) => {
        if (controller.signal.aborted) return
        setResult(answer.ok
          ? { cwd, query, paths: answer.value.matches.filter(match => match.type === 'file').map(match => match.path) }
          : { cwd, query, paths: [], error: failureLine(t, answer.error) })
      }, (error: unknown) => {
        if (!controller.signal.aborted) setResult({ cwd, query, paths: [], error: String(error) })
      })
    }, 200)
    return () => { clearTimeout(timer); controller.abort() }
  }, [cwd, query, searching, find, t])
  const current = searching && result?.cwd === cwd && result.query === query ? result : undefined
  const open = (path: string): void => {
    tab.actions.openResource(sessionFileAddress(sessionId, path), { replaceTab: true })
    tab.actions.close()
  }
  const label = browser ? t('guide.search') : t('search.placeholder')
  return <div>
    <div className={css.bar}>
      <IconSearchOutlineRegular size={16} />
      <input type="search" aria-label={label} placeholder={label} value={input} onChange={(event) => { if (event.target.value.trim() !== query) setResult(undefined); setInput(event.target.value) }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.key !== 'Enter') return
          event.preventDefault()
          if (url !== undefined) {
            tab.actions.openTab('browser', { replaceTab: true, revealIfOpened: false, params: { url } })
            tab.actions.close()
          } else {
            const first = current?.paths.find(path => canOpen(sessionFileAddress(sessionId, path)))
            if (first !== undefined) open(first)
          }
        }} />
      <button type="button" data-sidebar-right-guide-entry={kind} aria-label={title} title={title} onClick={() => { tab.actions.openTab(kind, { replaceTab: true }); tab.actions.close() }}>
        <IconFolderOpenOutlineRegular size={16} />
      </button>
    </div>
    {searching && <div className={css.results}>
      {current === undefined ? t('loading') : current.error !== undefined
        ? <span role="alert">{t('search.failed', { message: current.error })}</span>
        : current.paths.length === 0 ? t('search.empty') : current.paths.map(path =>
          <button type="button" key={path} disabled={!canOpen(sessionFileAddress(sessionId, path))} onClick={() => { open(path) }}>{path}</button>)}
    </div>}
  </div>
}
