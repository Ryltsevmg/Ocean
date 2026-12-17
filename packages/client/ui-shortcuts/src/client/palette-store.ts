/** Command palette visibility, query and active-row state. */
import { defineStore, type EngineStoreHandle } from '@ocean/ocean-client-store'

interface PaletteState {
  open: boolean
  query: string
  active: number
}

const actions = {
  open: (state: PaletteState) => { state.open = true; state.query = ''; state.active = 0 },
  close: (state: PaletteState) => { state.open = false },
  search: (state: PaletteState, query: string) => { state.query = query; state.active = 0 },
  move: (state: PaletteState, delta: number, count: number) => {
    state.active = count === 0 ? 0 : (state.active + delta + count) % count
  },
}

/**
 * Declare visibility, search and selection state for the command palette.
 * @returns root-scoped palette store handle.
 */
export function createPaletteStore(): EngineStoreHandle<PaletteState, typeof actions> {
  return defineStore({ init: (): PaletteState => ({ open: false, query: '', active: 0 }), actions })
}
