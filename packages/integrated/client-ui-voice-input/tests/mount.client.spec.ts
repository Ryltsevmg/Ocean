// @vitest-environment jsdom
/** The optional namespace and microphone ownership follow Client plugin disposal. */
import assert from 'node:assert/strict'
import { Context, Service } from '@deepseek-ai/cordis'
import { LocaleRuntime } from '@ocean/ocean-client-locale/client'
import { SlotRegistry } from '@ocean/ocean-client-ui-renderer/client'
import type { SpeechProviderId } from '@ocean/ocean-experimental-speech-to-text/types'
import { RemoteError, type TypertRemoteContribution } from '@ocean/ocean-typert-protocol'
import { afterEach, expect, it, vi } from 'vitest'
import { createSnapshotStore } from '@ocean/ocean-client-store'
import { mountVoiceInput, inject } from '../src/client/mount.ts'
import { apply as hostApply } from '../src/index.ts'
import { VoiceInput, type VoiceInputInjected } from '../src/client/VoiceInput.tsx'
import { VoicePreparation } from '../src/client/PreparationCard.tsx'
import { en, zh } from '../src/client/locales.ts'
import { Recording } from '../src/client/audio.ts'
import { captureFixture } from './audio-fixture.client.ts'

const REMOTE: TypertRemoteContribution = {
  package: '@ocean/ocean-experimental-api-speech-to-text',
  descriptors: [],
}

vi.mock('../src/client/readiness.ts', () => ({ observeReadiness: () => ({
  state: createSnapshotStore({ catalog: null, connected: true, error: null }), dispose: async () => {},
}) }))

