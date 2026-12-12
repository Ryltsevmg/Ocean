/** Local GitHub CLI access for a single writer branch. The caller owns consent and reconciliation. */
import type { Context } from '@deepseek-ai/cordis'
import { z } from 'zod'
import { TeamError } from './error.ts'
import { teamGitHubHost, validTeamBranch } from './team-publish.ts'
import type { TeamPullStatus } from './types.ts'

/** Pinned GitHub.com destination and writer revision from the Lead journal. */
export interface TeamGitHubTarget {
  readonly repository: string
  readonly base: string
  readonly branch: string
  readonly headSha: string
}

/** A mutation is attempted once. Confirm outcomes with a fresh lookup. */
export interface TeamGitHub {
  /**
   * @param target - repository, base, writer and expected commit.
   * @returns the unique matching PR or null. A changed head has unknown CI.
   */
  find(target: TeamGitHubTarget): Promise<TeamPullStatus | null>
  /**
   * @param target - verified destination of the published branch.
   * @param title - pull request title sent as JSON.
   */
  create(target: TeamGitHubTarget, title: string): Promise<void>
  /**
   * @param target - destination and exact commit approved by the owner.
   * @param number - pull request selected by the owner.
   */
  merge(target: TeamGitHubTarget, number: number): Promise<void>
}

const sha = z.string().regex(/^[0-9a-f]{40}$/u)
const side = z.object({ ref: z.string(), repo: z.object({ full_name: z.string() }) })
const pull = z.object({
  number: z.int().positive(), state: z.enum(['open', 'closed']), merged_at: z.string().min(1).nullable(),
  head: side.extend({ sha }), base: side, draft: z.boolean(),
})
const label = z.string().min(1).max(255).regex(/^[^\p{Cc}\p{Cf}]+$/u)
const runs = z.object({
  total_count: z.int().nonnegative(),
  check_runs: z.array(z.object({
    head_sha: sha, name: label, status: z.string(), conclusion: z.string().nullable(),
  })),
})
const statuses = z.object({
  total_count: z.int().nonnegative(), sha, state: z.enum(['pending', 'failure', 'success']),
  statuses: z.array(z.object({ context: label, state: z.enum(['error', 'failure', 'pending', 'success']) })),
})

function validate(target: TeamGitHubTarget): void {
  if (!validTeamBranch(target.repository, target.branch, target.headSha)
    || !/^[a-z0-9_][a-z0-9._-]*(?:\/[a-z0-9_][a-z0-9._-]*)*$/iu.test(target.base)
    || target.base.includes('..') || /(?:\.|\.lock)(?:\/|$)/u.test(target.base)
    || target.base === target.branch) {
    throw new TeamError('select an explicit GitHub owner/repository, base, writer branch and full commit', 'TEAM_GITHUB_TARGET')
  }
}

function verify(target: TeamGitHubTarget, pr: z.infer<typeof pull>): void {
  if (pr.head.ref !== target.branch || pr.base.ref !== target.base || pr.draft
    || [pr.head, pr.base].some(item => item.repo.full_name.toLowerCase() !== target.repository.toLowerCase())) {
    throw new TeamError('check the repository, branches and draft state on GitHub', 'TEAM_GITHUB_MISMATCH')
  }
}

function ciStatus(headSha: string, a: z.infer<typeof runs>, b: z.infer<typeof statuses>): Pick<TeamPullStatus, 'ci' | 'checks'> {
  if (a.total_count !== a.check_runs.length || b.total_count !== b.statuses.length
    || b.sha !== headSha || a.check_runs.some(run => run.head_sha !== headSha)) return { ci: 'unknown', checks: [] }
  const checks: string[] = []
  let failed = false
  let pending = false
  for (const run of a.check_runs) {
    const state = run.status === 'completed' ? run.conclusion : 'pending'
    pending ||= state === 'pending'
    failed ||= state !== 'success' && state !== 'pending'
    checks.push(run.name + ': ' + (state === 'success' || state === 'pending' ? state : 'failed'))
  }
  for (const status of b.statuses) {
    pending ||= status.state === 'pending'
    failed ||= status.state === 'failure' || status.state === 'error'
    checks.push(status.context + ': ' + status.state)
  }
  if (b.total_count) {
    pending ||= b.state === 'pending'
    failed ||= b.state === 'failure'
  }
  return { ci: failed ? 'failed' : pending ? 'pending' : checks.length ? 'passed' : 'unknown', checks }
}

/**
 * Use the signed-in local user's GitHub CLI profile outside the project. No shell, project configuration or token forwarding.
 * @param ctx - local Host subprocess service.
 * @param signal - caller cancellation.
 * @param limits - per-request timeout and process shutdown grace.
 * @returns a GitHub.com-only client with no automatic mutation retries.
 */
