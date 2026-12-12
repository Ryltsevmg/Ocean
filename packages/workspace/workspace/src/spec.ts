/**
 * The workspace domain declarations: record schemas and the `defineDomain`
 * specs the registry opens. The zod schemas validate the shipped formats at
 * the durability boundary and are the direct source of a future RPC wire
 * projection.
 * @module @ocean/ocean-workspace/src/spec
 */

import { z } from 'zod'
import { brandString } from '@ocean/ocean-brand'
import type { SessionId } from '@ocean/ocean-session'
import { defineDomain, domainTable } from '@ocean/ocean-storage-domain'
import type { WorkspaceId, WorkspaceKnowledge, WorkspaceTeamRevision, WorkspaceTeamSettings } from './types.ts'

/** Workspace id schema at the durable boundary; branding has no runtime representation. */
const workspaceId = z.string().transform(value => value as WorkspaceId)

const sessionId = z.string().transform(value => brandString<SessionId>(value))

/**
 * Durable shape of one workspace record. `path` is the `fs.realpath` canon
 * stamped at create; `sessionIds` is the ordered ownership account (array
 * order is display order); timestamps are ISO-8601 strings.
 */
export const workspaceRecord = z.object({
  path: z.string(),
  title: z.string(),
  sessionIds: z.array(sessionId),
  createdAt: z.string(),
  updatedAt: z.string(),
})

/** One stored workspace record, inferred from {@link workspaceRecord}. */
export type WorkspaceRecord = z.infer<typeof workspaceRecord>

/**
 * Recoverable two-write mutation marker. The marker is persisted before the
 * record/order pair can diverge, so startup can distinguish an interrupted
 * registry operation from unexplained medium corruption.
 */
const workspacePendingMutation = z.discriminatedUnion('operation', [
  z.object({ operation: z.literal('create'), workspaceId }),
  z.object({ operation: z.literal('delete'), workspaceId }),
])

/**
 * Durable registry state. `initialized` distinguishes a valid empty registry
 * from one that still needs the header-only history bootstrap;
 * `workspaceIds` is the authoritative display order. `archivedSessionIds` is
 * the registry-global archive set layered over workspace accounting: an
 * archived session keeps its `sessionIds` slot (unarchiving must restore the
 * position), so the set never participates in the one-owner accounting
 * invariant. `pinnedSessionIds` is the registry-global pin set in pin order
 * (most recently pinned first); pinning and archival are mutually
 * exclusive, so archiving drops the session's pin. Both session sets are
 * defaulted so records written before the fields parse unchanged.
 */
export const workspaceDomainState = z.object({
  initialized: z.boolean(),
  /** First-use Workspace identity, retained after its registration is deleted. */
  defaultWorkspaceId: workspaceId.optional(),
  workspaceIds: z.array(workspaceId),
  archivedSessionIds: z.array(sessionId).default([]),
  pinnedSessionIds: z.array(sessionId).default([]),
  pendingMutation: workspacePendingMutation.optional(),
})

/** Durable registry state inferred from {@link workspaceDomainState}. */
export type WorkspaceDomainState = z.infer<typeof workspaceDomainState>

/**
 * Durable shape of one workspace's preset row. `defaultAgentPreset` is the
 * workspace-scoped agent preset reference, stored as given: validating it
 * against the preset catalog belongs to consumers, not to this storage owner.
 */
export const workspacePresetRecord = z.object({
  defaultAgentPreset: z.string(),
})

/** One stored workspace preset row, inferred from {@link workspacePresetRecord}. */
export type WorkspacePresetRecord = z.infer<typeof workspacePresetRecord>

/**
 * The workspace preset domain spec: one `presets` table keyed by
 * {@link WorkspaceId}. It is a unit separate from the `workspace` domain so a
 * downgraded reader that rewrites workspace records (rename, attach)
 * publishes only its own unit and never drops preset rows. The registry is
 * the only writer and holds the `workspace` writer lock across each write to
 * this unit.
 */
export const workspacePresetDomainSpec = defineDomain({
  name: 'workspace_preset',
  version: 1,
  tables: { presets: domainTable<WorkspaceId, WorkspacePresetRecord>(workspacePresetRecord) },
})

const route = z.object({
  provider: z.string().trim().min(1),
  model: z.string().trim().min(1),
  reasoningEffort: z.string().trim().min(1).optional(),
}).strict()

const role = z.object({
  preset: z.string().trim().min(1),
  primary: route.optional(),
  fallback: route.optional(),
}).strict().refine(({ primary, fallback }) => fallback === undefined || (
  primary !== undefined && (primary.provider !== fallback.provider || primary.model !== fallback.model
    || primary.reasoningEffort !== fallback.reasoningEffort)
), 'a fallback requires a distinct primary model profile')

/** Team settings have their own unit so 1.1.8 preset and Workspace writes cannot discard them. */
export const workspaceTeamRecord = z.object({
  revision: z.string().min(1).transform(value => brandString<WorkspaceTeamRevision>(value)),
  maxParallel: z.number().int().positive(),
  roles: z.array(role).refine(rows => new Set(rows.map(row => row.preset)).size === rows.length, 'duplicate team role'),
}).strict() as z.ZodType<WorkspaceTeamSettings>

const credentials = [
  /(?:password|passwd|пароль|секрет|токен|api[ _-]?key|token|secret|authorization|cookie|private[ _-]?key)\s*["']?\s*[:=]/iu,
  /bearer\s+\S|-----BEGIN .*PRIVATE KEY|:\/\/[^/\s]+@/iu,
  /(?:sk-|gh[pousr]_|github_pat_|AKIA|xox[baprs]-)[\w-]{8,}|[?&](?:key|sig|signature|auth)=/iu,
]
const plainText = z.string().trim().min(1).refine((value) => {
  const normalized = value.normalize('NFKC')
  return !credentials.some(pattern => pattern.test(normalized))
})

/** Validate the full collection on reads and before replacing a stored revision. */
export const knowledgeRecord = z.object({
  revision: z.uuidv4().transform(value => brandString<WorkspaceTeamRevision>(value)),
  entries: z.array(z.object({
    kind: z.enum(['decision', 'rule', 'finding']),
    text: plainText.max(500),
    source: plainText.max(160),
    confirmedAt: z.iso.datetime(),
  }).strict()).max(24),
}).strict() as z.ZodType<WorkspaceKnowledge>

/** Project team settings keyed by immutable Workspace identity. */
export const workspaceTeamDomainSpec = defineDomain({
  name: 'workspace_team',
  version: 1,
  tables: {
    knowledge: domainTable<WorkspaceId, WorkspaceKnowledge>(knowledgeRecord),
    teams: domainTable<WorkspaceId, WorkspaceTeamSettings>(workspaceTeamRecord),
    chats: domainTable<WorkspaceId, SessionId>(z.string()
      .refine(value => value.startsWith('session-team-') && z.uuidv4().safeParse(value.slice('session-team-'.length)).success)
      .transform(value => brandString<SessionId>(value))),
  },
})

/**
 * The workspace domain spec: one `workspaces` table keyed by
 * {@link WorkspaceId} plus the bootstrap/order singleton. The registry opens
 * this through `ctx.storage.domain`; the spec object is the single source of
 * the domain's identity, version, and schemas.
 */
export const workspaceDomainSpec = defineDomain({
  name: 'workspace',
  version: 2,
  global: {
    schema: workspaceDomainState,
    initial: { initialized: false, workspaceIds: [], archivedSessionIds: [], pinnedSessionIds: [] },
  },
  tables: { workspaces: domainTable<WorkspaceId, WorkspaceRecord>(workspaceRecord) },
})
