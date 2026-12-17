/** Injected terminal commands and keyed observable state. */
import type { WebTerminalId } from '@ocean/ocean-api-terminal-controller/types'
import type { TerminalView, TerminalViewState } from '@ocean/ocean-api-terminal-controller/client'
import type { HostObservable } from '@ocean/ocean-client-ui-slots'
import type { ThemeSnapshot } from '@ocean/ocean-client-ui-theme/client'

/** The terminal's React-free model is resolved by sidebar occurrence. */
export interface TerminalInjected {
  /** @param key - sidebar occurrence key. @returns its terminal commands. */
  readonly view: (key: string) => TerminalView
  readonly keyedHooks: { readonly terminal: (key: string) => HostObservable<TerminalViewState> }
}


/** The terminal screen follows the resolved application theme through a framework hook. */
export interface TerminalBodyInjected extends TerminalInjected {
  readonly hooks: { readonly theme: HostObservable<ThemeSnapshot> }
  /** Offer selected terminal text to the Session composer; false when no retained input accepts it. */
  readonly quoteSelection: (text: string, title: string) => boolean
}

declare module '@ocean/ocean-client-ui-sidebar-right/client' {
  interface SidebarRightTabParamsMap {
    /** An existing Host terminal selected from the Session terminal list. */
    terminal: { terminalId: WebTerminalId } | { shellPath: string }
  }
}