export function createTeamGitHub(
  ctx: Context, signal: AbortSignal, limits: { timeoutMs: number; graceMs: number },
): TeamGitHub {
  async function api<T>(schema: z.ZodType<T>, method: 'GET' | 'POST' | 'PUT', endpoint: string, data?: object): Promise<T> {
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(limits.timeoutMs)])
    try {
      deadline.throwIfAborted()
      const { runtime, home, executable, env } = await teamGitHubHost(ctx, deadline)
      deadline.throwIfAborted()
      const child = runtime.spawn({
        argv: [executable, 'api', '--hostname', 'github.com', '--method', method, endpoint, ...data ? ['--input', '-'] : []],
        cwd: home, signal: deadline, graceMs: limits.graceMs,
        stdio: { stdin: data ? { data: JSON.stringify(data) } : 'ignore', stdout: { maxBytes: 4_194_304 }, stderr: { maxBytes: 4096 } },
        env,
      })
      const outcome = await child.done
      const stopped = await child.waitForExit(deadline)
      deadline.throwIfAborted()
      const output = child.collected.stdout?.readFrom(0)
      if (stopped && outcome.exitCode === 0 && output && !output.lossy) return schema.parse(JSON.parse(output.text))
    } catch (error) {
      signal.throwIfAborted()
      if (error instanceof TeamError) throw error
      // CLI output, transport exceptions and schema errors may contain private repository data.
    }
    throw new TeamError('GitHub did not confirm the response. Refresh the pull request before retrying.', 'TEAM_GITHUB_UNCONFIRMED')
  }

  async function find(target: TeamGitHubTarget): Promise<TeamPullStatus | null> {
    validate(target)
    const { branch, repository, headSha, base } = target
    const head = repository.slice(0, repository.indexOf('/')) + ':' + branch
    const query = new URLSearchParams({ state: 'all', head, base, per_page: '2' })
    const [pr] = await api(z.array(pull).max(1), 'GET', 'repos/' + repository + '/pulls?' + query.toString())
    if (!pr) return null
    verify(target, pr)
    const state = pr.merged_at ? 'merged' : pr.state
    const status: TeamPullStatus = { number: pr.number, headSha: pr.head.sha, state, ci: 'unknown', checks: [] }
    if (pr.head.sha !== headSha || state !== 'open') return status
    const commit = 'repos/' + repository + '/commits/' + headSha
    const a = await api(runs, 'GET', commit + '/check-runs?filter=latest&per_page=100')
    const b = await api(statuses, 'GET', commit + '/status?per_page=100')
    return { ...status, ...ciStatus(headSha, a, b) }
  }

  async function readyToMerge(target: TeamGitHubTarget, number: number, endpoint: string): Promise<boolean> {
    const current = await find(target)
    if (current?.number !== number || current.state !== 'open' || current.ci !== 'passed' || current.headSha !== target.headSha) return false
    // A retarget or close can race the two CI reads. GitHub enforces the head SHA on the subsequent PUT.
    const latest = await api(pull, 'GET', endpoint)
    verify(target, latest)
    return latest.number === number && latest.state === 'open' && !latest.merged_at && latest.head.sha === target.headSha
  }

  return {
    find,
    async create(target, title) {
      validate(target)
      if (!title.trim() || /\p{Cc}/u.test(title)) throw new TeamError('provide a one-line pull request title', 'TEAM_GITHUB_TITLE')
      const { repository, base, branch, headSha } = target
      const pr = await api(pull, 'POST', 'repos/' + repository + '/pulls', { head: branch, base, title, draft: false })
      verify(target, pr)
      if (pr.head.sha !== headSha || pr.state !== 'open') {
        throw new TeamError('refresh the created pull request and review its current head', 'TEAM_GITHUB_MISMATCH')
      }
    },
    async merge(target, number) {
      const endpoint = 'repos/' + target.repository + '/pulls/' + String(number)
      let ready: boolean
      try {
        ready = await readyToMerge(target, number, endpoint)
      } catch (error) {
        signal.throwIfAborted()
        throw new TeamError('merge was not sent. Refresh the pull request and checks', 'TEAM_GITHUB_MISMATCH', { cause: error })
      }
      if (!ready) throw new TeamError('refresh the pull request and verify its number, commit and CI', 'TEAM_GITHUB_MISMATCH')
      await api(z.object({ merged: z.literal(true) }), 'PUT', endpoint + '/merge', { sha: target.headSha })
    },
  }
}