afterEach(() => {
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

/** Narrow the erased registry payload before exercising its registered actions. */
function assertVoiceActions(value: Record<string, unknown>): asserts value is Record<string, unknown> & VoiceInputInjected {
  assert(typeof value.registerDictation === 'function')
  assert(typeof value.createRecording === 'function')
  assert(typeof value.selectMicrophone === 'function')
  assert(typeof value.configure === 'function')
  assert(typeof value.prepare === 'function')
  assert(typeof value.cancelPreparation === 'function')
  assert(typeof value.transcribe === 'function')
  assert(typeof value.hooks === 'object' && value.hooks !== null)
}

async function fixture(fail = false) {
  const ctx = new Context(), unmount = vi.fn(async () => {})
  class Remote extends Service {
    constructor() { super(ctx, 'remote') }
    async $mount(contribution: TypertRemoteContribution) {
      expect(contribution).toBe(REMOTE)
      return unmount
    }
  }
  new Remote()
  const configure = vi.fn(async () => ({ ok: true, value: {} }))
  const prepare = vi.fn(async () => ({ ok: true, value: {} }))
  const cancelPreparation = vi.fn(async () => ({ ok: true, value: {} }))
  const transcribe = vi.fn(async () => ({ ok: true, value: {} }))
  ctx.provide('remote.speech', { configure, prepare, cancelPreparation, transcribe })
  ctx.provide('locale', new LocaleRuntime(ctx))
  await ctx.plugin(SlotRegistry)
  ctx.slots.register({ name: 'root', children: {
    'conversation.input.activity': { kind: 'single', scope: 'session' },
    'settings.section': { kind: 'list', scope: 'root' },
  } } as never,
  () => null)
  if (fail) vi.spyOn(ctx.slots, 'inject').mockImplementationOnce(() => { throw new Error('slot failed') })
  return { ctx, unmount, configure, prepare, cancelPreparation, transcribe }
}

async function mount(b: Awaited<ReturnType<typeof fixture>>) {
  const fiber = b.ctx.plugin({ inject: [...inject], apply: ctx => mountVoiceInput(ctx, REMOTE) })
  await fiber
  return fiber
}

it('exports a no-op host marker apply', () => {
  expect(() => { hostApply() }).not.toThrow()
})

it('registers the composer activity and Settings section with shared actions', async () => {
  const b = await fixture()
  try {
    await mount(b)
    const activity = b.ctx.slots.entries('conversation.input.activity').find(item => item.component === VoiceInput)
    const section = b.ctx.slots.entries('settings.section').find(item => item.component === VoicePreparation)
    expect(activity).toMatchObject({ locale: 'voice-input' })
    expect(section).toMatchObject({ options: { id: 'voice-input', order: 16 }, locale: 'voice-input' })
    const label = section?.options.label
    expect([en.nav, zh.nav]).toContain(typeof label === 'function' ? label() : label)
    const actions = activity!.inject!()
    assertVoiceActions(actions)
    expect(section!.inject!()).toBe(actions)
    expect(actions.hooks.microphoneDevice.getSnapshot()).toEqual({ id: '', label: '' })
    expect(actions.hooks.speechReadiness.getSnapshot()).toEqual({ catalog: null, connected: true, error: null })
    expect(b.ctx.slots.entries('plugins.bundle.activation')).toHaveLength(0)
  } finally {
    await b.ctx.fiber.dispose()
  }
})

it('withdraws its Remote, localized slots and microphone captures on disposal', async () => {
  const b = await fixture()
  try {
    const fiber = await mount(b)
    const entry = b.ctx.slots.entries('conversation.input.activity').find(item => item.component === VoiceInput)
    expect(entry).toMatchObject({ locale: 'voice-input' })
    const actions = entry!.inject!()
    assertVoiceActions(actions)
    actions.selectMicrophone({ id: 'usb', label: 'USB microphone' })
    expect(actions.hooks.microphoneDevice.getSnapshot()).toEqual({ id: 'usb', label: 'USB microphone' })
    const finished = actions.createRecording()
    assert(finished instanceof Recording)
    await finished.dispose()
    const pending = actions.createRecording()
    assert(pending instanceof Recording)
    const dispose = vi.spyOn(pending, 'dispose')
    await actions.configure({ language: 'zh' })
    await actions.prepare('local' as SpeechProviderId)
    await actions.prepare('local' as SpeechProviderId, { downloadSource: 'https://hf-mirror.com' })
    expect(b.prepare).toHaveBeenLastCalledWith('local', { downloadSource: 'https://hf-mirror.com' })
    await actions.cancelPreparation('local' as SpeechProviderId)
    const section = b.ctx.slots.entries('settings.section')[0]!
    expect(section.locale).toBe('voice-input')
    const injected = section.inject!()
    expect(injected).toBe(actions)
    expect(injected.hooks).toBe(actions.hooks)
    const failure = { ok: false, error: new RemoteError('gateway/internal', 'offline', {}) }
    b.configure.mockResolvedValueOnce(failure as never)
    b.prepare.mockResolvedValueOnce(failure as never)
    b.cancelPreparation.mockResolvedValueOnce(failure as never)
    await expect(actions.configure({ language: 'en' })).rejects.toThrow('offline')
    await expect(actions.prepare('local' as SpeechProviderId)).rejects.toThrow('offline')
    await expect(actions.cancelPreparation('local' as SpeechProviderId)).rejects.toThrow('offline')
    const request = { providerId: 'local' as SpeechProviderId, audioBase64: '' }, signal = new AbortController().signal
    await actions.transcribe(request, signal)
    expect(b.configure).toHaveBeenCalledTimes(2)
    expect(b.transcribe).toHaveBeenCalledWith(request, signal)
    const unregister = actions.registerDictation({ anchor: () => null, start: () => undefined })
    expect(typeof unregister).toBe('function')
    unregister()
    await fiber.dispose()
    expect(dispose).toHaveBeenCalledOnce()
    expect(b.ctx.slots.entries('conversation.input.activity')).toHaveLength(0)
    expect(b.ctx.slots.entries('settings.section')).toHaveLength(0)
    expect(b.unmount).toHaveBeenCalledOnce()
  } finally { await b.ctx.fiber.dispose() }
})

it('rolls back the Remote contribution when the slot registration fails', async () => {
  const b = await fixture(true)
  try {
    await expect(mountVoiceInput(b.ctx, REMOTE)).rejects.toThrow('slot failed')
    expect(b.unmount).toHaveBeenCalledOnce()
  } finally { await b.ctx.fiber.dispose() }
})

it('routes the modifier chord through the shared dictation registry', async () => {
  const b = await fixture()
  try {
    const fiber = await mount(b)
    const entry = b.ctx.slots.entries('conversation.input.activity').find(item => item.component === VoiceInput)!
    const actions = entry.inject!()
    assertVoiceActions(actions)
    const anchor = document.createElement('div')
    document.body.append(anchor)
    const rect = new DOMRect(0, 0, 10, 10)
    vi.spyOn(anchor, 'getClientRects').mockReturnValue(Object.assign([rect], { item: (index: number) => index === 0 ? rect : null }))
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    const finish = vi.fn(), cancel = vi.fn(), start = vi.fn(() => ({ finish, cancel }))
    const unregister = actions.registerDictation({ anchor: () => anchor, start })
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'AltLeft' }))
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'AltRight' }))
    expect(start).toHaveBeenCalledOnce()
    window.dispatchEvent(new KeyboardEvent('keyup', { code: 'AltRight' }))
    expect(finish).toHaveBeenCalledOnce()
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'AltLeft' }))
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'AltRight' }))
    window.dispatchEvent(new Event('blur'))
    expect(cancel).toHaveBeenCalledOnce()
    unregister()
    await fiber.dispose()
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'AltLeft' }))
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'AltRight' }))
    expect(start).toHaveBeenCalledTimes(2)
  } finally { await b.ctx.fiber.dispose() }
})

