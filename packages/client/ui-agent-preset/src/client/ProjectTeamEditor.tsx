/** Edit a single project's allowed specialist profiles without changing an existing conversation. */
import { useState } from 'react'
import type { WorkspaceId, WorkspaceTeamPolicy, WorkspaceTeamRole, WorkspaceTeamRoute } from '@ocean/ocean-api-remotes/client'
import { Button, Checkbox, Input, Menu, Modal } from '@ocean/ocean-client-ui-primitives'
import type { AgentPresetSectionProps } from './AgentPresetSection.tsx'
import type { ProjectTeam, ProjectTeamActions } from './team-settings.ts'
import { specialistKeys } from './locales.ts'
import css from './AgentPresetSection.module.css'

type EditorProps = ProjectTeamActions & Pick<AgentPresetSectionProps, 't' | 'useWorkspaceAccess'> & {
  workspaceId: WorkspaceId
  title: string
  openTeamChat?: AgentPresetSectionProps['openTeamChat']
  closeSettings?: () => void
}

function key(route?: WorkspaceTeamRoute) {
  return route === undefined ? '' : JSON.stringify([route.provider, route.model, route.reasoningEffort])
}

function Profile({ profiles, route, label, empty, onSelect, disabled, unavailable }: {
  profiles: ProjectTeam['profiles']
  route: WorkspaceTeamRoute | undefined
  label: string
  empty: string
  disabled: boolean
  unavailable: string
  onSelect: (choice?: WorkspaceTeamRoute) => void
}) {
  const [open, setOpen] = useState(false)
  const id = key(route)
  const name = !route ? empty : profiles.find(profile => key(profile.route) === id)?.name
    ?? [unavailable, route.provider, route.model, route.reasoningEffort].filter(Boolean).join(' · ')
  return <Menu open={open} onClose={() => { setOpen(false) }} selectedId={id} portal autoFocus
    items={[{ id: '', label: empty }, ...profiles.map(profile => ({ id: key(profile.route), label: profile.name }))]}
    onSelect={(choice) => {
      setOpen(false)
      onSelect(profiles.find(profile => key(profile.route) === choice)?.route)
    }}
    anchor={<Button variant="outline" size="sm" aria-haspopup="menu" aria-expanded={open}
      disabled={disabled} onClick={() => { setOpen(value => !value) }}>
      <span className={css.choiceText} title={name}>{label} · {name}</span>
    </Button>} />
}

/** Open the editor only on explicit request. Keep failed writes visible with the unsaved draft.
 * @param props - Project identity, scoped access, Host actions and localized copy.
 * @returns The editor trigger and its modal.
 */
