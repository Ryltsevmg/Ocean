// @vitest-environment jsdom
/** Catalog reads preserve draft ownership and discard responses for a previous provider. */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ModelListEditor } from '../src/client/ModelListEditor.tsx'
import type { ModelDiscoveryOutcome, ModelsOperations } from '../src/client/operations.ts'
import { en } from '../src/client/locales.ts'

afterEach(cleanup)

function operations(discoverModels: ModelsOperations['discoverModels']): ModelsOperations {
  return {
    discoverModels,
    storeCredential: vi.fn(),
    removeCredential: vi.fn(),
    writeSettings: vi.fn(),
  }
}

it('ignores a late catalog response after the provider changes', async () => {
  const oldCatalog = Promise.withResolvers<ModelDiscoveryOutcome>()
  const newCatalog = Promise.withResolvers<ModelDiscoveryOutcome>()
  const actions = operations(vi.fn()
    .mockReturnValueOnce(oldCatalog.promise)
    .mockReturnValueOnce(newCatalog.promise))
  const onChange = vi.fn()
  const props = {
    models: [{ id: 'm' }], onChange, operations: actions,
    disabled: false, t: (key: keyof typeof en) => en[key], onBusyChange: () => {},
  }
  const { rerender } = render(<ModelListEditor {...props} catalogProvider="old" probe={{ settingsNs: 'llm-pi-ai', provider: 'old' }} />)
  fireEvent.click(screen.getByRole('button', { name: `${en.modelAdvanced} 1` }))
  expect(screen.getByRole<HTMLInputElement>('checkbox', { name: en.modelInputImage }).disabled).toBe(true)
  rerender(<ModelListEditor {...props} catalogProvider="new" probe={{ settingsNs: 'llm-pi-ai', provider: 'new' }} />)
  await act(async () => { newCatalog.resolve({ kind: 'found', models: [{ id: 'm', inputModalities: ['text', 'image'] }] }) })
  expect(screen.getByRole<HTMLInputElement>('checkbox', { name: en.modelInputImage }).checked).toBe(true)
  await act(async () => { oldCatalog.resolve({ kind: 'found', models: [{ id: 'm', inputModalities: ['text'] }] }) })
  expect(screen.getByRole<HTMLInputElement>('checkbox', { name: en.modelInputImage }).checked).toBe(true)
  expect(onChange).not.toHaveBeenCalled()
})

it('uses provider input defaults for a model absent from the installed catalog', async () => {
  const onChange = vi.fn()
  render(<ModelListEditor
    models={[{ id: 'custom' }]} onChange={onChange} defaultInput={['image']} catalogProvider="openai"
    probe={{ settingsNs: 'llm-pi-ai', provider: 'openai' }} disabled={false} t={key => en[key]} onBusyChange={() => {}}
    operations={operations(() => Promise.resolve({ kind: 'found', models: [] }))}
  />)
  fireEvent.click(screen.getByRole('button', { name: `${en.modelAdvanced} 1` }))
  const text = screen.getByRole<HTMLInputElement>('checkbox', { name: en.modelInputText })
  await waitFor(() => { expect(text.disabled).toBe(false) })
  expect(text.checked).toBe(false)
  fireEvent.click(text)
  expect(onChange).toHaveBeenCalledWith([{ id: 'custom', input: ['text', 'image'] }])
})

it('inherits catalog inputs once an incomplete draft has a model id', async () => {
  const onChange = vi.fn()
  const props = {
    onChange, catalogProvider: 'openai',
    probe: { settingsNs: 'llm-pi-ai', provider: 'openai' },
    disabled: false, t: (key: keyof typeof en) => en[key], onBusyChange: () => {},
    operations: operations(() => Promise.resolve({
      kind: 'found', models: [{ id: 'vision', inputModalities: ['text', 'image'] }],
    })),
  }
  const { rerender } = render(<ModelListEditor {...props} models={[{}]} />)
  fireEvent.click(screen.getByRole('button', { name: `${en.modelAdvanced} 1` }))
  const image = screen.getByRole<HTMLInputElement>('checkbox', { name: en.modelInputImage })
  await waitFor(() => { expect(image.disabled).toBe(false) })
  expect(screen.getByRole<HTMLInputElement>('checkbox', { name: en.modelInputText }).checked).toBe(true)
  expect(image.checked).toBe(false)
  expect(onChange).not.toHaveBeenCalled()

  const id = screen.getByLabelText<HTMLInputElement>(`${en.modelId} 1`)
  expect(id.value).toBe('')
  fireEvent.change(id, { target: { value: 'vision' } })
  expect(onChange).toHaveBeenCalledExactlyOnceWith([{ id: 'vision' }])
  rerender(<ModelListEditor {...props} models={[{ id: 'vision' }]} />)
  expect(image.checked).toBe(true)
  expect(onChange).toHaveBeenCalledTimes(1)
})

it('restores inherited image input after a failed catalog read is retried manually', async () => {
  const discover = vi.fn<ModelsOperations['discoverModels']>()
    .mockResolvedValueOnce({ kind: 'refused', message: 'Catalog unavailable' })
    .mockResolvedValueOnce({ kind: 'found', models: [{ id: 'vision', inputModalities: ['text', 'image'] }] })
  const onChange = vi.fn()
  render(<ModelListEditor
    models={[{ id: 'vision' }]} onChange={onChange} catalogProvider="openai"
    probe={{ settingsNs: 'llm-pi-ai', provider: 'openai' }} disabled={false} t={key => en[key]} onBusyChange={() => {}}
    operations={operations(discover)}
  />)
  await screen.findByText('Catalog unavailable')
  fireEvent.click(screen.getByRole('button', { name: `${en.modelAdvanced} 1` }))
  const image = screen.getByRole<HTMLInputElement>('checkbox', { name: en.modelInputImage })
  expect(image.checked).toBe(false)

  fireEvent.click(screen.getByRole('button', { name: en.fetchModels }))
  const picker = await screen.findByRole('dialog', { name: en.fetchTitle })
  fireEvent.click(within(picker).getByRole('button', { name: en.cancel }))
  expect(image.checked).toBe(true)
  expect(screen.queryByText('Catalog unavailable')).toBeNull()
  expect(discover).toHaveBeenCalledTimes(2)
  expect(onChange).not.toHaveBeenCalled()
})

