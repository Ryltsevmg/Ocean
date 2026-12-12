/** Owner-confirmed notes scoped to the project selected in settings. */
import { useState } from 'react'
import type { WorkspaceId, WorkspaceKnowledge, WorkspaceKnowledgeInput } from '@ocean/ocean-api-remotes/client'
import { Button, Input, Modal } from '@ocean/ocean-client-ui-primitives'
import type { AgentPresetSectionProps } from './AgentPresetSection.tsx'
import type { KnowledgeActions } from './team-settings.ts'
import css from './AgentPresetSection.module.css'

type Props = KnowledgeActions & Pick<AgentPresetSectionProps, 't' | 'useWorkspaceAccess'> & {
  workspaceId: WorkspaceId
  title: string
}
type Draft = { index: number; input: WorkspaceKnowledgeInput | null }

/**
 * Edit one position at a time against the revision that supplied its contents.
 * @param props - Project identity, localized copy, access checks and Host actions.
 * @returns The memory editor for an authorized owner.
 */
export function ProjectKnowledge({ workspaceId, title, t, useWorkspaceAccess, loadKnowledge, changeKnowledge }: Props) {
  const read = useWorkspaceAccess(workspaceId, 'workspace/getKnowledge')
  const write = useWorkspaceAccess(workspaceId, 'workspace/changeKnowledge')
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [collection, setCollection] = useState<WorkspaceKnowledge | null>()
  const [draft, setDraft] = useState<Draft>()
  if (!read) return null
  const entries = collection?.entries ?? []
  const run = async (operation: () => Promise<WorkspaceKnowledge | null>) => {
    setError('')
    setBusy(true)
    try {
      setCollection(await operation())
      setDraft(undefined)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally { setBusy(false) }
  }
  const load = () => {
    setOpen(true)
    void run(() => loadKnowledge(workspaceId))
  }
  const close = () => {
    if (busy) return
    setOpen(false)
    setCollection(undefined)
    setDraft(undefined)
    setError('')
  }
  const input = draft?.input
  const disabled = busy || !write
  return <>
    <Button variant="outline" onClick={load}>{t('memory')}</Button>
    <Modal open={open} className={css.teamDialog as string} contentClassName={css.teamContent as string}
      onClose={close} closeLabel={t('close')} title={`${t('memory')} · ${title}`}
      footer={<div className={css.projectChoices}>
        {error && <Button disabled={busy} onClick={load}>{t('noteReload')}</Button>}
        {draft ? <>
          <Button disabled={busy} onClick={() => { setDraft(undefined); setError('') }}>{t('noteCancel')}</Button>
          <Button variant="primary" disabled={disabled || !!input && (!input.source.trim() || !input.text.trim())}
            onClick={() => { void run(() => changeKnowledge({ workspaceId, expectedRevision: collection?.revision ?? null, ...draft })) }}>
            {input ? t('noteConfirm') : t('noteRemove')}
          </Button>
        </> : collection !== undefined && <Button variant="primary" disabled={disabled || entries.length >= 24}
          onClick={() => { setDraft({ index: entries.length, input: { kind: 'decision', text: '', source: '' } }) }}>
          {t('noteAdd')}
        </Button>}
      </div>}>
      <div className={css.group} aria-busy={busy}>
        <p className={css.intro}>{t('noteNotice')}</p>
        {error && <p role="alert" className={css.error}>{error}</p>}
        {busy && <span role="status">{t('projectLoading')}</span>}
        {draft && input ? <>
          <div className={css.projectChoices}>
            {(['decision', 'rule', 'finding'] as const).map(kind => <Button key={kind} disabled={disabled}
              aria-pressed={input.kind === kind} variant={input.kind === kind ? 'primary' : 'outline'}
              onClick={() => { setDraft({ ...draft, input: { ...input, kind } }) }}>{t(kind)}</Button>)}
          </div>
          <label>{t('noteText')}
            <Input disabled={disabled} value={input.text} maxLength={500}
              onChange={(event) => { setDraft({ ...draft, input: { ...input, text: event.target.value } }) }} />
          </label>
          <label>{t('noteSource')}
            <Input disabled={disabled} value={input.source} maxLength={160}
              onChange={(event) => { setDraft({ ...draft, input: { ...input, source: event.target.value } }) }} />
          </label>
        </> : entries.map(({ kind, confirmedAt, source, text }, index) => {
          if (draft && draft.index !== index) return null
          return <div key={index} className={css.teamRole}>
            <strong>{t(kind)} · <time dateTime={confirmedAt}>{new Date(confirmedAt).toLocaleString()}</time></strong>
            <p>{text}</p>
            <span className={css.intro}>{t('noteSource')} · {source}</span>
            {!draft && <div className={css.projectChoices}>
              <Button disabled={disabled} onClick={() => { setDraft({ index, input: { kind, source, text } }) }}>{t('noteEdit')}</Button>
              <Button disabled={disabled} onClick={() => { setDraft({ index, input: null }) }}>{t('noteDelete')}</Button>
            </div>}
          </div>
        })}
      </div>
    </Modal>
  </>
}
