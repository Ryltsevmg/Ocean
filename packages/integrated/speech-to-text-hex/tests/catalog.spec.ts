/** The HEX catalog publishes picker order, labels, resource estimates, and accepted language hints. */
import { expect, it } from 'vitest'
import { MODEL_IDS, MODELS, modelEntry } from '../src/catalog.ts'
import { PARAKEET_V3_LANGUAGES, WHISPER_LANGUAGES } from '../src/languages.ts'

it('lists supported models in picker order with matching language and resource facts', () => {
  expect(MODEL_IDS).toEqual(['whisper_large_v3_turbo', 'parakeet_v3', 'gigaam_v3', 'sense_voice_small'])
  for (const id of MODEL_IDS) {
    const entry = modelEntry(id)
    expect(entry).toBe(MODELS[id])
    expect(entry.label.length).toBeGreaterThan(0)
    expect(entry.downloadBytes).toBeGreaterThan(0)
    expect(entry.memoryBytes).toBeGreaterThan(0)
    expect(entry.languages).toContain(entry.prepareLanguage)
  }
  expect(modelEntry('whisper_large_v3_turbo').languages).toEqual(['auto', ...WHISPER_LANGUAGES])
  expect(modelEntry('parakeet_v3').languages).toEqual(['auto', ...PARAKEET_V3_LANGUAGES])
  expect(modelEntry('gigaam_v3')).toMatchObject({ label: 'GigaAM v3', languages: ['ru'], prepareLanguage: 'ru' })
  expect(modelEntry('sense_voice_small')).toMatchObject({
    label: 'SenseVoice Small', languages: ['auto', 'zh', 'en', 'yue', 'ja', 'ko'], prepareLanguage: 'auto',
  })
})
