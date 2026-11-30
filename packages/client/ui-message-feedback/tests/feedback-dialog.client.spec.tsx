// @vitest-environment jsdom
/**
 * FeedbackDialog rendering: the modal shows the seven category chips, the
 * detail box, and the hint while a target is open; a chip toggles the
 * category through the injected verb; Submit routes to the controller and
 * stays enabled with an empty draft; a failure code renders a warning toast;
 * and the acknowledgement toast mounts from the toast sequence and retires
 * through dismissToast once its fade completes.
 */
import { useState, useSyncExternalStore } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { makeTranslate } from '@ocean/ocean-client-test-runtime'
import { zh as commonZh } from '@ocean/ocean-client-locale/src/locales/zh.ts'
import { FEEDBACK_CATEGORIES } from '@ocean/ocean-command-feedback'
import { FeedbackDialog } from '../src/client/FeedbackDialog.tsx'
import type { FeedbackDialogState } from '../src/client/dialog.ts'
import { de, en, es, fr, ja, pt, ru, zh } from '../src/client/locales.ts'

afterEach(cleanup)

const t = makeTranslate(zh, commonZh)

/** Render the entry over a fixed state and recording verbs. */
function mount(overrides: Partial<FeedbackDialogState> = {}) {
  const state: FeedbackDialogState = {
    target: { kind: 'session' }, category: null, text: '', submitting: false, failure: null, toast: 0,
    ...overrides,
  }
  const verbs = {
    edit: vi.fn(),
    submit: vi.fn(() => Promise.resolve()),
    dismiss: vi.fn(),
    dismissFailure: vi.fn(),
    dismissToast: vi.fn(),
  }
  const useDialog = (<T,>(select: (v: FeedbackDialogState) => T): T =>
    useSyncExternalStore(() => () => {}, () => select(state))) as never
  const props = { useDialog, ...verbs, t } as Parameters<typeof FeedbackDialog>[0]
  return { ...render(<FeedbackDialog {...props} />), ...verbs }
}

