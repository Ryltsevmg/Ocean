import { describe, expect, it } from 'vitest'
import { PROMPT_LINK_LIMIT, parseModelRef, parsePromptLink, promptLinkOptions, sanitizePrompt, withoutPromptLink } from '../src/client/prompt-link.ts'

describe('prompt links', () => {
  it('reads, sanitizes and truncates a prompt while retaining a requested model', () => {
    expect(parsePromptLink('?prompt=hello')).toEqual({ prompt: 'hello', changed: false, model: undefined })
    expect(parsePromptLink('?prompt=%E2%80%AEhi%E2%80%8B%20there&model=deepseek%2Fchat')).toEqual({
      prompt: 'hi there', changed: true, model: 'deepseek/chat',
    })
    expect(parsePromptLink('?prompt=%E2%80%8B')).toBeUndefined()
    expect(parsePromptLink('?other=1')).toBeUndefined()
    const long = parsePromptLink(`?prompt=${'x'.repeat(PROMPT_LINK_LIMIT + 1)}`)!
    expect(long.prompt).toHaveLength(PROMPT_LINK_LIMIT)
    expect(long.changed).toBe(true)
    expect(sanitizePrompt('  a\u200Bb  ')).toBe('ab')
  })

  it('removes only prompt-link parameters and appends without replacing a draft', () => {
    expect(withoutPromptLink('https://host/app?tab=1&prompt=x&model=m#top')).toBe('https://host/app?tab=1#top')
    expect(withoutPromptLink('/app?prompt=x')).toBe('/app')
    expect(promptLinkOptions({ prompt: 'hello', changed: false, model: undefined }))
      .toEqual({ prompt: 'hello', whenDraftExists: 'append' })
    expect(promptLinkOptions({ prompt: 'hello', changed: false, model: 'deepseek/chat' }))
      .toEqual({ prompt: 'hello', whenDraftExists: 'append', model: { provider: 'deepseek', model: 'chat' } })
    expect(promptLinkOptions({ prompt: 'hello', changed: false, model: undefined }, 'replace'))
      .toEqual({ prompt: 'hello', whenDraftExists: 'replace' })
    expect(parseModelRef('deepseek/chat')).toEqual({ provider: 'deepseek', model: 'chat' })
    expect(parseModelRef('no-slash')).toBeUndefined()
    expect(parseModelRef('/model')).toBeUndefined()
    expect(parseModelRef('provider/')).toBeUndefined()
  })
})
