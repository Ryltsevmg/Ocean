/** Late input insertions preserve references, subsequent edits, and undo ownership. */
import { Context } from '@deepseek-ai/cordis'
import { UNDO_COMMAND } from 'lexical'
import { expect, it, vi } from 'vitest'
import { SessionInputShell } from '../src/client/input/facade.ts'

function shell(): SessionInputShell {
  return new SessionInputShell({ actx: new Context(), defaultSink: vi.fn(), commandAttachments: {
    serialize: async () => [], release: () => {}, unsupportedNotice: () => '',
  } })
}

it('inserts text beside an existing reference and undoes only that insertion', async () => {
  const input = shell()
  try {
    input.setDraft('@ref')
    input.insertReference({ source: 'file', ref: 'src/main.ts', label: 'main.ts', clipboardText: '@[main.ts](src/main.ts)' },
      { start: 0, end: 4, draftRev: input.state.getSnapshot().draftRev })
    const original = input.state.getSnapshot()
    expect(input.actions.insertText(' check types', input.actions.captureInsertion())).toBe(true)
    expect(input.state.getSnapshot().draft).toContain('check types')
    expect(input.state.getSnapshot().occurrences).toEqual(original.occurrences)
    input.editor.dispatchCommand(UNDO_COMMAND, undefined)
    await vi.waitFor(() => { expect(input.state.getSnapshot().draft).toBe(original.draft) })
  } finally { input.dispose() }
})

it('refuses results captured before a user edit or after editor disposal', () => {
  const input = shell()
  input.setDraft('before')
  const span = input.actions.captureInsertion()
  input.setDraft('my newer text')
  expect(input.actions.insertText('late voice', span)).toBe(false)
  expect(input.state.getSnapshot().draft).toBe('my newer text')
  const latest = input.actions.captureInsertion()
  input.dispose()
  expect(input.actions.insertText('late voice', latest)).toBe(false)
})

it('appends a note and PNG after previous text and rejects a stale capture before allocating an image', () => {
  const createImageDraft = vi.fn(() => 'capture' as import('../src/client/contract/input.ts').DraftAttachmentId)
  const input = new SessionInputShell({ actx: new Context(), defaultSink: vi.fn(), createImageDraft, commandAttachments: {
    serialize: async () => [], release: vi.fn(), unsupportedNotice: () => '',
  } })
  try {
    const image = new File(['image'], 'page.png', { type: 'image/png' })
    const before = input.actions.captureInsertion()
    input.setDraft('existing')
    expect(input.actions.appendNote?.('note', before.draftRev, image)).toBe(false)
    expect(createImageDraft).not.toHaveBeenCalled()
    expect(input.actions.appendNote?.('note', input.snapshot.draftRev, image)).toBe(true)
    expect(input.snapshot.draft).toBe('existing\nnote')
    expect(input.snapshot.attachmentIds).toEqual(['capture'])
    expect(input.actions.appendNote?.('next', input.snapshot.draftRev)).toBe(true)
    expect(input.snapshot.draft).toBe('existing\nnote\nnext')
  } finally { input.dispose() }
})
