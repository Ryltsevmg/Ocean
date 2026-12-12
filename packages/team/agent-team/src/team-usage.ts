/** Durable per-session model accounting and a single-cut Team rollup. */
import { z } from 'zod'
import type {} from '@ocean/ocean-compaction/types'
import { lastAssistantStreamChunk } from '@ocean/ocean-llm/assistant-stream'
import type { SessionEvent, SessionId } from '@ocean/ocean-session'
import type { ProjectionDefinition } from '@ocean/ocean-session-projection'
import { TeamError } from './error.ts'
import type { TeamUsageSummary } from './types.ts'

const count = z.number().int().nonnegative()
const usageSchema = z.strictObject({
  requests: count,
  unknownRequests: count,
  knownTokens: count,
  activeMs: count,
  firstAt: count.nullable(),
  lastAt: count.nullable(),
  openAt: count.nullable(),
  interrupted: z.boolean(),
})

/** Confirmed attempts, exact reported tokens and turn timing, excluding the inherited Session prefix. */
export type TeamUsage = z.infer<typeof usageSchema>

const stateSchema = z.strictObject({ inherited: count, usage: usageSchema })
/** Projection checkpoint with the exact inherited prefix length. */
export type TeamUsageState = z.infer<typeof stateSchema>

const sampleSchema = z.object({
  inputTokens: count, outputTokens: count, cacheReadTokens: count.optional(), cacheWriteTokens: count.optional(),
  reasoningTokens: count.optional(), totalTokens: count.optional(),
})

function exactTokens(event: SessionEvent<'assistant/message' | 'assistant/attempt' | 'compaction/summary'>): number | undefined {
  const reported = event.type === 'assistant/message' ? event.data.usage : undefined
  const sample = sampleSchema.safeParse(event.type === 'compaction/summary'
    ? event.data.usage
    : reported ?? lastAssistantStreamChunk(event.data.stream, 'usage')?.usage)
  if (!sample.success) return undefined
  const { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, reasoningTokens, totalTokens } = sample.data
  if (reasoningTokens !== undefined && reasoningTokens > outputTokens) return undefined
  const minimum = inputTokens + outputTokens + (cacheReadTokens ?? 0) + (cacheWriteTokens ?? 0)
  if (totalTokens !== undefined && totalTokens < minimum) return undefined
  if (cacheReadTokens === undefined || cacheWriteTokens === undefined) return totalTokens
  return totalTokens !== undefined && totalTokens !== minimum ? undefined : minimum
}

function apply(state: TeamUsageState, event: SessionEvent): TeamUsageState {
  if (event.seq < state.inherited) return state
  const { usage } = state
  const previous = usage.lastAt ?? 0
  const time = Math.max(event.time, previous)
  const next = { ...usage, firstAt: usage.firstAt ?? time, lastAt: time }
  switch (event.type) {
    case 'turn/start':
      if (usage.openAt !== null) {
        next.interrupted = true
        next.activeMs += previous - usage.openAt
      }
      next.openAt = time
      break
    case 'turn/end':
      if (event.data.reason.kind === 'interrupted') next.interrupted = true
      if (usage.openAt === null) next.interrupted = true
      else next.activeMs += time - usage.openAt
      next.openAt = null
      break
    case 'compaction/summary':
    case 'assistant/message':
    case 'assistant/attempt': {
      if (event.type === 'compaction/summary' && event.data.llmStreamCall !== true) return state
      const tokens = exactTokens(event)
      next.requests++
      if (tokens === undefined || !Number.isSafeInteger(tokens + usage.knownTokens)) next.unknownRequests++
      else next.knownTokens += tokens
      break
    }
    default:
      return state
  }
  return { ...state, usage: next }
}

/** Count Assistant settlements and marked compaction summaries once, regardless of usage chunks or retry scheduling. */
export const teamUsageDefinition = {
  key: 'teamUsage',
  stateVersion: 2,
  stateSchema,
  init: (_header, inherited) => ({
    inherited,
    usage: {
      requests: 0, unknownRequests: 0, knownTokens: 0, activeMs: 0,
      firstAt: null, lastAt: null, openAt: null, interrupted: false,
    },
  }),
  apply,
} satisfies ProjectionDefinition<'teamUsage', TeamUsageState>

/** One observed member. Omit usage for an inaccessible or external Session. */
export interface TeamUsageMember {
  readonly id: SessionId
  readonly usage?: TeamUsage
  readonly running: boolean
}

/**
 * Sum confirmed work once per Session. Wall time spans the first through last turn, including gaps.
 * Only a live open turn advances with the clock. An abandoned turn cannot charge downtime after restart.
 * @param members - root and flattened descendants from the same team, latest observation last.
 * @param now - observation time in Unix milliseconds.
 * @throws TeamError if the combined counts cannot be represented exactly.
 * @returns per-member figures and team totals. Incomplete figures exclude unavailable or unsettled usage.
 */
export function summarizeTeamUsage(members: readonly TeamUsageMember[], now: number): TeamUsageSummary {
  const total = { requests: 0, unknownRequests: 0, knownTokens: 0, activeMs: 0, incomplete: false }
  let first = Infinity
  let last = 0
  const unique = new Map(members.map(member => [member.id, member]))
  const rows = Array.from(unique.values(), ({ id, usage, running }) => {
    if (!usage) {
      total.incomplete = true
      return { id, unavailable: true as const }
    }
    const { firstAt, lastAt, openAt, requests, unknownRequests, knownTokens } = usage
    const end = Math.max(lastAt ?? 0, running && openAt !== null ? now : 0)
    const activeMs = usage.activeMs + (openAt === null ? 0 : end - openAt)
    const incomplete = usage.interrupted || unknownRequests > 0 || openAt !== null
    if (firstAt !== null) first = Math.min(first, firstAt)
    last = Math.max(last, end)
    total.requests += requests
    total.unknownRequests += unknownRequests
    total.knownTokens += knownTokens
    total.activeMs += activeMs
    total.incomplete ||= incomplete
    return {
      id, unavailable: false as const, requests, unknownRequests, knownTokens, activeMs,
      wallMs: firstAt === null ? 0 : end - firstAt, incomplete,
    }
  })
  if (![total.requests, total.knownTokens, total.unknownRequests, total.activeMs].every(Number.isSafeInteger)) {
    throw new TeamError('Team usage exceeds the safe integer range. Inspect individual sessions.', 'TEAM_USAGE_OVERFLOW')
  }
  return { ...total, members: rows, wallMs: first === Infinity ? 0 : last - first }
}
