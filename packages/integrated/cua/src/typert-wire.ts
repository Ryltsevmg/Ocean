/**
 * Source-owned Typert contribution for the CuaAccess Remote service.
 *
 * Replaces the SDK's `@ocean/ocean-typert-generator` artifacts, which this workspace
 * cannot run: the endpoint set, service key, invocation kind, parameter names, and
 * result types are maintained here and proven against the same contract by
 * `tests/typert.test.ts` (package-owned loader validation plus upstream artifact
 * descriptor comparison). JSON Schema projections are omitted; the protocol derives
 * them lazily from these Zod factories.
 */
import { z } from 'zod'
import { createTypertRemoteInfo } from '@ocean/ocean-typert-protocol/remote-info'
import type { TypertRemoteInfo, TypertRemoteSpec } from '@ocean/ocean-typert-protocol'

/**
 * Package-local mirror of the loader contribution contract. The upstream
 * `@ocean/ocean-typert-registry` types are not in the qualified cohort because the
 * source checkout prunes its runtime exports; `tests/typert.test.ts` proves this
 * manifest against the upstream generated artifact and the loader's checked fields.
 */
export interface TypertContributionShape {
  readonly package: string
  readonly face: 'host'
  readonly schemas: readonly unknown[]
  readonly invocations: readonly { readonly id: string }[]
  readonly model: {
    readonly services: readonly {
      readonly description?: string
      readonly summary?: string
      readonly tags: readonly unknown[]
      readonly key: string
      readonly exportName: string
      readonly jsDoc?: string
      readonly members: readonly {
        readonly kind: string
        readonly name: string
        readonly signature: string
        readonly summary?: string
        readonly jsDoc?: string
      }[]
      readonly types: readonly { readonly name: string; readonly declaration: string }[]
    }[]
    readonly events: readonly unknown[]
    readonly objects: readonly unknown[]
  }
}

/** Saved or refused application row shown on the permission page. */
const grant = () => z.object({
  id: z.string(),
  name: z.string(),
  executablePath: z.string().optional(),
})
const applicationState = () => z.object({
  allowedApps: z.array(grant().extend({ sessionOnly: z.literal(true).optional() })),
  blockedApps: z.array(grant()),
  persistentAvailable: z.boolean(),
})
const permission = () => z.union([z.literal('accessibility'), z.literal('screenRecording')])
const permissionProcess = () => z.object({ pid: z.number().int().positive(), path: z.string().optional(), name: z.string().optional() })
const bareProcess = () => z.object({ path: z.string().optional(), name: z.string().optional() })
const permissionState = () => z.discriminatedUnion('platform', [
  z.object({
    platform: z.literal('darwin'), accessibility: z.boolean(), screenRecording: z.boolean(),
    helper: permissionProcess(), parent: permissionProcess(),
    launchApplication: z.object({ name: z.string().min(1), path: z.string().min(1), icon: z.string().optional() }).optional(),
  }),
  z.object({ platform: z.literal('windows'), sessionLocked: z.boolean().nullable(), captureAvailable: z.boolean(), elevated: z.boolean(), helper: bareProcess() }),
  z.object({ platform: z.literal('linux'), sessionLocked: z.boolean().nullable(), accessibility: z.boolean(), captureAvailable: z.literal(false), helper: bareProcess() }),
])

const direct = { kind: 'direct' } as const
const json = 'json' as const
const strict = 'strict' as const

/** One positional JSON parameter over its Zod factory pair; string codecs share both. */
function parameter(name: string, description: string, typeSymbol: string, create: () => z.ZodType) {
  const codec = { mode: strict, typeSymbol, create, description } as const
  return { name, description, source: json, codec, strictCodec: codec }
}

