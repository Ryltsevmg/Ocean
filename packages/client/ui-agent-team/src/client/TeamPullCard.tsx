/** Explicit GitHub actions for a completed writer task. */
import { useState } from 'react'
import type { TeamPullRecord, TeamPullRequest, TeamTaskView } from '@ocean/ocean-agent-team/client'
import type { TeamBoardProps } from './TeamBoard.tsx'
import css from './TeamBoard.module.css'

type Props = Pick<TeamBoardProps, 'pullRequest' | 't'> & {
  task: TeamTaskView
  checkout: NonNullable<TeamTaskView['worktree']>
}

function validRepository(value: string): boolean {
  return /^[a-z0-9][a-z0-9-]*\/[a-z0-9_-][a-z0-9_.-]*$/iu.test(value)
}

/**
 * Present a single repository, base and commit for user confirmation. Unknown results require a read.
 * @param props - task, checkout pinned to the current revision, action and locale.
 * @returns the publication or review controls.
 */
export function TeamPullCard({ task, checkout, pullRequest, t }: Props) {
  const [destination, setDestination] = useState('')
  const [branch, setBranch] = useState('')
  const [editing, setEditing] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string>()
  const [response, setResponse] = useState<{ before: TeamPullRecord | undefined; value: TeamPullRecord }>()
  const [approval, setApproval] = useState<TeamPullRecord>()
  // The live projection takes over as soon as it advances beyond the request's starting point.
  const pull = response && response.before === task.pull ? response.value : task.pull
  const repository = pull?.repository ?? destination.trim()
  const base = pull?.base ?? branch.trim()
  const status = pull?.status
  const valid = validRepository(repository)
  const validBase = /^[a-z0-9_][a-z0-9_.-]*(?:\/[a-z0-9_][a-z0-9_.-]*)*$/iu.test(base)
    && base !== checkout.branch && !base.includes('..') && !base.split('/').some(part => part.endsWith('.') || part.endsWith('.lock'))
  const url = valid && status && Number.isSafeInteger(status.number) && status.number > 0
    ? `https://github.com/${repository}/pull/${status.number}` : undefined
  const { headSha } = checkout
  const changed = pull && (pull.taskRevision !== task.revision || pull.taskId !== task.id || pull.headSha !== headSha
    || (status && status.headSha !== headSha) || pull.phase === 'changed')
  const mergeable = pull?.phase === 'tracking' && !changed && status?.state === 'open' && status.ci === 'passed' && url
  const send = (action: TeamPullRequest['action']): void => {
    setBusy(true)
    setApproval(undefined)
    setEditing(false)
    void pullRequest({
      action, repository, base, expectedRevision: task.revision, taskId: task.id, expectedSha: headSha,
      ...action === 'merge' && status ? { expectedNumber: status.number } : {},
    }).then((result) => {
      if (typeof result === 'string') setFailure(result)
      else {
        setResponse({ before: task.pull, value: result })
        setFailure(undefined)
      }
    }, () => { setFailure('') }).finally(() => { setBusy(false) })
  }
  return (
    <fieldset className={css.pull} disabled={busy} aria-busy={busy} data-team-pull>
      {pull && <>
        <p>{repository} · {base}</p>
        {url && status && <div className={css.taskActionRow}>
          <a className={css.taskAction} href={url} target="_blank" rel="noopener noreferrer">{t('pr.link', { number: status.number })}</a>
          <a className={css.taskAction} href={url + '/files'} target="_blank" rel="noopener noreferrer">{t('pr.files')}</a>
        </div>}
        <p className={changed ? css.stale : undefined} role="status">{t(changed ? 'pr.changed' : `pr.${pull.phase}`)}</p>
        {status && <>
          <code>{status.headSha}</code>
          <p>{t(`pr.ci.${status.ci}`)}</p>
          {status.checks.length > 0 && <ul>{status.checks.map((check, i) => <li key={i}>{check}</li>)}</ul>}
        </>}
      </>}
      {failure !== undefined && <p role="alert" className={css.actionFailure}>{t('pr.failed')} {failure}</p>}
      {busy && <p role="status">{t('pr.busy')}</p>}
      {!busy && !changed && (!pull || (pull.phase === 'published' && failure === undefined)) && (
        editing ? <>
          {!pull && <>
            <label>{t('pr.repository')}<input value={destination} onChange={(event) => { setDestination(event.target.value) }} /></label>
            <label>{t('pr.base')}<input value={branch} onChange={(event) => { setBranch(event.target.value) }} /></label>
          </>}
          <p>{checkout.branch} → {repository} · {base}</p>
          <code>{headSha}</code>
          <div className={css.taskActionRow}>
            <button className={css.taskAction} type="button" disabled={!valid || !validBase} onClick={() => { send('publish') }}>
              {t(pull ? 'pr.create' : 'pr.publish')}
            </button>
            <button className={css.taskAction} type="button" onClick={() => { setEditing(false) }}>{t('pr.cancel')}</button>
          </div>
        </> : <button className={css.taskAction} type="button" onClick={() => { setEditing(true) }}>{t(pull ? 'pr.create' : 'pr.prepare')}</button>
      )}
      {!busy && failure === undefined && mergeable && (approval === pull ? <>
        <p>{t('pr.authorize', { number: status.number, base })} <code>{headSha}</code></p>
        <div className={css.taskActionRow}>
          <button className={css.taskAction} type="button" onClick={() => { send('merge') }}>{t('pr.confirm')}</button>
          <button className={css.taskAction} type="button" onClick={() => { setApproval(undefined) }}>{t('pr.cancel')}</button>
        </div>
      </> : <button className={css.taskAction} type="button" onClick={() => { setApproval(pull) }}>{t('pr.merge')}</button>)}
      {!busy && (pull || failure !== undefined) && !editing && (!approval || approval !== pull) && (
        <button className={css.taskAction} type="button" onClick={() => { send('refresh') }}>{t('pr.refresh')}</button>
      )}
    </fieldset>
  )
}
