/** One-time `?prompt=` link that prepares a Workspace draft. */
import type { StartSessionOptions } from './navigation.ts'

/** Maximum prompt characters accepted from a link. */
export const PROMPT_LINK_LIMIT = 8_000

const HIDDEN = /[\u200B-\u200F\u202A-\u202E\u2060-\u2064\uFEFF]/gu

/** Parsed link state before the composer receives it. */
export interface PromptLink {
  /** Sanitized prompt, truncated to the accepted limit. */
  readonly prompt: string
  /** Whether hidden characters or the length limit changed the input. */
  readonly changed: boolean
  /** Requested provider/model pair when the link names one. */
  readonly model: string | undefined
}

/**
 * Remove bidi/zero-width characters that would hide prompt text.
 * @param value - raw link text.
 * @returns visible text with surrounding whitespace trimmed.
 */
export function sanitizePrompt(value: string): string {
  return value.replace(HIDDEN, '').trim()
}

/**
 * Parse a prompt link without consuming it.
 * @param search - URL search string, with or without a leading `?`.
 * @returns the prompt and requested model, or undefined when no nonblank prompt is present.
 */
export function parsePromptLink(search: string): PromptLink | undefined {
  const params = new URLSearchParams(search)
  const raw = params.get('prompt')
  if (raw === null) return undefined
  const sanitized = sanitizePrompt(raw)
  if (sanitized === '') return undefined
  const characters = Array.from(sanitized)
  const prompt = characters.slice(0, PROMPT_LINK_LIMIT).join('')
  const model = sanitizePrompt(params.get('model') ?? '') || undefined
  return { prompt, changed: sanitized !== raw.trim() || prompt !== sanitized, model }
}

/**
 * Remove the prompt-link parameters while preserving every other URL part.
 * @param href - current absolute or relative URL.
 * @returns the URL without `prompt` or `model`.
 */
export function withoutPromptLink(href: string): string {
  const url = new URL(href, 'http://localhost')
  url.searchParams.delete('prompt')
  url.searchParams.delete('model')
  return href.startsWith('http') ? url.toString() : `${url.pathname}${url.search}${url.hash}`
}

/**
 * Options that prepare a linked prompt without replacing an existing draft.
 * @param link - parsed link.
 * @returns draft initialization options.
 */
export function promptLinkOptions(link: PromptLink): StartSessionOptions {
  return { prompt: link.prompt, whenDraftExists: 'append' }
}