const remoteSpec: TypertRemoteSpec = {
  package: '@ocean/ocean-cua',
  methods: {
    'cuaAccess/ptcConfiguration': {
      service: 'cuaAccess', description: 'Read PTC execution state separately from native permission checks.', invocation: direct,
      parameters: [],
      result: { mode: strict, typeSymbol: '@ocean/ocean-cua#cuaAccess/ptcConfiguration:result',
        create: () => z.object({ persistent: z.boolean(), writable: z.boolean() }),
        description: 'Whether the shared runtime retains memory and has an editable profile entry.' },
    },
    'cuaAccess/enablePersistentPtc': {
      service: 'cuaAccess', description: 'Persist in-memory PTC execution through the existing profile editor and Loader lifecycle.', invocation: direct,
      parameters: [],
      result: { mode: strict, typeSymbol: '@ocean/ocean-cua#cuaAccess/enablePersistentPtc:result',
        create: () => z.void(), description: 'Completion after the shared runtime reload; already-persistent runtimes are left intact.' },
    },
    'cuaAccess/applications': {
      service: 'cuaAccess', description: 'Read fresh stored application decisions without issuing a native request.', invocation: direct,
      parameters: [],
      result: { mode: strict, typeSymbol: '@ocean/ocean-cua/types#CuaApplicationState', create: applicationState,
        description: 'Saved grants, refused applications and durable-storage availability.' },
    },
    'cuaAccess/systemStatus': {
      service: 'cuaAccess', description: 'Inspect system privileges independently of application decisions and icons.', invocation: direct,
      parameters: [],
      result: { mode: strict, typeSymbol: '@ocean/ocean-cua/types#CuaSystemPermissionState', create: permissionState,
        description: 'Platform-tagged access observations and native process metadata.' },
    },
    'cuaAccess/applicationIcons': {
      service: 'cuaAccess', description: 'Load presentation icons separately from application decisions.', invocation: direct,
      parameters: [],
      result: { mode: strict, typeSymbol: '@ocean/ocean-cua#cuaAccess/applicationIcons:result',
        create: () => z.record(z.string(), z.string()),
        description: 'Optional native PNG icons keyed by executable path; applications without paths are skipped.' },
    },
    'cuaAccess/requestPermission': {
      service: 'cuaAccess', description: 'Request the selected system privilege through the native provider.', invocation: direct,
      parameters: [
        parameter('permission', 'macOS privilege to request.', '@ocean/ocean-cua/types#CuaSystemPermission', permission),
        parameter('locale', 'Current Client language for provider-owned permission UI.', '@ocean/ocean-cua#cuaAccess/requestPermission:parameter:1', () => z.string()),
      ],
      result: { mode: strict, typeSymbol: '@ocean/ocean-cua/types#CuaSystemPermissionState', create: permissionState,
        description: 'Current permission observations; requesting does not establish consent.' },
    },
    'cuaAccess/openSettings': {
      service: 'cuaAccess', description: 'Open the macOS privacy pane selected by the user.', invocation: direct,
      parameters: [
        parameter('permission', 'Corresponding system privilege.', '@ocean/ocean-cua/types#CuaSystemPermission', permission),
        parameter('locale', 'Current Client language for provider-owned recovery instructions.', '@ocean/ocean-cua#cuaAccess/openSettings:parameter:1', () => z.string()),
      ],
      result: { mode: strict, typeSymbol: '@ocean/ocean-cua#cuaAccess/openSettings:result', create: () => z.void(),
        description: 'Completion after macOS accepted the open request.' },
    },
    'cuaAccess/revoke': {
      service: 'cuaAccess', description: 'Remove saved and session access and join affected operations.', invocation: direct,
      parameters: [parameter('id', 'Application identity displayed on the permission page.', '@ocean/ocean-cua/types#CuaApplicationId', () => z.string())],
      result: { mode: strict, typeSymbol: '@ocean/ocean-cua#cuaAccess/revoke:result', create: () => z.void(),
        description: 'Completion after persistence and cancellation; dispatched input cannot be undone.' },
    },
    'cuaAccess/retryApproval': {
      service: 'cuaAccess', description: "Clear this application's refusals across sessions so each session may ask for access again.", invocation: direct,
      parameters: [parameter('id', 'Refused or revoked application displayed on the permission page.', '@ocean/ocean-cua/types#CuaApplicationId', () => z.string())],
      result: { mode: strict, typeSymbol: '@ocean/ocean-cua#cuaAccess/retryApproval:result', create: () => z.void(),
        description: 'Completion after clearing refusals; no permission is granted and no action is replayed.' },
    },
  },
}

/** Mountable Remote contribution shared by the Host manifest and the browser client. */
export const cuaRemoteInfo: TypertRemoteInfo = createTypertRemoteInfo(remoteSpec, z)

/** The result Zod factories of every endpoint, exposed for contract tests. */
export const remoteResultFactories: Record<string, () => z.ZodType> = Object.fromEntries(
  Object.entries(remoteSpec.methods).map(([endpoint, method]) => [endpoint, method.result.create]),
)
