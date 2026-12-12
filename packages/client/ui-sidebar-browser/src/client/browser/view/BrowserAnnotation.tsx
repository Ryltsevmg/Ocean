/** Pick an element without forwarding the click to the guest. */
import { useEffect, useRef, useState } from 'react'
import { Button, IconCloseOutlineRegular } from '@ocean/ocean-client-ui-primitives'
import { selectElement } from '../electron/annotation.ts'
import type { BrowserBodyProps } from './BrowserBody.tsx'
import css from './Browser.module.css'

type Selection = Awaited<ReturnType<typeof selectElement>>

/**
 * Review the selector and comment before adding them to the session draft.
 * @param props - Current guest, editor actions and cancellation callback.
 * @returns Pointer shield, selection and comment form.
 */
export function BrowserAnnotation({ viewportId, url, inputActions, close, t }: Pick<BrowserBodyProps, 'inputActions' | 't'> & {
  viewportId: string
  url: string
  close: () => void
}) {
  const [hit, setHit] = useState<Selection>()
  const [comment, setComment] = useState('')
  const [includeImage, setIncludeImage] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const shield = useRef<HTMLButtonElement>(null)
  const area = useRef<HTMLTextAreaElement>(null)
  const page = new URL(url)
  const address = page.origin + page.pathname
  useEffect(() => { (hit ? area : shield).current?.focus() }, [hit])
  const pick = async (x: number, y: number): Promise<void> => {
    setFailed(false)
    setBusy(true)
    try {
      setHit(await selectElement(viewportId, url, x, y))
    } catch (_invalidTarget) {
      setFailed(true)
    } finally { setBusy(false) }
  }
  const save = async (): Promise<void> => {
    if (!hit || !comment.trim() || busy) return
    setBusy(true)
    setFailed(false)
    try {
      const revision = inputActions.captureInsertion().draftRev
      const image = includeImage ? await hit.capture() : undefined
      if (!shield.current?.isConnected) return
      hit.check()
      const note = [address, '`' + hit.selector + '`', comment.trim()].join('\n')
      if (!inputActions.appendNote?.(note, revision, image)) { setFailed(true); return }
      close()
    } catch (_captureOrDraftFailure) {
      setFailed(true)
    } finally { setBusy(false) }
  }
  return <div className={css.annotation} onKeyDown={(event) => {
    if (event.key === 'Escape') { event.stopPropagation(); close() }
  }}>
    <button ref={shield} type="button" className={css.shield} aria-label={t('note.pick')} aria-busy={busy}
      onClick={(event) => {
        if (busy) return
        const rect = event.currentTarget.getBoundingClientRect()
        void pick(event.detail === 0 ? 0.5 : (event.clientX - rect.left) / rect.width,
          event.detail === 0 ? 0.5 : (event.clientY - rect.top) / rect.height)
      }} />
    {hit && <div className={css.highlight} style={{
      left: `${hit.left * 100}%`, top: `${hit.top * 100}%`, width: `${hit.width * 100}%`, height: `${hit.height * 100}%`,
    }} />}
    <div className={css.note} style={hit && hit.top > 0.5 ? { top: 8 } : { bottom: 8 }}>
      <div className={css.noteRow}>
        <span className={css.noteTarget} dir="ltr" title={hit?.selector}>{hit?.selector ?? t('note.pick')}</span>
        <button type="button" className={css.tool} aria-label={t('close')} onClick={close}><IconCloseOutlineRegular /></button>
      </div>
      {hit && <>
        <textarea ref={area} aria-label={t('note.comment')} placeholder={t('note.comment')} rows={2}
          disabled={busy} value={comment} onChange={(event) => { setComment(event.target.value) }} />
        <div className={css.noteRow}>
          <label><input type="checkbox" checked={includeImage} disabled={busy}
            onChange={(event) => { setIncludeImage(event.target.checked) }} /> {t('note.image')}</label>
          <Button size="sm" variant="primary" disabled={busy || !comment.trim()} onClick={() => { void save() }}>{t('note.add')}</Button>
        </div>
      </>}
      {failed && <div role="alert" className={css.failure}>{t('note.failed')}</div>}
    </div>
  </div>
}
