/** System-pointer providers extend the shared operation catalog without changing other providers. */
import { expect, it } from 'vitest'
import { COMMON_GUIDANCE, withSystemPointerGuidance } from '../src/guidance.ts'

it('describes the system-pointer signature and permission rules', () => {
  const signature = 'mouseMove(target: string | [number, number], options?: { relative?: boolean })'
  expect(COMMON_GUIDANCE).toContain(signature)
  const guidance = withSystemPointerGuidance(`Before\n${signature}\nAfter`)
  expect(guidance).not.toContain(signature)
  expect(guidance).toContain('useSystemPointer?: boolean')
  expect(guidance).toContain('call await win.mouseMove(target, { useSystemPointer: true }).')
  expect(guidance).toContain('Subagents cannot request physical movement.')
  expect(guidance).toContain('Before\n')
  expect(guidance).toContain('\nAfter')
})
