/** Bounded renderer metadata shared with the Desktop Host selector. */
import { z } from 'zod'

const rows = z.array(z.strictObject({
  id: z.string().min(1).max(128),
  title: z.string().max(256),
})).max(50).refine(items => new Set(items.map(row => row.id)).size === items.length)

const publicationSchema = z.strictObject({
  revision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  sessions: rows,
  projects: rows.optional(),
  running: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
  pendingApprovals: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  pendingQuestions: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
})

/** One renderer’s projects, recent Sessions and totals across all its Sessions. */
export type DesktopHostPublication = z.infer<typeof publicationSchema>

/**
 * Validate IPC metadata without accepting credentials or unbounded fields.
 * @param value - Renderer-provided publication.
 * @returns The publication, or undefined for invalid input.
 */
export function readDesktopHostPublication(value: unknown): DesktopHostPublication | undefined {
  const result = publicationSchema.safeParse(value)
  return result.success ? result.data : undefined
}
