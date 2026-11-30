import { describe, expect, it } from 'vitest'
import { clientSourceRoot, findUiI18nViolations } from './verify-client-ui-i18n.ts'

function messages(source: string): string[] {
  return findUiI18nViolations('packages/client/ui-example/src/client/View.tsx', source)
    .map(violation => violation.text)
}

describe('Client UI i18n source check', () => {
  it('rejects direct JSX copy and copy-bearing attributes', () => {
    expect(messages(`
      const View = ({ ready }: { ready: boolean }) => <section aria-label="Overview">
        <span>Hard-coded text</span>
        <input placeholder={ready ? 'Search now' : ` + "`Wait ${'${ready}'}`" + `} />
        <div runningSummary="Still working" />
      </section>
    `)).toEqual(['Overview', 'Hard-coded text', 'Search now', 'Wait', 'Still working'])
  })

  it('rejects copy kept in label data and copy helper returns', () => {
    expect(messages(`
      const TABS = [{ id: 'summary', label: 'Summary' }]
      function statusLabel(status: string): string {
        if (status === 'done') return 'Complete'
        return 'Still running'
      }
      function duration(): string { return 'Not recorded' }
      function mode(): string { return 'compact' }
      function displayFailureMessage(): string { return 'API key is invalid' }
      const emptySummary = 'Nothing to show'
      function Dialog({ closeLabel = 'Close dialog' }: { closeLabel?: string }) { return closeLabel }
    `)).toEqual([
      'Summary', 'Complete', 'Still running', 'Not recorded', 'API key is invalid',
      'Nothing to show', 'Close dialog',
    ])
  })

  it('normalizes native separators before deriving a Client source root', () => {
    expect(clientSourceRoot('packages/extensions/sample/src/client/View.tsx'))
      .toBe('packages/extensions/sample/src/client')
    expect(clientSourceRoot('packages\\extensions\\sample\\src\\client\\View.tsx'))
      .toBe('packages/extensions/sample/src/client')
    expect(clientSourceRoot('packages/extensions/sample/src/server/index.ts')).toBeUndefined()
  })

  it('accepts translated copy, dynamic values, structural attributes, and language tokens', () => {
    expect(messages(`
      const View = ({ t, value }: { t: (key: string) => string; value: string }) => (
        <section className="root" role="region" aria-label={t('overview')}>
          <span>{t('status.complete')}</span>
          <code>null</code>
          {value === 'pending' && <output>{value}</output>}
          <output>{value}</output>
        </section>
      )
    `)).toEqual([])
  })

  it('does not inspect locale dictionary owners', () => {
    expect(findUiI18nViolations(
      'packages/client/ui-example/src/client/locales.ts',
      'export const en = { title: "Hard-coded by design" }',
    )).toEqual([])
  })

  it('exempts only the desktop protocol device label declaration', () => {
    const declaration = "const DEVICE_LABEL_FALLBACK = 'Ocean Desktop'"
    for (const file of ['apps/desktop/src/main.ts', 'apps\\desktop\\src\\main.ts']) {
      expect(findUiI18nViolations(file, declaration)).toEqual([])
    }
    for (const file of ['apps/desktop/src/other.ts', 'apps/desktop/src/main.tsx', 'other/apps/desktop/src/main.ts']) {
      expect(findUiI18nViolations(file, declaration).map(row => row.text)).toEqual(['Ocean Desktop'])
    }
    for (const [source, expected] of [
      ["function f() { const DEVICE_LABEL_FALLBACK = 'Ocean Desktop' }", ['Ocean Desktop']],
      ["const DEVICE_LABEL_FALLBACK = ready ? 'Ocean Desktop' : 'Other device'", ['Ocean Desktop', 'Other device']],
      ["const DEVICE_LABEL_FALLBACK = 'Other device'", ['Other device']],
      ["let DEVICE_LABEL_FALLBACK = 'Ocean Desktop'", ['Ocean Desktop']],
      ["const DEVICE_LABEL_FALLBACK = 'Ocean Desktop', other = 1", ['Ocean Desktop']],
      ['const DEVICE_LABEL_FALLBACK = `Ocean Desktop`', ['Ocean Desktop']],
      ['const DEVICE_LABEL_FALLBACK = "Ocean Desktop"', ['Ocean Desktop']],
    ] as const) {
      expect(findUiI18nViolations('apps/desktop/src/main.ts', source).map(row => row.text)).toEqual(expected)
    }
    expect(findUiI18nViolations('apps/desktop/src/main.ts', `
      const OTHER_LABEL_FALLBACK = 'Other device'
      const settings = { DEVICE_LABEL_FALLBACK: 'Object label', label: 'Visible label' }
      const { label = 'Default label' } = settings
    `).map(row => row.text)).toEqual(['Other device', 'Object label', 'Visible label', 'Default label'])
    expect(findUiI18nViolations('apps/desktop/src/main.tsx', `
      const view = <div label="JSX label">JSX text</div>
    `).map(row => row.text)).toEqual(['JSX label', 'JSX text'])
  })

  it('rejects Electron dialog, title, prompt, and DOM copy outside locale owners', () => {
    const source = `
      dialog.showMessageBox({ title: 'Update available', message: 'Install it now?' })
      window.setTitle('Desktop plugins')
      window.prompt('Target version')
      status.textContent = 'Finished'
    `
    expect(findUiI18nViolations('apps/desktop/src/main.ts', source).map(row => row.text)).toEqual([
      'Update available',
      'Install it now?',
      'Desktop plugins',
      'Target version',
      'Finished',
    ])
  })
})
