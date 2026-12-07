import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { setMacDockIcon } from '../src/mac-dock-icon.ts'

describe('macOS Dock icon', () => {
  it('sets the fixed packaged icon without reading the app theme', () => {
    const icon = { isEmpty: () => false }
    const createImage = vi.fn(() => icon)
    const dock = { setIcon: vi.fn() }
    setMacDockIcon('resources', createImage, dock)
    expect(createImage).toHaveBeenCalledExactlyOnceWith(join('resources', 'dock-dark.png'))
    expect(dock.setIcon).toHaveBeenCalledExactlyOnceWith(icon)
  })

  it('fails before changing the Dock when the asset is missing', () => {
    const dock = { setIcon: vi.fn() }
    expect(() => { setMacDockIcon('resources', () => ({ isEmpty: () => true }), dock) }).toThrow('Dock icon asset is missing')
    expect(dock.setIcon).not.toHaveBeenCalled()
  })
})
