/** Managed `hex service --embedded` process and its authenticated loopback API. */
import { constants } from 'node:fs'
import { access } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@ocean/ocean-subprocess'
import type { SubprocessHandle } from '@ocean/ocean-subprocess'
import { deadline } from '@ocean/ocean-timeout'
import type { Config } from './config.ts'

/** Child handshake: loopback origin, bearer credential, and provider process id. */
interface HexHandshake {
  readonly url: string
  readonly token: string
  readonly pid: number
}

/** One catalog model as reported by the helper. */
export interface HexModel {
  readonly id: string
  readonly name: string
  readonly installed: boolean
  readonly verified: boolean
  readonly downloadBytes: number | undefined
}

/** Preparation progress emitted by `POST /models/{id}/prepare`. */
export type HexProgress =
  | { readonly type: 'downloading'; readonly downloadedBytes: number; readonly totalBytes: number }
  | { readonly type: 'verifying' }
  | { readonly type: 'loading' }

/** One complete transcript and the model's reported audio duration. */
export interface HexTranscript {
  readonly transcript: string
  readonly durationMs: number
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * Validate the embedded helper's only stdout line.
 * @param value - parsed JSON value.
 * @returns the validated handshake; malformed handshakes throw.
 */
function parseHandshake(value: unknown): HexHandshake {
  if (!isRecord(value) || value.type !== 'ready' || typeof value.url !== 'string' || typeof value.token !== 'string'
    || value.token.length === 0 || typeof value.apiVersion !== 'string' || typeof value.pid !== 'number') {
    throw new Error('HEX service returned an invalid readiness handshake')
  }
  if (value.apiVersion !== '2') throw new Error(`HEX service protocol is ${value.apiVersion}; this provider requires API 2`)
  let url: URL
  try { url = new URL(value.url) } catch (error) { throw new Error('HEX service returned an invalid loopback URL', { cause: error }) }
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.port.length === 0) {
    throw new Error(`HEX service returned a non-loopback URL: ${value.url}`)
  }
  return { url: value.url, token: value.token, pid: value.pid }
}

function readReady(handle: SubprocessHandle, limit: number, signal: AbortSignal): Promise<HexHandshake> {
  const stdout = handle.stdout
  if (!stdout) return Promise.reject(new Error('HEX service stdout is unavailable'))
  if (signal.aborted) return Promise.reject(signal.reason instanceof Error ? signal.reason : new Error('HEX service start cancelled'))
  return new Promise((resolve, reject) => {
    let text = ''
    const cleanup = (): void => {
      stdout.off('data', data); stdout.off('end', ended); stdout.off('error', failed); signal.removeEventListener('abort', aborted)
    }
    const settle = (finish: () => void): void => { cleanup(); finish() }
    const data = (chunk: Buffer): void => {
      text += chunk.toString('utf8')
      if (Buffer.byteLength(text) > limit) { settle(() => { reject(new Error('HEX service readiness exceeded its byte limit')) }); return }
      const end = text.indexOf('\n')
      if (end < 0) return
      const line = text.slice(0, end).trim()
      if (line === '') return
      try { settle(() => { resolve(parseHandshake(JSON.parse(line))) }) }
      catch (error) { settle(() => { reject(error instanceof Error ? error : new Error(String(error))) }) }
    }
    const ended = (): void => { settle(() => { reject(new Error('HEX service exited before readiness')) }) }
    const failed = (error: Error): void => { settle(() => { reject(error) }) }
    const aborted = (): void => { settle(() => { reject(signal.reason instanceof Error ? signal.reason : new Error('HEX service start cancelled')) }) }
    stdout.on('data', data); stdout.once('end', ended); stdout.once('error', failed)
    signal.addEventListener('abort', aborted, { once: true })
  })
}

function parseProgress(data: string): HexProgress | 'ok' {
  if (data === 'ok') return 'ok'
  let value: unknown
  try { value = JSON.parse(data) } catch (error) { throw new Error('HEX returned malformed model progress', { cause: error }) }
  if (!isRecord(value)) throw new Error('HEX returned malformed model progress')
  if (value.type === 'downloading') {
    if (typeof value.downloadedBytes !== 'number' || typeof value.totalBytes !== 'number') {
      throw new Error('HEX returned incomplete download progress')
    }
    return { type: 'downloading', downloadedBytes: value.downloadedBytes, totalBytes: value.totalBytes }
  }
  if (value.type === 'ok') return 'ok'
  if (value.type === 'verifying') return { type: 'verifying' }
  if (value.type === 'loading') return { type: 'loading' }
  if (value.type === 'error') {
    const failure = isRecord(value.error) ? value.error : {}
    const code = typeof failure.code === 'string' ? failure.code : 'unknown'
    const message = typeof failure.message === 'string' ? failure.message : 'HEX model preparation failed'
    throw new Error(`${message} (${code})`)
  }
  throw new Error(`HEX returned unknown model progress: ${String(value.type)}`)
}