describe('FeedbackDialog', () => {
  it('owns the conditional feedback disclosure in its local dictionaries', () => {
    expect(zh['dialog.hint']).toBe('反馈会保存在会话中。根据设置和使用的服务，反馈和会话日志可能会被发送。')
    expect(en['dialog.hint']).toBe('Feedback is saved in the session. Depending on settings and the service used, feedback and the conversation log may be sent.')
    expect(ja['dialog.hint']).toBe('フィードバックはセッションに保存されます。設定と使用するサービスによっては、フィードバックと会話ログが送信される場合があります。')
    expect(es['dialog.hint']).toBe('Los comentarios se guardan en la sesión. Según la configuración y el servicio utilizado, los comentarios y el registro de la conversación pueden enviarse.')
    expect(fr['dialog.hint']).toBe('Les commentaires sont enregistrés dans la session. Selon les paramètres et le service utilisé, les commentaires et le journal de conversation peuvent être envoyés.')
    expect(de['dialog.hint']).toBe('Feedback wird in der Sitzung gespeichert. Abhängig von den Einstellungen und dem verwendeten Dienst können Feedback und Gesprächsprotokoll gesendet werden.')
    expect(ru['dialog.hint']).toBe('Отзыв сохраняется в сессии. В зависимости от настроек и используемого сервиса отзыв и журнал разговора могут передаваться.')
    expect(pt['dialog.hint']).toBe('O feedback é salvo na sessão. Dependendo das configurações e do serviço utilizado, o feedback e o registro da conversa podem ser enviados.')
    expect(zh['category.service-stability']).toBe('稳定性和速度')
    expect(en['category.service-stability']).toBe('Stability and speed')
  })

  it('renders nothing but the probe while closed with no toast', () => {
    const ui = mount({ target: null })

    expect(ui.queryByRole('dialog')).toBeNull()
    expect(ui.queryByRole('alert')).toBeNull()
  })

  it('shows every category, the detail box with the hint, and an enabled Submit for an empty draft', () => {
    const ui = mount()

    const dialog = ui.getByRole('dialog', { name: zh['dialog.title'] })
    expect(dialog).toBeTruthy()
    const chips = ui.getByRole('group', { name: zh['dialog.categories'] }).querySelectorAll('button')
    expect([...chips].map(chip => chip.textContent)).toEqual(
      FEEDBACK_CATEGORIES.map(category => zh[`category.${category}`]),
    )
    const details = ui.getByRole('textbox', { name: zh['dialog.detail'], description: zh['dialog.hint'] })
    expect(details.hasAttribute('placeholder')).toBe(false)
    expect(ui.getAllByText(zh['dialog.hint'])).toHaveLength(1)
    expect(ui.getByRole('button', { name: commonZh.submit }).hasAttribute('disabled')).toBe(false)
  })

  it('keeps the disclosure visible and associated as the draft changes', () => {
    function EditableDialog() {
      const [state, setState] = useState<FeedbackDialogState>({
        target: { kind: 'session' }, category: null, text: '', submitting: false, failure: null, toast: 0,
      })
      const useDialog = <T,>(select: (value: FeedbackDialogState) => T): T => select(state)
      return <FeedbackDialog useDialog={useDialog} edit={(draft) => { setState(value => ({ ...value, ...draft })) }}
        submit={async () => {}} dismiss={() => {}} dismissFailure={() => {}} dismissToast={() => {}} t={t} />
    }
    const ui = render(<EditableDialog />)
    const details = ui.getByRole('textbox', { name: zh['dialog.detail'], description: zh['dialog.hint'] })
    fireEvent.change(details, { target: { value: 'typed feedback' } })
    expect((details as HTMLTextAreaElement).value).toBe('typed feedback')
    expect(ui.getByRole('textbox', { name: zh['dialog.detail'], description: zh['dialog.hint'] })).toBe(details)
    expect(ui.getAllByText(zh['dialog.hint'])).toHaveLength(1)
    expect(details.hasAttribute('placeholder')).toBe(false)
  })

  it('associates each dialog with its own disclosure', () => {
    mount()
    const ui = mount({ text: 'draft' })
    const dialogs = ui.getAllByRole('dialog', { name: zh['dialog.title'] })
    const ids = dialogs.map((dialog) => {
      const field = dialog.querySelector('textarea')!
      const hint = dialog.querySelector('p')!
      expect(hint.textContent).toBe(zh['dialog.hint'])
      expect(field.getAttribute('aria-describedby')).toBe(hint.id)
      return hint.id
    })
    expect(ids).toHaveLength(2)
    expect(ids[0]).not.toBe(ids[1])
  })

  it('selects a chip, and clears it when the selected chip is clicked again', () => {
    const ui = mount({ category: 'task-result' })

    const chips = ui.getByRole('group', { name: zh['dialog.categories'] }).querySelectorAll('button')
    expect(chips[0]?.getAttribute('aria-pressed')).toBe('true')
    expect(chips[1]?.getAttribute('aria-pressed')).toBe('false')

    fireEvent.click(chips[1]!)
    expect(ui.edit).toHaveBeenLastCalledWith({ category: 'instruction-following' })
    fireEvent.click(chips[0]!)
    expect(ui.edit).toHaveBeenLastCalledWith({ category: null })
  })

  it('forwards typing, submits, and closes through the injected verbs', () => {
    const ui = mount({ text: 'draft' })

    const details = ui.getByRole('textbox', { name: zh['dialog.detail'], description: zh['dialog.hint'] })
    expect((details as HTMLTextAreaElement).value).toBe('draft')
    fireEvent.change(details, { target: { value: 'draft more' } })
    expect(ui.edit).toHaveBeenCalledWith({ text: 'draft more' })
    expect(ui.getByRole('textbox', { name: zh['dialog.detail'], description: zh['dialog.hint'] })).toBe(details)
    expect(ui.getAllByText(zh['dialog.hint'])).toHaveLength(1)

    fireEvent.click(ui.getByRole('button', { name: commonZh.submit }))
    expect(ui.submit).toHaveBeenCalledTimes(1)

    fireEvent.click(ui.getByRole('button', { name: commonZh.close }))
    expect(ui.dismiss).toHaveBeenCalledTimes(1)
  })

  it('disables Submit and the chips while a submission is in flight', () => {
    const ui = mount({ submitting: true })

    expect(ui.getByRole('button', { name: commonZh.submitting }).hasAttribute('disabled')).toBe(true)
    const chips = ui.getByRole('group', { name: zh['dialog.categories'] }).querySelectorAll('button')
    expect([...chips].every(chip => chip.hasAttribute('disabled'))).toBe(true)
  })

  it('renders submission failures as toasts outside the dialog', () => {
    const conflict = mount({ failure: 'version-conflict' })
    const conflictToast = conflict.getByRole('alert')
    expect(conflictToast.textContent).toBe(zh['error.conflict'])
    expect(conflict.getByRole('dialog').contains(conflictToast)).toBe(false)
    cleanup()

    const oversized = mount({ failure: 'note-too-large' })
    expect(oversized.getByRole('alert').textContent).toBe(zh['error.noteTooLarge'])
    cleanup()

    const other = mount({ failure: 'session-not-found' })
    expect(other.getByRole('alert').textContent).toBe(zh['error.generic'])
  })

  it('retires a submission-failure toast after its extended hold', () => {
    vi.useFakeTimers()
    try {
      const ui = mount({ failure: 'version-conflict' })

      act(() => { vi.advanceTimersByTime(7000) })

      expect(ui.dismissFailure).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('retires the toast when the entry unmounts, so a Session switch does not replay it', () => {
    const ui = mount({ target: null, toast: 3 })

    ui.unmount()

    expect(ui.dismissToast).toHaveBeenCalledWith(3)
  })

  it('shows the acknowledgement toast and retires it after the fade', () => {
    vi.useFakeTimers()
    try {
      const ui = mount({ target: null, toast: 3 })

      expect(ui.getByRole('alert').textContent).toBe(zh['toast.recorded'])
      act(() => { vi.advanceTimersByTime(4000) })
      expect(ui.dismissToast).toHaveBeenCalledWith(3)
    } finally {
      vi.useRealTimers()
    }
  })
})
