/** Deployment configuration for the managed HEX local transcription service. */
import z from '@deepseek-ai/schemastery'
import { MAX_TIMER_DELAY_MS } from '@ocean/ocean-timeout'
import type { HexModelId } from './catalog.ts'

/** Default executable: the CLI inside the macOS application bundle; `hex` on other platforms. */
const defaultExecutable = process.platform === 'darwin' ? '/Applications/Hex.app/Contents/MacOS/hex' : 'hex'

/** Local runtime, inference, and download settings. */
export interface Config {
  /** Unique registration id; consumers select this exact id. */
  providerId: string
  /** HEX executable launched as `service --embedded`; an absolute path is recommended. */
  executable: string
  /** Catalog model this provider prepares and transcribes with. */
  model: HexModelId
  /** Forward proxy for the helper's model download; omitted keeps the inherited proxy environment. */
  proxyUrl?: string | undefined
  /** Deadline for the helper's readiness handshake. */
  startTimeoutMs: number
  /** Deadline for model preparation, including the model download. */
  prepareTimeoutMs: number
  /** Deadline for one inference after the model is warm. */
  inferenceTimeoutMs: number
  /** Idle period before stopping the helper; zero keeps it warm. */
  idleTimeoutMs: number
  /** Maximum accepted running and waiting transcriptions. */
  maxPending: number
  /** Managed process termination grace period. */
  graceMs: number
  /** Maximum retained helper diagnostic bytes and readiness bytes. */
  maxLogBytes: number
  /** Maximum transcript response bytes. */
  maxResponseBytes: number
  /** Maximum model-progress stream bytes for one preparation. */
  maxProgressBytes: number
  /** Maximum accepted WAV request bytes; HEX rejects larger uploads. */
  maxAudioBytes: number
  /** Minimum interval between intermediate progress notifications. */
  progressIntervalMs: number
}

/** Validate deployment-varying runtime choices at plugin activation. */
export const Config: z<Partial<Config>, Config> = z.object({
  providerId: z.string().min(1).default('hex-local'),
  executable: z.string().min(1).default(defaultExecutable),
  model: z.union(['whisper_large_v3_turbo', 'parakeet_v3', 'gigaam_v3', 'sense_voice_small']).default('whisper_large_v3_turbo'),
  proxyUrl: z.union([z.string().pattern(/^https?:\/\/[^\s]+$/), z.const(undefined)]),
  startTimeoutMs: z.natural().min(1).max(MAX_TIMER_DELAY_MS).default(30_000),
  prepareTimeoutMs: z.natural().min(1).max(MAX_TIMER_DELAY_MS).default(3_600_000),
  inferenceTimeoutMs: z.natural().min(1).max(MAX_TIMER_DELAY_MS).default(120_000),
  idleTimeoutMs: z.natural().max(MAX_TIMER_DELAY_MS).default(300_000),
  maxPending: z.natural().min(1).default(4),
  graceMs: z.natural().min(1).max(MAX_TIMER_DELAY_MS).default(1000),
  maxLogBytes: z.natural().min(1).default(64 * 1024),
  maxResponseBytes: z.natural().min(1).default(128 * 1024),
  maxProgressBytes: z.natural().min(1).default(8 * 1024 * 1024),
  maxAudioBytes: z.natural().min(46).max(64 * 1024 * 1024).default(64 * 1024 * 1024),
  progressIntervalMs: z.natural().min(1).max(MAX_TIMER_DELAY_MS).default(100),
})
