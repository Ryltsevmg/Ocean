/** Owner-directed GitHub publication. Each mutation has a durable intent and an independent observation. */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@ocean/ocean-agent'
import { TeamError } from './error.ts'
import type { TeamJournal } from './journal.ts'
import { validTeamPull } from './projection.ts'
import { createTeamGitHub } from './team-github.ts'
import { inspectTeamBranch, publishTeamBranch } from './team-publish.ts'
import type { TeamPullRecord, TeamPullRequest, TeamPullStatus, TeamWorktree } from './types.ts'

function observed(prior: TeamPullRecord, status: TeamPullStatus): TeamPullRecord {
  if (prior.status && prior.status.number !== status.number) {
    throw new TeamError('the pull request number changed. Check the original pull request', 'TEAM_PULL_REPLACED')
  }
  const phase = status.headSha !== prior.headSha ? 'changed'
    : status.state !== 'open' ? status.state
      : prior.phase === 'merging' ? 'merging' : 'tracking'
  return { ...prior, phase, status }
}

/** Read after a lost response. The caller never retries the mutation on transport failure. */
async function attempt(operation: () => Promise<void>, signal: AbortSignal): Promise<void> {
  try {
    await operation()
  } catch (_error) {
    // A transport failure can follow a successful remote write. Only the follow-up read can resolve it.
    signal.throwIfAborted()
  }
}

/**
 * Execute one serialized owner command. Never interpret replayed approval as a new command.
 * @param ctx - local Host with Git and GitHub access.
 * @param root - Lead holding the accepted task.
 * @param journal - exact writer checkpoint for each external operation.
 * @param checkout - verified current writer assignment.
 * @param request - explicit destination and observed version.
 * @param signal - owner cancellation.
 * @param limits - process deadlines.
 * @returns the latest confirmed observation or unresolved intent.
 */
export async function runTeamPull(
  ctx: Context, root: Agent, journal: TeamJournal, checkout: TeamWorktree, request: TeamPullRequest, signal: AbortSignal,
  limits: { timeoutMs: number; graceMs: number },
): Promise<TeamPullRecord> {
  const { taskId, expectedRevision: taskRevision, repository, base, expectedSha: headSha, action, expectedNumber } = request
  const initial: TeamPullRecord = { taskId, taskRevision, repository, base, headSha, phase: 'publishing' }
  const prior = journal.state(root).pulls?.find(item => item.taskId === taskId && item.taskRevision === taskRevision)
  if (!validTeamPull(initial) || base === checkout.branch || headSha.length !== 40 || checkout.pullRequest
    || (prior && (prior.repository !== repository || prior.base !== base || prior.headSha !== headSha))) {
    throw new TeamError('check the recorded GitHub repository, base and commit', 'TEAM_PULL_TARGET')
  }
  const target = { repository, base, headSha, branch: checkout.branch }
  const github = createTeamGitHub(ctx, signal, limits)
  const inspect = () => inspectTeamBranch(ctx, root, checkout, repository, signal, limits)
  const save = async (record: TeamPullRecord): Promise<TeamPullRecord> => {
    await journal.recordPull(root, record)
    return structuredClone(record)
  }
  const reconcile = async (record: TeamPullRecord): Promise<TeamPullRecord> => {
    const status = await github.find(target)
    if (status) return save(observed(record, status))
    if (record.phase === 'publishing' && await inspect() === 'published') return save({ ...record, phase: 'published' })
    if (record.phase === 'published') return record
    throw new TeamError('no matching pull request confirmed. Inspect GitHub before continuing', 'TEAM_PULL_UNCONFIRMED')
  }
  if (action === 'publish') {
    if (prior && prior.phase !== 'published') return reconcile(prior)
    const branch = await inspect()
    if (branch === 'absent') {
      if (prior) throw new TeamError('the published branch disappeared. Check GitHub', 'TEAM_PULL_CHANGED')
      await save(initial)
      await attempt(() => publishTeamBranch(ctx, root, checkout, repository, signal, limits), signal)
      if (await inspect() !== 'published') {
        throw new TeamError('branch publication was not confirmed. Inspect the remote branch', 'TEAM_PULL_UNCONFIRMED')
      }
    }
    const published = await save({ ...initial, phase: 'published' })
    const existing = await github.find(target)
    if (existing) return save(observed(published, existing))
    const creating = await save({ ...published, phase: 'creating' })
    await attempt(() => github.create(target, `Ocean task ${taskId}`), signal)
    return reconcile(creating)
  }
  if (!prior) throw new TeamError('publish the branch before checking the pull request', 'TEAM_PULL_MISSING')
  if (action === 'refresh') return reconcile(prior)
  if (prior.phase !== 'tracking' || prior.status?.ci !== 'passed' || prior.status.state !== 'open'
    || prior.status.headSha !== headSha || prior.status.number !== expectedNumber) {
    throw new TeamError('refresh the pull request and confirm its number, checks and commit', 'TEAM_PULL_NOT_READY')
  }
  const checked = await reconcile(prior)
  if (checked.phase !== 'tracking' || checked.status?.ci !== 'passed') return checked
  const merging = await save({ ...checked, phase: 'merging' })
  try {
    await github.merge(target, expectedNumber)
  } catch (error) {
    signal.throwIfAborted()
    // A failed preflight sent no PUT. A failed transport can still have merged the commit.
    if (error instanceof TeamError && error.code === 'TEAM_GITHUB_MISMATCH') return reconcile(checked)
  }
  return reconcile(merging)
}
