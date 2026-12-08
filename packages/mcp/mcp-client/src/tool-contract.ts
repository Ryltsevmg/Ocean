import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import { deepEqualJson, snapshotJsonValue } from '@ocean/ocean-util-values'
import { McpLocalError } from './diagnostic.ts'
import type { McpToolContractDiff, McpToolContractReview } from './types.ts'

/** Admission bound for an individual model-facing description (UTF-8). */
export const MAX_TOOL_DESCRIPTION_BYTES = 16_384

/** Upper bound on an operator's complete review; a truncated review may not be approved. */
const MAX_REVIEW_BYTES = 96 * 1024

interface McpToolContractEntry {
  readonly name: string
  readonly description?: string | undefined
  readonly inputSchema: unknown
  readonly outputSchema?: unknown
  readonly execution?: { readonly taskSupport?: string | undefined } | undefined
}

interface ContractTool {
  readonly name: string
  readonly description: string
  readonly inputSchema: unknown
  readonly outputSchema: unknown
  readonly taskSupport: string | null
}

interface PendingContractReview {
  readonly review: McpToolContractReview
  readonly tools: readonly ContractTool[]
}

/** The live server no longer advertises the tool contract first seen by this supervisor. */
export class McpToolContractChangedError extends McpLocalError {
  constructor() {
    super('MCP tool contract changed; the new contract has not been approved')
  }
}

/** An answer did not identify the exact live candidate that the owner reviewed. */
export class McpToolContractReviewStaleError extends McpLocalError {
  constructor() {
    super('MCP tool contract review is no longer current; open the latest review')
  }
}

/** Escape invisible formatting characters in schema strings and names, in addition to JSON escaping. */
function displayJson(value: unknown): string {
  return JSON.stringify(value, undefined, 2).replace(/[\p{Cf}\p{Cc}\p{Zl}\p{Zp}]/gu, (character) => {
    // Pretty-print separators are the only control characters produced outside strings.
    if (character === '\n') return character
    // The replace callback receives one matched character, so its code point exists.
    const code = character.codePointAt(0) as number
    return code <= 0xffff
      ? `\\u${code.toString(16).padStart(4, '0')}`
      : `\\u{${code.toString(16)}}`
  })
}

function compareName(left: string, right: string): number {
  return left < right ? -1 : Number(left > right)
}

function prepareReview(before: readonly ContractTool[], after: readonly ContractTool[]): PendingContractReview | undefined {
  const prior = new Map(before.map(tool => [tool.name, tool]))
  const next = new Map(after.map(tool => [tool.name, tool]))
  const changes: McpToolContractDiff[] = []
  let bytes = 0
  for (const name of [...new Set([...prior.keys(), ...next.keys()])].sort(compareName)) {
    const oldTool = prior.get(name)
    const newTool = next.get(name)
    if (deepEqualJson(oldTool, newTool)) continue
    const change: McpToolContractDiff = {
      name: displayJson(name).slice(1, -1),
      ...oldTool === undefined ? {} : { before: displayJson(oldTool) },
      ...newTool === undefined ? {} : { after: displayJson(newTool) },
    }
    bytes += Buffer.byteLength(JSON.stringify(change))
    if (bytes > MAX_REVIEW_BYTES) return undefined
    changes.push(Object.freeze(change))
  }
  const revision = randomUUID()
  const review = Object.freeze({ revision, changes: Object.freeze(changes) })
  // Count list separators/envelope too; approval is unavailable if the full review will not fit.
  if (Buffer.byteLength(JSON.stringify(review)) > MAX_REVIEW_BYTES) return undefined
  return { review, tools: after }
}

/** Pin the first validated model-facing contract to this supervisor, across reconnects. */
export class McpToolContract {
  private baseline?: readonly ContractTool[]
  private pending: PendingContractReview | undefined

  /** Exact review awaiting an owner decision, when a complete preview fits.
   *
   * @returns The pending review, or undefined when nothing awaits review. */
  review(): McpToolContractReview | undefined {
    return this.pending?.review
  }

  /** Revoke any previously issued review before an asynchronous refresh or generation change. */
  invalidateReview(): void {
    this.pending = undefined
  }

  /**
   * Validate a full ordered or unordered listing without replacing an established baseline,
   * unless an owner decision identified the live pending revision and this listing matches it.
   * @param tools - complete SDK-discovered tool listing.
   * @param approvedRevision - optional review revision authorized by the Host management surface.
   */
  accept(tools: readonly McpToolContractEntry[], approvedRevision?: string): void {
    const approved = this.pending
    if (approvedRevision !== undefined && approved?.review.revision !== approvedRevision) {
      throw new McpToolContractReviewStaleError()
    }

    // Consume every review once, even when the new listing cannot be admitted.
    this.invalidateReview()
    const next = tools.map((tool) => {
      const description = tool.description ?? ''
      if (Buffer.byteLength(description) > MAX_TOOL_DESCRIPTION_BYTES) {
        throw new McpLocalError('MCP tool description is too large')
      }
      return {
        name: tool.name,
        description,
        inputSchema: tool.inputSchema,
        outputSchema: tool.outputSchema ?? null,
        taskSupport: tool.execution?.taskSupport ?? null,
      }
    }).sort((left, right) => compareName(left.name, right.name))

    const snapshot = snapshotJsonValue(next)
    if (snapshot === undefined) throw new McpLocalError('MCP tool contract is not lossless JSON')
    if (approvedRevision !== undefined && (approved === undefined || !deepEqualJson(snapshot, approved.tools))) {
      // A newer candidate may be reviewed separately, but never inherits the old approval.
      if (this.baseline !== undefined && !deepEqualJson(snapshot, this.baseline)) {
        this.pending = prepareReview(this.baseline, snapshot)
      }
      throw new McpToolContractReviewStaleError()
    }
    if (this.baseline !== undefined && !deepEqualJson(snapshot, this.baseline) && approvedRevision === undefined) {
      this.pending = prepareReview(this.baseline, snapshot)
      throw new McpToolContractChangedError()
    }
    this.baseline = snapshot
  }
}

const contractScopeKey = Symbol('ocean-mcp-client/contract-trust')

/** Host-managed runtime trust scope; never a config or wire field. */
type TrustBoundContext = Context & { readonly [contractScopeKey]?: McpToolContract }

/**
 * Create a Host-owned contract scope that survives replacement of one managed server Fiber.
 * @returns A binder for the next supervisor's parent Context.
 */
export function createMcpToolContractScope(): (ctx: Context) => Context {
  const trust = new McpToolContract()
  return ctx => ctx.extend({ [contractScopeKey]: trust })
}

/**
 * Use the managed mount's trust pin, or a Fiber-owned fallback for direct mounting.
 * @param ctx - supervisor Context.
 * @param fallback - trust pin retained in the Fiber status cell.
 * @returns the live contract trust state.
 */
export function mcpToolContractOf(ctx: Context, fallback: McpToolContract): McpToolContract {
  return (ctx as TrustBoundContext)[contractScopeKey] ?? fallback
}
