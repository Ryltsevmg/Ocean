import { useRef, useState } from 'react'
import type {} from '@ocean/ocean-api-remotes/client'
import type { Context } from '@deepseek-ai/cordis'
import type { InjectFace, PropsLocale, PropsRuntime } from '@ocean/ocean-client-ui-slots'
import css from './McpContractReviewTab.module.css'

type ReviewRemote = Context['remote']['mcpManager']
type Review = NonNullable<Extract<Awaited<ReturnType<ReviewRemote['inspectToolContract']>>, { ok: true }>['value']>

/** Host-authorized review commands; the panel does not own server trust. */
export interface McpContractReviewTabInjected {
  readonly listReviews: () => Promise<readonly string[]>
  readonly inspectReview: (server: string) => Promise<Review | undefined>
  readonly approveReview: (server: string, revision: string) => Promise<void>
}

export type McpContractReviewTabProps = PropsRuntime<'settings.plugins.tab'>
  & PropsLocale<'settings.pluginInventory'>
  & InjectFace<McpContractReviewTabInjected>

type State =
  | { status: 'idle' | 'busy' | 'failed' | 'approved' }
  | { status: 'listed'; servers: readonly string[] }
  | { status: 'review'; server: string; review: Review | undefined }

export function McpContractReviewTab({ t, listReviews, inspectReview, approveReview }: McpContractReviewTabProps) {
  const [state, setState] = useState<State>({ status: 'idle' })
  const busy = useRef(false)
  const run = (action: () => Promise<State>): void => {
    if (busy.current) return
    busy.current = true
    setState({ status: 'busy' })
    void action().then(setState, () => { setState({ status: 'failed' }) }).finally(() => { busy.current = false })
  }
  const refresh = (): void => {
    run(async () => ({ status: 'listed', servers: await listReviews() }))
  }

  return (
    <section className={css.section} aria-label={t('mcpReviewTab')}>
      <p>{t('mcpReviewIntro')}</p>
      <button type="button" disabled={state.status === 'busy'} onClick={refresh}>{t('mcpReviewRefresh')}</button>
      {state.status === 'busy' && <p role="status">{t('mcpReviewLoading')}</p>}
      {state.status === 'failed' && <p role="alert">{t('mcpReviewError')}</p>}
      {state.status === 'approved' && <p role="status">{t('mcpReviewApproved')}</p>}
      {state.status === 'listed' && (
        state.servers.length === 0 ? <p>{t('mcpReviewEmpty')}</p> : (
          <ul>{state.servers.map(server => (
            <li key={server}>
              <button type="button" onClick={() => {
                run(async () => ({ status: 'review', server, review: await inspectReview(server) }))
              }}>{server}</button>
            </li>
          ))}</ul>
        )
      )}
      {state.status === 'review' && (
        <>
          <h3>{state.server}</h3>
          {state.review === undefined ? <p role="status">{t('mcpReviewUnavailable')}</p> : (
            <>
              <ul className={css.changes}>{state.review.changes.map(change => (
                <li key={change.name}>
                  <h4>{change.name}</h4>
                  <div className={css.diff}>
                    <div><h5>{t('mcpReviewBefore')}</h5><pre>{change.before ?? '∅'}</pre></div>
                    <div><h5>{t('mcpReviewAfter')}</h5><pre>{change.after ?? '∅'}</pre></div>
                  </div>
                </li>
              ))}</ul>
              <button type="button" onClick={() => {
                const { server, review } = state
                if (review === undefined) return
                run(async () => {
                  await approveReview(server, review.revision)
                  return { status: 'approved' }
                })
              }}>{t('mcpReviewApprove')}</button>
            </>
          )}
        </>
      )}
    </section>
  )
}