it('joins the same audio closure when cancellation overlaps Client plugin withdrawal', async () => {
  const b = await fixture(), audio = captureFixture(), closing = Promise.withResolvers<undefined>()
  audio.close.mockReturnValueOnce(closing.promise)
  let cancelled: Promise<void> | undefined, removed: Promise<void> | undefined
  try {
    const fiber = b.ctx.plugin({ inject: [...inject], apply: ctx => mountVoiceInput(ctx, REMOTE) })
    await fiber
    const entry = b.ctx.slots.entries('conversation.input.activity').find(item => item.component === VoiceInput)!
    const actions = entry.inject!()
    assertVoiceActions(actions)
    actions.selectMicrophone({ id: 'usb', label: 'USB microphone' })
    expect(actions.hooks.microphoneDevice.getSnapshot()).toEqual({ id: 'usb', label: 'USB microphone' })
    const recording = actions.createRecording()
    assert(recording instanceof Recording)
    await recording.start()
    expect(audio.getUserMedia.mock.calls.at(-1)?.[0].audio).toMatchObject({ deviceId: { exact: 'usb' } })
    cancelled = recording.dispose()
    const originalDispose = recording.dispose.bind(recording), joined = Promise.withResolvers<{ pending: Promise<void> }>()
    vi.spyOn(recording, 'dispose').mockImplementationOnce(() => {
      const pending = originalDispose()
      joined.resolve({ pending })
      return pending
    })
    removed = fiber.dispose()
    const { pending } = await joined.promise
    expect(pending).toBe(cancelled)
    expect(b.unmount).not.toHaveBeenCalled()
    closing.resolve(undefined)
    await cancelled; await removed
    expect(audio.close).toHaveBeenCalledOnce()
    expect(b.unmount).toHaveBeenCalledOnce()
  } finally {
    closing.resolve(undefined)
    try { await cancelled; await removed } finally {
      try { await b.ctx.fiber.dispose() } finally { vi.unstubAllGlobals() }
    }
  }
})
