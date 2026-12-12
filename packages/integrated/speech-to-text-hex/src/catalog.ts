/** Model identities and resource facts offered by the managed HEX service. */
import { PARAKEET_V3_LANGUAGES, WHISPER_LANGUAGES } from './languages.ts'

/** HEX model ids this provider can select; the host verifies the catalog still offers the id. */
export type HexModelId = 'whisper_large_v3_turbo' | 'parakeet_v3' | 'gigaam_v3' | 'sense_voice_small'

/** One supported model's presentation facts and readiness requirements. */
export interface HexModelEntry {
  /** Card and provider name. */
  readonly label: string
  /** Pinned model bytes reported by HEX's catalog; used for disk and progress estimates. */
  readonly downloadBytes: number
  /** Approximate resident memory once the model is warm. */
  readonly memoryBytes: number
  /** Language hints accepted for this model; always includes `auto` when detection is supported. */
  readonly languages: readonly string[]
  /** Hint sent to preparation so readiness metadata names the language the provider expects. */
  readonly prepareLanguage: string
}

/** Supported models in picker order. */
export const MODELS: Readonly<Record<HexModelId, HexModelEntry>> = {
  whisper_large_v3_turbo: {
    label: 'Whisper large-v3-turbo', downloadBytes: 886_381_824, memoryBytes: 2_000_000_000,
    languages: ['auto', ...WHISPER_LANGUAGES], prepareLanguage: 'auto',
  },
  parakeet_v3: {
    label: 'Parakeet v3', downloadBytes: 739_508_576, memoryBytes: 1_500_000_000,
    languages: ['auto', ...PARAKEET_V3_LANGUAGES], prepareLanguage: 'auto',
  },
  gigaam_v3: {
    label: 'GigaAM v3', downloadBytes: 273_724_832, memoryBytes: 1_000_000_000,
    languages: ['ru'], prepareLanguage: 'ru',
  },
  sense_voice_small: {
    label: 'SenseVoice Small', downloadBytes: 252_684_608, memoryBytes: 1_000_000_000,
    languages: ['auto', 'zh', 'en', 'yue', 'ja', 'ko'], prepareLanguage: 'auto',
  },
}

/** Model ids in picker order. */
export const MODEL_IDS = Object.keys(MODELS) as readonly HexModelId[]

/**
 * Read one supported model's facts.
 * @param id - configured model identity.
 * @returns the catalog entry.
 */
export function modelEntry(id: HexModelId): HexModelEntry { return MODELS[id] }
