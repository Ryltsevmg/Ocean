/** Provider setup does not probe applications or grant access. */
import { expect, it, vi } from 'vitest'
import type { CuaBackend } from '@ocean/ocean-cua'
import type { Context } from '@deepseek-ai/cordis'
const install = vi.hoisted(() => vi.fn())
vi.mock('@ocean/ocean-cua/provider', async original => ({ ...await original<typeof import('@ocean/ocean-cua/provider')>(), installCua: install }))
import { apply, Config } from '../src/index.ts'
import { CAPABILITIES } from '../src/capabilities.ts'

it('uses the shared application authorization path with a private helper and semantic-only tools', () => {
  install.mockClear()
  const config = Config({})
  expect(config.offerSkill).toBe(true)
  expect(config.approvalTimeoutMs).toBe(30_000)
  expect(Config({ approvalTimeoutMs: false }).approvalTimeoutMs).toBe(false)
  for (const approvalTimeoutMs of [0, -1, 0.5, 2 ** 31, true, '30000']) {
    expect(() => Config({ approvalTimeoutMs } as never)).toThrow()
  }
  const ctx = {} as Context
  apply(ctx, config)
  const args = install.mock.calls[0] as [Context, Config, CuaBackend]
  expect(args[0]).toBe(ctx)
  expect(args[1]).toBe(config)
  expect(args[2].helperPath).toMatch(/cua-linux\/native\/helper\.py$/)
  expect(args[2].capabilities).toBe(CAPABILITIES)
  expect(args[2].getGuidance('raw')).toContain('explicitly advertised semantic actions')
  expect(args[2].getGuidance('standalone')).toBe(args[2].getGuidance('raw'))
  expect(args[2].permissionParameters('requestPermission', 'accessibility', 'en')).toEqual({ permission: 'accessibility' })
  expect(CAPABILITIES.keyboard).toEqual([])
  expect(CAPABILITIES.methods).not.toContain('screenshot')
  expect(CAPABILITIES.methods).not.toContain('pressKey')
  expect(CAPABILITIES.methods).not.toContain('click')
})

it('uses an explicitly configured helper path', () => {
  install.mockClear()
  apply({} as Context, Config({ helperPath: '/opt/cua/helper.py' }))
  expect((install.mock.calls[0] as [Context, Config, CuaBackend])[2].helperPath).toBe('/opt/cua/helper.py')
})

it('rejects a non-Linux host before installing the provider', () => {
  install.mockClear()
  const platform = vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
  try {
    expect(() => { apply({} as Context, Config({})) }).toThrow('requires a Linux Host')
    expect(install).not.toHaveBeenCalled()
  } finally { platform.mockRestore() }
})
it('rejects a relative helper instead of resolving it through user-controlled cwd', () => {
  expect(() => { apply({} as Context, Config({ helperPath: 'helper.py' })) }).toThrow('absolute paths')
})

it('rejects malformed session IDs before spawning any helper', () => {
  for (const sessionId of ['', '../2', '2;sh', 'a'.repeat(65)])
    expect(() => { apply({} as Context, { ...Config({}), sessionId }) }).toThrow('session ID')
  expect(Config({}).sessionId).toBeUndefined()
})