it('adds live candidates to the local picker without changing the configured selection', async () => {
  const onChange = vi.fn()
  const discover = vi.fn<ModelsOperations['discoverModels']>(async (_ns, request) => ({
    kind: 'found', models: request.refreshCatalog
      ? [{ id: 'new', inputModalities: ['text', 'image'], reasoningEfforts: { high: 'high' }, cost: { input: 1, output: 2 } }, { id: 'stored', name: 'Duplicate', supportsTools: true }]
      : [{ id: 'stored', name: 'Installed' }],
  }))
  render(<ModelListEditor
    models={[{ id: 'stored', contextWindow: 42 }]} onChange={onChange} catalogProvider="zai" refreshSaved
    probe={{ settingsNs: 'llm-pi-ai', provider: 'zai' }} disabled={false} t={key => en[key]} onBusyChange={() => {}}
    operations={operations(discover)}
  />)
  await waitFor(() => { expect(discover).toHaveBeenCalledWith('llm-pi-ai', { provider: 'zai', refreshCatalog: true }) })
  expect(onChange).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: en.fetchModels }))
  const picker = within(await screen.findByRole('dialog', { name: en.fetchTitle }))
  expect(picker.getAllByRole('checkbox')).toHaveLength(2)
  expect(picker.getByRole('checkbox', { name: 'stored', description: en.toolsSupported })).toBeTruthy()
  const fresh = picker.getByRole('checkbox', {
    name: 'new', description: `${en.modelReasoning} high ${en.pricePerMillion} 1 / 2`,
  })
  fireEvent.click(fresh)
  fireEvent.click(picker.getByRole('button', { name: en.fetchAdopt }))
  expect(onChange).toHaveBeenCalledWith([{ id: 'stored', contextWindow: 42 }, { id: 'new', input: ['text', 'image'], reasoningEfforts: { high: 'high' } }])
})

it('keeps local candidates available when a live catalog is unavailable', async () => {
  render(<ModelListEditor
    models={[]} onChange={vi.fn()} catalogProvider="zai" refreshSaved
    probe={{ settingsNs: 'llm-pi-ai', provider: 'zai' }} disabled={false} t={key => en[key]} onBusyChange={() => {}}
    operations={operations(async (_ns, request) => request.refreshCatalog
      ? { kind: 'refused', message: 'offline' } : { kind: 'found', models: [{ id: 'stored' }] })}
  />)
  fireEvent.click(screen.getByRole('button', { name: en.fetchModels }))
  const picker = within(await screen.findByRole('dialog', { name: en.fetchTitle }))
  expect(await picker.findByText(en.catalogFallback)).toBeTruthy()
  expect(picker.getByRole('checkbox', { name: /stored/ })).toBeTruthy()
})

it('ignores a refreshed saved catalog that settles after unmount', async () => {
  const gate = Promise.withResolvers<ModelDiscoveryOutcome>()
  const discover = vi.fn<ModelsOperations['discoverModels']>()
    .mockResolvedValueOnce({ kind: 'found', models: [{ id: 'stored' }] })
    .mockReturnValueOnce(gate.promise)
  const view = render(<ModelListEditor
    models={[{ id: 'stored' }]} onChange={vi.fn()} catalogProvider="zai" refreshSaved
    probe={{ settingsNs: 'llm-pi-ai', provider: 'zai' }} disabled={false} t={key => en[key]} onBusyChange={() => {}}
    operations={operations(discover)}
  />)
  await waitFor(() => { expect(discover).toHaveBeenCalledTimes(2) })
  view.unmount()
  await act(async () => { gate.resolve({ kind: 'found', models: [{ id: 'stored', name: 'Late' }] }); await gate.promise })
})

it('merges live prices onto inherited candidates without dropping the local row', async () => {
  const discover = vi.fn<ModelsOperations['discoverModels']>(async (_ns, request) => ({
    kind: 'found',
    models: request.refreshCatalog
      ? [{ id: 'stored', name: 'Live stored', cost: { input: 3, output: 4 } }]
      : [{ id: 'stored', name: 'Installed' }],
  }))
  render(<ModelListEditor
    models={[{ id: 'stored', contextWindow: 42 }]} onChange={vi.fn()} catalogProvider="zai" refreshSaved
    probe={{ settingsNs: 'llm-pi-ai', provider: 'zai' }} disabled={false} t={key => en[key]} onBusyChange={() => {}}
    operations={operations(discover)}
  />)
  await waitFor(() => { expect(discover).toHaveBeenCalledWith('llm-pi-ai', { provider: 'zai', refreshCatalog: true }) })
  fireEvent.click(screen.getByRole('button', { name: en.fetchModels }))
  const picker = within(await screen.findByRole('dialog', { name: en.fetchTitle }))
  expect(picker.getByRole('checkbox', {
    name: 'stored', description: `${en.pricePerMillion} 3 / 4`.replace(/^/, ''),
  })).toBeTruthy()
})
