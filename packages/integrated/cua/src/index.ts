/** Shared CUA tool execution, application consent, and object-runtime integration. */

export { CuaAccess } from './access.ts'
export type { CuaStartupCapabilities } from './types.ts'
export type { CuaConfig } from './config.ts'
export type { CuaBackend } from './provider.ts'

/** Host marker for the optional Client contribution; platform providers install native execution separately. */
export function apply(): void {}
