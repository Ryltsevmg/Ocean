/**
 * Package-face documentation for the CuaAccess Remote service.
 *
 * Source-owned snapshot of the upstream Typert generator's reflection of
 * `src/access.ts` at import revision 4a3e8a9d. Keep it with the decorated methods;
 * `tests/typert.test.ts` checks member names against the mounted contribution.
 */
import type { TypertContributionShape } from './typert-wire.ts'

export const TYPERT_MODEL: TypertContributionShape['model'] = {
  'services': [
    {
      'description': 'Browser controls for provider-owned native permission and application decisions.',
      'summary': 'Browser controls for provider-owned native permission and application decisions.',
      'tags': [],
      'jsDoc': '/** Browser controls for provider-owned native permission and application decisions. */',
      'key': 'cuaAccess',
      'exportName': 'CuaAccess',
      'members': [
        {
          'kind': 'method',
          'name': 'ptcConfiguration',
          'signature': '@Remote ptcConfiguration(): { persistent: boolean; writable: boolean }',
          'summary': 'Read PTC execution state separately from native permission checks.',
          'jsDoc': '/** Read PTC execution state separately from native permission checks.\n * @returns Whether the shared runtime retains memory and has an editable profile entry.\n */',
        },
        {
          'kind': 'method',
          'name': 'enablePersistentPtc',
          'signature': '@Remote async enablePersistentPtc(): Promise<void>',
          'summary': 'Persist in-memory PTC execution through the existing profile editor and Loader lifecycle.',
          'jsDoc': '/** Persist in-memory PTC execution through the existing profile editor and Loader lifecycle.\n * @returns Completion after the shared runtime reload; already-persistent runtimes are left intact.\n */',
        },
        {
          'kind': 'method',
          'name': 'applications',
          'signature': '@Remote applications(): Promise<CuaApplicationState>',
          'summary': 'Read fresh stored application decisions without issuing a native request.',
          'jsDoc': '/**\n * Read fresh stored application decisions without issuing a native request.\n * @returns Saved grants, refused applications and durable-storage availability.\n */',
        },
        {
          'kind': 'method',
          'name': 'systemStatus',
          'signature': '@Remote async systemStatus(): Promise<CuaSystemPermissionState>',
          'summary': 'Inspect system privileges independently of application decisions and icons.',
          'jsDoc': '/**\n * Inspect system privileges independently of application decisions and icons.\n * @returns Platform-tagged access observations and native process metadata.\n */',
        },
        {
          'kind': 'method',
          'name': 'applicationIcons',
          'signature': '@Remote async applicationIcons(): Promise<Record<string, string>>',
          'summary': 'Load presentation icons separately from application decisions.',
          'jsDoc': '/**\n * Load presentation icons separately from application decisions.\n * @returns Optional native PNG icons keyed by executable path; applications without paths are skipped.\n */',
        },
        {
          'kind': 'method',
          'name': 'requestPermission',
          'signature': '@Remote async requestPermission(permission: CuaSystemPermission, locale: string): Promise<CuaSystemPermissionState>',
          'summary': 'Request the selected system privilege through the native provider.',
          'jsDoc': '/**\n * Request the selected system privilege through the native provider.\n * @param permission macOS privilege to request.\n * @param locale Current Client language for provider-owned permission UI.\n * @returns Current permission observations; requesting does not establish consent.\n */',
        },
        {
          'kind': 'method',
          'name': 'openSettings',
          'signature': '@Remote async openSettings(permission: CuaSystemPermission, locale: string): Promise<void>',
          'summary': 'Open the macOS privacy pane selected by the user.',
          'jsDoc': '/**\n * Open the macOS privacy pane selected by the user.\n * @param permission Corresponding system privilege.\n * @param locale Current Client language for provider-owned recovery instructions.\n * @returns Completion after macOS accepted the open request.\n */',
        },
        {
          'kind': 'method',
          'name': 'revoke',
          'signature': '@Remote revoke(id: CuaApplicationId): Promise<void>',
          'summary': 'Remove saved and session access and join affected operations.',
          'jsDoc': '/**\n * Remove saved and session access and join affected operations.\n * @param id Application identity displayed on the permission page.\n * @returns Completion after persistence and cancellation; dispatched input cannot be undone.\n */',
        },
        {
          'kind': 'method',
          'name': 'retryApproval',
          'signature': '@Remote async retryApproval(id: CuaApplicationId): Promise<void>',
          'summary': "Clear this application's refusals across sessions so each session may ask for access again.",
          'jsDoc': "/**\n * Clear this application's refusals across sessions so each session may ask for access again.\n * @param id Refused or revoked application displayed on the permission page.\n * @returns Completion after clearing refusals; no permission is granted and no action is replayed.\n */",
        },
      ],
      'types': [
        {
          'name': 'Branded',
          'declaration': 'export type Branded<B extends string> = string & { readonly [BRAND]: B; };',
        },
        {
          'name': 'CuaApplicationGrant',
          'declaration': 'export interface CuaApplicationGrant {\n    id: CuaApplicationId;\n    name: string;\n    executablePath?: string | undefined;\n}',
        },
        {
          'name': 'CuaApplicationId',
          'declaration': "export type CuaApplicationId = Branded<'CuaApplicationId'>;",
        },
        {
          'name': 'CuaApplicationState',
          'declaration': 'export interface CuaApplicationState {\n    allowedApps: readonly (CuaApplicationGrant & { sessionOnly?: true; })[];\n    blockedApps: readonly CuaApplicationGrant[];\n    persistentAvailable: boolean;\n}',
        },
        {
          'name': 'CuaPermissionProcess',
          'declaration': 'export interface CuaPermissionProcess {\n    pid: number;\n    path?: string | undefined;\n    name?: string | undefined;\n}',
        },
        {
          'name': 'CuaSystemPermission',
          'declaration': "export type CuaSystemPermission = 'accessibility' | 'screenRecording';",
        },
        {
          'name': 'CuaSystemPermissionState',
          'declaration': "export type CuaSystemPermissionState = { platform: 'darwin'; accessibility: boolean; screenRecording: boolean; helper: CuaPermissionProcess; parent: CuaPermissionProcess; launchApplication?: { name: string; path: string; icon?: string | undefined; } | undefined; } | { platform: 'windows'; sessionLocked: boolean | null; captureAvailable: boolean; elevated: boolean; helper: Omit<CuaPermissionProcess, 'pid'>; } | { platform: 'linux'; sessionLocked: boolean | null; accessibility: boolean; captureAvailable: false; helper: Omit<CuaPermissionProcess, 'pid'>; };",
        },
      ],
    },
  ],
  'events': [],
  'objects': [],
}
