/** Schemastery fields for platform-specific native CUA configuration. */
import Schema from '@deepseek-ai/schemastery'
import NodePtcRuntime, { type Config as NodeRuntimeConfig } from '@ocean/ocean-ptc-runtime-node'
import { RunCodeConfig } from '@ocean/ocean-tool-executor-ptc/run-code'
import type { CuaApplicationGrant } from './access-types.ts'

/** Resource bounds for the dedicated CUA program runtime and its nested tool calls. */
export interface CuaStandaloneRunCodeConfig {
  /** Node limits and launch settings; setting executionMode or scriptPersistence is rejected. */
  runtime: Omit<NodeRuntimeConfig, 'executionMode' | 'scriptPersistence'>
  /** Timeout-scaled tool-call allowance and maximum concurrent subcalls. */
  executor: RunCodeConfig
}

const runtimeFields: Record<string, Schema> = {
  ...NodePtcRuntime.Config.dict,
  executionMode: Schema.never().hidden(),
  scriptPersistence: Schema.never().hidden(),
}

/** Validate CUA program limits with the shared Node and executor defaults. */
export const CuaStandaloneRunCodeConfig: Schema<Partial<CuaStandaloneRunCodeConfig>, CuaStandaloneRunCodeConfig> = Schema.object({
  runtime: Schema.object(runtimeFields).default({}),
  executor: RunCodeConfig.default({}),
})

/** Shared configuration fields extended by native platform providers. */
export const CuaConfigFields = {
  requireSystemPointerApproval: Schema.boolean().default(true),
  approvalTimeoutMs: Schema.union([
    Schema.number().step(1).min(1).max(2 ** 31 - 1),
    Schema.const(false),
  ]).default(30_000),
  agentPreset: Schema.union([Schema.string().min(1), Schema.const(false)]).default('ptc'),
  offerSkill: Schema.boolean().default(true),
  standaloneRunCode: CuaStandaloneRunCodeConfig.default({}),
  allowedApps: Schema.array(Schema.object({
    id: Schema.string().pattern(/^[a-f0-9]{64}$/).required(),
    name: Schema.string().required(), executablePath: Schema.string().min(1),
  })).default([]),
  helperPath: Schema.string(),
  buildTimeoutMs: Schema.number().step(1).min(1).max(2 ** 31 - 1).default(300_000),
  timeoutMs: Schema.number().step(1).min(1).max(2 ** 31 - 1).default(30_000),
  connectTimeoutMs: Schema.number().step(1).min(1).max(2 ** 31 - 1).default(5000),
  screenshotTimeoutMs: Schema.number().step(1).min(1).max(2 ** 31 - 1).default(5000),
  axTimeoutMs: Schema.number().step(1).min(1).max(2 ** 31 - 1).default(3000),
  maxAppMatches: Schema.number().step(1).min(1).max(1000).default(20),
  maxClipboardBytes: Schema.number().step(1).min(1024).default(32 * 1024 * 1024),
  pasteReadTimeoutMs: Schema.number().step(1).min(1).max(2 ** 31 - 1).default(1000),
  maxRequestBytes: Schema.number().step(1).min(1024).default(1024 * 1024),
  dragDurationMs: Schema.number().step(1).min(1).max(5000).default(400),
  maxClickHoldMs: Schema.number().step(1).min(0).max(2 ** 31 - 1).default(5000),
  dragSteps: Schema.number().step(1).min(1).max(240).default(20),
  maxResponseBytes: Schema.number().step(1).min(1024).default(32 * 1024 * 1024),
  textEventIntervalMs: Schema.number().min(0).max(1000).default(0.25),
  graceMs: Schema.number().step(1).min(1).max(2 ** 31 - 1).default(3000),
  maxElements: Schema.number().step(1).min(1).max(10000).default(2000),
  maxDepth: Schema.number().step(1).min(1).max(100).default(25),
}

/** Native executable and per-operation resource bounds. */
export interface CuaConfig {
  /** Ask once per live Session before an explicitly requested system-pointer move. */
  requireSystemPointerApproval: boolean
  /** Timeout in milliseconds for application and pointer approval prompts and the first-use notice; false waits indefinitely. */
  approvalTimeoutMs: number | false
  /** Preset receiving raw cua; other composed presets receive cua_run_code. False registers raw cua globally. */
  agentPreset: string | false
  /** Register the `computer-use` skill while this provider runs and a skill registry is mounted. */
  offerSkill: boolean
  /** Dedicated persistent program limits, independent of the profile's PTC runtime. */
  standaloneRunCode: CuaStandaloneRunCodeConfig
  /** Legacy grants imported once into profile-scoped storage; later edits are ignored. */
  allowedApps: Array<Omit<CuaApplicationGrant, 'id'> & {
    /** Unbranded digest at the profile configuration boundary; admitted by the Config schema. */
    id: string
  }>
  /** Absolute executable inside the signed macOS helper .app; omission prepares the package-owned application. */
  helperPath?: string
  /** Maximum time in milliseconds for native component preparation. */
  buildTimeoutMs: number
  /** Deadline for one native operation, including capture and AX traversal. */
  timeoutMs: number
  /** Maximum time to connect to or start the shared native helper. */
  connectTimeoutMs: number
  /** Screenshot deadline including time queued behind other native operations. */
  screenshotTimeoutMs: number
  /** Deadline for each individual Accessibility system call. */
  axTimeoutMs: number
  /** Maximum bytes retained for one helper response frame. */
  maxResponseBytes: number
  /** Maximum installed application matches returned for one discovery query. */
  maxAppMatches: number
  /** Maximum bytes preserved from the system clipboard during one paste. */
  maxClipboardBytes: number
  /** Maximum wait for clipboard data consumption after the Paste command returns. */
  pasteReadTimeoutMs: number
  /** Maximum UTF-8 bytes admitted for one helper request frame. */
  maxRequestBytes: number
  /** Duration in milliseconds of one same-window drag. */
  dragDurationMs: number
  /** Maximum explicitly requested mouse-button hold in milliseconds; zero allows immediate release only. */
  maxClickHoldMs: number
  /** Number of movement segments dispatched during a drag. */
  dragSteps: number
  /** Delay in milliseconds after each Unicode key-down or key-up event. */
  textEventIntervalMs: number
  /** Native connection cleanup, socket-write and launcher termination budget in milliseconds. */
  graceMs: number
  /** Default node limit when an accessibility read omits maxElements. */
  maxElements: number
  /** Default depth limit when an accessibility read omits maxDepth. */
  maxDepth: number
}

/** Validate shared configuration for native providers. */
export const CuaConfig = Schema.object(CuaConfigFields) satisfies Schema<Record<string, unknown>, CuaConfig>