async function consumeProgress(response: Response, limit: number, signal: AbortSignal,
  report: (progress: HexProgress) => void): Promise<void> {
  const body = response.body
  if (!body) throw new Error('HEX model preparation returned no progress stream')
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let bytes = 0
  let completed = false
  const isCompleted = (): boolean => completed
  const dispatch = (frame: string): void => {
    const data = frame.split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5).trim()).join('')
    if (data === '') return
    const value = parseProgress(data)
    if (value === 'ok') { completed = true; return }
    report(value)
  }
  const frames = (text: string): string => {
    let index: number
    while ((index = text.indexOf('\n\n')) >= 0) {
      dispatch(text.slice(0, index))
      text = text.slice(index + 2)
    }
    return text
  }
  try {
    while (!completed) {
      signal.throwIfAborted()
      const { done, value } = await reader.read()
      if (done) break
      bytes += value.byteLength
      if (bytes > limit) throw new Error('HEX model progress exceeded its byte limit')
      buffer = frames(buffer + decoder.decode(value, { stream: true }).replaceAll('\r\n', '\n'))
    }
    if (!isCompleted() && buffer.trim() !== '') dispatch(buffer)
  } finally {
    await reader.cancel().catch(() => { /* cancellation only releases the response body */ })
  }
  if (!isCompleted()) throw new Error('HEX model preparation ended without a result')
}
/** One managed helper process with its own warm model and authenticated API. */
export class HexService {
  private readonly ctx: Context
  private readonly config: Config
  private handle: SubprocessHandle | undefined
  private handshake: HexHandshake | undefined
  private launch: Promise<HexHandshake> | undefined

  constructor(ctx: Context, config: Config) {
    this.ctx = ctx
    this.config = config
  }

  /**
   * Start the helper and wait for its authenticated loopback API.
   * @param signal - caller cancellation or preparation deadline.
   * @returns the readiness handshake; a process that exits early reports its stderr tail.
   */
  async start(signal: AbortSignal): Promise<HexHandshake> {
    if (this.handshake !== undefined) return this.handshake
    this.launch ??= this.spawn(signal).finally(() => { this.launch = undefined })
    return await this.launch
  }

  private async spawn(signal: AbortSignal): Promise<HexHandshake> {
    signal.throwIfAborted()
    if (isAbsolute(this.config.executable)) {
      try { await access(this.config.executable, constants.X_OK) }
      catch (error) {
        throw new Error(`HEX executable is missing or not executable: ${this.config.executable}`, { cause: error })
      }
    }
    let handle: SubprocessHandle
    try {
      handle = this.ctx.subprocess.spawn({
        argv: [this.config.executable, 'service', '--embedded'], cwd: homedir(), graceMs: this.config.graceMs,
        stdio: { stdin: 'pipe', stdout: 'pipe', stderr: { maxBytes: this.config.maxLogBytes } },
        env: this.config.proxyUrl === undefined ? {} : {
          HTTPS_PROXY: this.config.proxyUrl, HTTP_PROXY: this.config.proxyUrl, ALL_PROXY: this.config.proxyUrl,
        },
      })
    } catch (error) {
      throw new Error(`HEX executable could not be started: ${this.config.executable}`, { cause: error })
    }
    this.handle = handle
    try {
      using setup = deadline(signal, this.config.startTimeoutMs, 'SPEECH_HEX_START_TIMEOUT')
      const handshake = await readReady(handle, this.config.maxLogBytes, setup.signal)
      this.handshake = handshake
      return handshake
    } catch (error) {
      this.handle = undefined
      this.handshake = undefined
      handle.terminate()
      await handle.waitForExit().catch(() => { /* the failed helper is already unreachable */ })
      const stderr = handle.collected.stderr?.readFrom(0).text.trim() ?? ''
      const message = error instanceof Error ? error.message : String(error)
      throw new Error(`HEX service failed to start: ${message}${stderr === '' ? '' : `: ${stderr.slice(0, 500)}`}`, { cause: error })
    }
  }

