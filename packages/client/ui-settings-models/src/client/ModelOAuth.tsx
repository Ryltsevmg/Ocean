/** Browser sign-in scoped to the current catalog provider editor. */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Button, Input } from '@ocean/ocean-client-ui-primitives'
import type { ModelsOperations } from './operations.ts'
import { KeyLimit } from './KeyLimit.tsx'
import type { ModelsKey } from './locales.ts'
import styles from './ModelsSection.module.css'

type Api = NonNullable<ModelsOperations['oauth']>
type Login = ReturnType<Api['login']>
type Frame = Login extends AsyncIterable<infer Item> ? Item : never
type Prompt = Extract<Frame, { id: number; message: string }>
type Notice = Extract<Frame, { kind: 'notice' }>
type Status = 'signed-in' | 'signed-out' | 'unavailable' | 'failed'

interface Props {
  provider: string
  account?: string | undefined
  api: Api
  t: (key: ModelsKey) => string
  disabled: boolean
  subscription?: boolean
  readLimit?: ModelsOperations['readKeyLimit']
  keyOverrides: boolean
  onBusyChange: (busy: boolean) => void
}

/**
 * @param props - provider and private login operations for this editor.
 * @returns account controls only when the Host offers an OAuth login.
 */
export function ModelOAuth({ provider, account, api, t, disabled, subscription, readLimit, keyOverrides, onBusyChange }: Props): ReactNode {
  const target = useMemo(() => account === undefined ? provider : { provider, account }, [provider, account])
  const [status, setStatus] = useState<Status>()
  const [pending, setPending] = useState(false)
  const [notice, setNotice] = useState<Notice>()
  const [prompt, setPrompt] = useState<Prompt>()
  const [answer, setAnswer] = useState('')
  const [failed, setFailed] = useState(false)
  const stream = useRef<Login | undefined>(undefined)
  const active = useRef<AbortController | undefined>(undefined)

  useEffect(() => {
    const controller = new AbortController()
    active.current = controller
    void api.status(target).then((result) => {
      if (!controller.signal.aborted) setStatus(result.ok ? result.value : 'failed')
    }, () => { if (!controller.signal.aborted) setStatus('failed') })
    return () => {
      controller.abort()
      stream.current?.dispose()
    }
  }, [target, api])

  const run = async (): Promise<void> => {
    const owner = active.current
    if (owner === undefined) return
    const cancelled = (): boolean => owner.signal.aborted
    if (cancelled()) return
    setPending(true)
    onBusyChange(true)
    setFailed(false)
    try {
      if (status === 'signed-in') {
        const result = await api.signOut(target)
        if (!cancelled()) {
          if (result.ok) setStatus('signed-out')
          else setFailed(true)
        }
        return
      }
      const login = api.login(target, owner.signal)
      stream.current = login
      for await (const frame of login) {
        if (cancelled()) return
        switch (frame.kind) {
          case 'notice':
            setNotice(previous => frame.url === undefined && previous?.url !== undefined ? previous : frame)
            break
          case 'text':
          case 'secret':
          case 'select':
            setAnswer('')
            setPrompt(frame)
            break
          case 'withdraw':
            setPrompt(current => current?.id === frame.id ? undefined : current)
            setAnswer('')
            break
          case 'authorized': setStatus('signed-in'); return
          case 'cancelled': return
          case 'failed': setFailed(true); return
        }
      }
    } catch (_error) {
      // Login failures can include provider secrets. Only the localized recovery text is safe to show.
      if (!cancelled()) setFailed(true)
    } finally {
      if (!cancelled()) {
        stream.current = undefined
        setNotice(undefined)
        setPrompt(undefined)
        setAnswer('')
        setPending(false)
        onBusyChange(false)
      }
    }
  }

  if (status === undefined || status === 'unavailable') return null
  if (status === 'failed') return <p role="alert" className={styles['error']}>{t('oauthFailure')}</p>
  const signedIn = status === 'signed-in'
  if (provider === 'anthropic' && !signedIn) return null
  const reply = (id: number, value: string): void => {
    try {
      stream.current?.send({ id, value })
    } catch (_error) {
      stream.current?.dispose()
      setFailed(true)
    }
    setPrompt(undefined)
    setAnswer('')
  }
  return (
    <div className={styles['field']}>
      {signedIn && <span role="status">{t('oauthSignedIn')}</span>}
      {signedIn && !keyOverrides && readLimit && !pending && (
        <KeyLimit provider={provider} read={readLimit} disabled={disabled} t={t} />
      )}
      {signedIn && subscription && !keyOverrides && <p className={styles['advancedHint']}>{t('oauthSubscription')}</p>}
      {keyOverrides && <p className={styles['advancedHint']}>{t('oauthOverride')}</p>}
      {pending && !signedIn
        ? <>
          <span role="status">{notice?.message ?? t('oauthWait')}</span>
          {notice?.url !== undefined && URL.canParse(notice.url) && new URL(notice.url).protocol === 'https:' && (
            <a href={notice.url} target="_blank" rel="noopener noreferrer">{t('oauthContinue')}</a>
          )}
          {notice?.code !== undefined && <code>{notice.code}</code>}
          {prompt !== undefined && <>
            <span className={styles['fieldLabel']}>{prompt.message}</span>
            {prompt.kind === 'select'
              ? prompt.options.map(option => (
                <Button key={option.id} variant="outline" onClick={() => { reply(prompt.id, option.id) }}>{option.label}</Button>
              ))
              : <>
                <Input type="password" autoComplete="new-password" aria-label={prompt.message}
                  value={answer} placeholder={prompt.placeholder} onChange={(event) => { setAnswer(event.target.value) }} />
                <Button variant="primary" disabled={answer.trim() === ''} onClick={() => { reply(prompt.id, answer) }}>
                  {t('oauthSubmit')}
                </Button>
              </>}
          </>}
          <Button variant="outline" onClick={() => { stream.current?.dispose() }}>{t('oauthCancel')}</Button>
        </>
        : <div>
          <Button variant="outline" disabled={disabled || pending || (!signedIn && keyOverrides)} onClick={() => { void run() }}>
            {t(signedIn ? 'oauthSignOut' : provider === 'openai-codex' ? 'chatgptLogin' : 'oauthSignIn')}
          </Button>
        </div>}
      {failed && <p role="alert" className={styles['error']}>{t('oauthFailure')}</p>}
    </div>
  )
}