export function ProjectTeamEditor({
  workspaceId, title, t, loadTeam, saveTeam, useWorkspaceAccess, openTeamChat, closeSettings,
}: EditorProps) {
  const canOpen = useWorkspaceAccess(workspaceId, 'session/openTeamChat')
  const readable = useWorkspaceAccess(workspaceId, 'workspace/getTeamSettings')
  const writable = useWorkspaceAccess(workspaceId, 'workspace/setTeamSettings')
  const [editor, setEditor] = useState<ProjectTeam>()
  const [roles, setRoles] = useState<readonly WorkspaceTeamRole[]>([])
  const [limit, setLimit] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [open, setOpen] = useState(false)
  if (!readable) return null
  const run = async (action: () => Promise<void>) => {
    setBusy(true)
    setError('')
    try { await action() }
    catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) }
    finally { setBusy(false) }
  }
  const load = () => {
    setOpen(true)
    void run(async () => {
      const result = await loadTeam(workspaceId)
      setLimit(String(result.saved?.maxParallel ?? result.limit ?? ''))
      setRoles(result.saved?.roles ?? result.specialists.map(({ preset }) => ({ preset })))
      setEditor(result)
    })
  }
  const close = () => { if (!busy) { setOpen(false); setEditor(undefined); setError('') } }
  const save = (policy: WorkspaceTeamPolicy | null) => {
    void run(async () => {
      await saveTeam({ workspaceId, policy, expectedRevision: editor?.saved?.revision ?? null })
      setOpen(false)
      setEditor(undefined)
    })
  }
  const disabled = busy || !writable
  const count = Number(limit)
  const valid = Number.isSafeInteger(count) && count > 0 && !(editor?.limit !== undefined && count > editor.limit)
  const specialists = new Map(editor?.specialists.map((item) => {
    const label = specialistKeys.find(id => id === item.preset)
    return [item.preset, label ? t(label) : item.name]
  }))
  for (const role of roles) if (!specialists.has(role.preset)) specialists.set(role.preset, `${t('projectUnavailable')} · ${role.preset}`)
  return <>
    {openTeamChat && canOpen && <Button variant="primary" disabled={busy} onClick={() => {
      void run(async () => {
        if (await openTeamChat(workspaceId)) closeSettings?.()
        else setError(t('teamChatPending'))
      })
    }}>{t('teamChat')}</Button>}
    {!open && error && <p role="alert" className={css.editorError}>{error}</p>}
    <Button variant="outline" disabled={busy} onClick={load}>{t('teamSetup')}</Button>
    <Modal open={open} className={css.teamDialog as string} contentClassName={css.teamContent as string}
      onClose={close} closeLabel={t('close')} title={`${t('teamSetup')} · ${title}`}
      footer={<div className={css.projectChoices}>
        {error && <Button disabled={busy} onClick={load}>{t('projectRetry')}</Button>}
        {editor?.saved && <Button disabled={disabled} onClick={() => { save(null) }}>{t('teamReset')}</Button>}
        {editor && <Button variant="primary" disabled={disabled || !valid} onClick={() => {
          save({ maxParallel: count, roles })
        }}>{t('teamSave')}</Button>}
      </div>}>
      {error && <p role="alert" className={css.editorError}>{error}</p>}
      {!editor && busy && <span role="status">{t('projectLoading')}</span>}
      {editor && <div className={css.group} aria-busy={busy}>
        <label className={css.projectChoices}>{t('teamParallel')}
          <Input type="number" min={1} max={editor.limit} step={1} disabled={disabled} value={limit}
            aria-invalid={!valid} onChange={(event) => { setLimit(event.target.value) }} />
        </label>
        {!valid && <p role="alert" className={css.error}>{t('teamLimitError')} {editor.limit}</p>}
        <p className={css.intro}>{t('teamApproval')}</p>
        {editor.unavailable && <p role="alert" className={css.error}>{t('teamPartial')}</p>}
        {[...specialists].map(([preset, name]) => {
          const role = roles.find(item => item.preset === preset)
          const update = (next?: WorkspaceTeamRole) => {
            setRoles(current => [...current.filter(item => item.preset !== preset), ...next ? [next] : []])
          }
          const profiles = editor.profiles
          const primary = role?.primary
          return <div className={css.teamRole} key={preset}>
            <Checkbox checked={role !== undefined} label={name} disabled={disabled}
              onChange={(enabled) => { update(enabled ? { preset } : undefined) }} />
            {role && (profiles.length > 0 || role.primary) && <div className={css.projectChoices}>
              <Profile {...{ profiles, disabled }} label={t('teamPrimary')} route={role.primary} empty={t('teamInherit')}
                unavailable={t('projectUnavailable')} onSelect={(next) => {
                  if (!next) update({ preset })
                  else update({
                    preset, primary: next, ...role.fallback && key(role.fallback) !== key(next) ? { fallback: role.fallback } : {},
                  })
                }} />
              {primary && <Profile profiles={profiles.filter(profile => key(profile.route) !== key(primary))}
                disabled={disabled} label={t('teamFallback')} route={role.fallback} empty={t('teamNone')}
                unavailable={t('projectUnavailable')} onSelect={(fallback) => {
                  update({ preset, primary, ...fallback ? { fallback } : {} })
                }} />}
            </div>}
          </div>
        })}
      </div>}
    </Modal>
  </>
}