  /** Stop the helper: close its stdin lease, then terminate only if it outlives the grace period. */
  async stop(): Promise<void> {
    const handle = this.handle
    this.handle = undefined
    this.handshake = undefined
    if (handle === undefined) return
    handle.stdin?.end()
    const exited = await handle.waitForExit(AbortSignal.timeout(this.config.graceMs)).catch(() => false)
    if (!exited) {
      handle.terminate()
      await handle.waitForExit().catch(() => { /* termination is best effort once the process is gone */ })
    }
  }

  private async request(path: string, init: RequestInit, signal: AbortSignal): Promise<Response> {
    const handshake = this.handshake
    if (handshake === undefined) throw new Error('HEX service is not running')
    const headers = new Headers(init.headers)
    headers.set('authorization', `Bearer ${handshake.token}`)
    const response = await fetch(new URL(path, handshake.url), { ...init, signal, headers })
    if (!response.ok) {
      const detail = await response.text().catch(() => '')
      throw new Error(`HEX service rejected ${path}: HTTP ${String(response.status)}${detail === '' ? '' : ` (${detail.slice(0, 200)})`}`)
    }
    return response
  }

  private async json(response: Response): Promise<unknown> {
    const text = await response.text()
    if (Buffer.byteLength(text) > this.config.maxResponseBytes) throw new Error('HEX response exceeded the byte limit')
    try { return JSON.parse(text) } catch (error) { throw new Error('HEX returned malformed JSON', { cause: error }) }
  }

  /**
   * Read the helper's model catalog.
   * @param signal - caller cancellation.
   * @returns catalog entries with their installation and verification state.
   */
  async models(signal: AbortSignal): Promise<readonly HexModel[]> {
    const value = await this.json(await this.request('/models', {}, signal))
    if (!Array.isArray(value)) throw new Error('HEX returned a malformed model catalog')
    return value.filter(isRecord).map(entry => ({
      id: String(entry.id), name: String(entry.name), installed: entry.installed === true, verified: entry.verified === true,
      downloadBytes: typeof entry.downloadBytes === 'number' ? entry.downloadBytes : undefined,
    }))
  }

  /**
   * Download, verify, and warm one model, reporting the helper's own progress.
   * @param model - catalog model id.
   * @param language - readiness language hint the model supports.
   * @param signal - caller cancellation; aborting stops the HTTP stream.
   * @param report - intermediate progress callback.
   * @returns after the helper reports `ok`.
   */
  async prepare(model: string, language: string, signal: AbortSignal, report: (progress: HexProgress) => void): Promise<void> {
    const query = new URLSearchParams({ language })
    const response = await this.request(`/models/${encodeURIComponent(model)}/prepare?${query.toString()}`, { method: 'POST' }, signal)
    try {
      await consumeProgress(response, this.config.maxProgressBytes, signal, report)
    } catch (error) {
      if (signal.aborted) throw error
      const stderr = this.handle?.collected.stderr?.readFrom(0).text.trim() ?? ''
      const detail = stderr === '' ? '' : `: ${stderr.slice(-400)}`
      throw new Error(`${error instanceof Error ? error.message : String(error)}${detail}`, { cause: error })
    }
  }

  /**
   * Transcribe one complete WAV recording.
   * @param audio - WAV bytes accepted by the helper.
   * @param model - prepared model id.
   * @param language - language hint or `auto`.
   * @param signal - caller cancellation.
   * @returns the raw transcript and the model's audio duration.
   */
  async transcribe(audio: Uint8Array, model: string, language: string, signal: AbortSignal): Promise<HexTranscript> {
    const query = new URLSearchParams({ model, language })
    const response = await this.request(`/transcriptions?${query.toString()}`, {
      method: 'POST', headers: { 'content-type': 'audio/wav' }, body: new Uint8Array(audio),
    }, signal)
    const value = await this.json(response)
    if (!isRecord(value) || typeof value.transcript !== 'string' || typeof value.durationMs !== 'number'
      || !Number.isFinite(value.durationMs)) {
      throw new Error('HEX returned a malformed transcript')
    }
    return { transcript: value.transcript, durationMs: value.durationMs }
  }
}
