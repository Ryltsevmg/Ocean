/** GitHub REST protocol tests with no network or access to the user's gh profile. */
import { Context } from '@deepseek-ai/cordis'
import LocalSubprocessRuntime from '@ocean/ocean-subprocess-local'
import { expect, it, onTestFinished, vi } from 'vitest'
import { createTeamGitHub } from '../src/team-github.ts'
import * as publish from '../src/team-publish.ts'
import { TeamError } from '../src/error.ts'

const target = { repository: 'Org/Repo', base: 'release/v1', branch: 'codex/team-' + 'a'.repeat(32), headSha: 'b'.repeat(40) }
const repo = { full_name: 'org/repo' }
const pr = {
  head: { ref: target.branch, repo, sha: target.headSha }, base: { ref: target.base, repo },
  draft: false, state: 'open', merged_at: null, number: 42,
}
const run = { head_sha: target.headSha, name: 'lint', status: 'completed', conclusion: 'success' }
const runs = { total_count: 1, check_runs: [run] }
const statuses = { total_count: 1, sha: target.headSha, statuses: [{ context: 'build', state: 'success' }], state: 'success' }
const noStatuses = { ...statuses, total_count: 0, statuses: [], state: 'pending' }

async function fixture(...responses: unknown[]) {
  const ctx = new Context()
  const controller = new AbortController()
  await ctx.plugin(LocalSubprocessRuntime)
  const runtime = ctx.subprocess
  const host = vi.spyOn(publish, 'teamGitHubHost').mockResolvedValue({
    runtime, home: '/home', executable: '/bin/gh', env: { GH_HOST: 'github.com' }, path: '/bin',
  })
  const spawn = vi.spyOn(runtime, 'spawn').mockImplementation(() => {
    const data = responses.shift()
    const text = JSON.stringify(data)
    if (!text) throw new Error('unexpected command')
    return {
      done: Promise.resolve({ exitCode: data === 'offline' ? 1 : 0, signal: null }),
      stdin: undefined, stdout: undefined, stderr: undefined, control: undefined,
      collected: { stdout: { readFrom: () => ({ text, nextOffset: text.length, lossy: data === 'truncated' }) } },
      terminate: vi.fn(), waitForExit: async () => true,
    }
  })
  onTestFinished(async () => {
    spawn.mockRestore()
    host.mockRestore()
    await ctx.fiber.dispose()
  })
  const github = createTeamGitHub(ctx, controller.signal, { timeoutMs: 2000, graceMs: 500 })
  return { github, host, spawn, controller }
}

it('pins the host and branches, sends the title via stdin and rechecks CI before a SHA-guarded merge', async () => {
  const { github, spawn } = await fixture([], pr, [pr], runs, statuses, pr, { merged: true })
  expect(await github.find(target)).toBeNull()
  const title = '--repo another/project $(echo nope)'
  await github.create(target, title)
  await github.merge(target, 42)
  const requests = spawn.mock.calls.map(([spec]) => spec)
  expect(requests.map(call => call.argv.slice(5, 7))).toEqual([
    ['GET', 'repos/Org/Repo/pulls?state=all&head=Org%3Acodex%2Fteam-' + 'a'.repeat(32) + '&base=release%2Fv1&per_page=2'],
    ['POST', 'repos/Org/Repo/pulls'], ['GET', requests[0]?.argv[6]],
    ['GET', 'repos/Org/Repo/commits/' + target.headSha + '/check-runs?filter=latest&per_page=100'],
    ['GET', 'repos/Org/Repo/commits/' + target.headSha + '/status?per_page=100'],
    ['GET', 'repos/Org/Repo/pulls/42'], ['PUT', 'repos/Org/Repo/pulls/42/merge'],
  ])
  for (const request of requests) {
    expect(request.argv.slice(0, 5)).toEqual(['/bin/gh', 'api', '--hostname', 'github.com', '--method'])
    expect(request.argv).not.toContain(title)
    expect(request.cwd).toBe('/home')
  }
  expect(requests[1]?.stdio.stdin).toEqual({ data: JSON.stringify({ head: target.branch, base: target.base, title, draft: false }) })
  expect(requests[6]?.stdio.stdin).toEqual({ data: JSON.stringify({ sha: target.headSha }) })
})

it('rejects invalid destinations, titles and ambiguous or unrelated pull requests', async () => {
  const { github, spawn } = await fixture([pr, pr], [{ ...pr, draft: true }], [{ ...pr, head: { ...pr.head, repo: { full_name: 'fork/repo' } } }])
  for (const changes of [{ repository: 'https://example.test/owner/repo' }, { headSha: 'HEAD' }, { branch: 'other' },
    { base: '../main' }, { base: 'bad..name' }, { base: 'bad.lock' }, { base: target.branch }]) {
    await expect(github.find({ ...target, ...changes })).rejects.toMatchObject({ code: 'TEAM_GITHUB_TARGET' })
  }
  await expect(github.create(target, 'x\ny')).rejects.toMatchObject({ code: 'TEAM_GITHUB_TITLE' })
  expect(spawn).not.toHaveBeenCalled()
  for (const code of ['TEAM_GITHUB_UNCONFIRMED', 'TEAM_GITHUB_MISMATCH', 'TEAM_GITHUB_MISMATCH']) {
    await expect(github.find(target)).rejects.toMatchObject({ code })
  }
})

it('returns a changed head for reconciliation and never merges a different or closed revision', async () => {
  const changed = { ...pr, head: { ...pr.head, sha: 'd'.repeat(40) } }
  const closed = { ...pr, state: 'closed' }
  const { github, spawn } = await fixture([changed], [closed], [{ ...closed, merged_at: '2026-01-01' }], [changed], [closed], [])
  expect(await github.find(target)).toMatchObject({ headSha: changed.head.sha, ci: 'unknown' })
  expect(await github.find(target)).toMatchObject({ state: 'closed' })
  expect(await github.find(target)).toMatchObject({ state: 'merged' })
  for (let i = 0; i < 3; i++) await expect(github.merge(target, 42)).rejects.toMatchObject({ code: 'TEAM_GITHUB_MISMATCH' })
  expect(spawn.mock.calls.every(([call]) => call.argv.includes('GET'))).toBe(true)
})

it.each([
  [runs, noStatuses, 'passed'], [runs, statuses, 'passed'], [{ total_count: 0, check_runs: [] }, noStatuses, 'unknown'],
  [{ ...runs, total_count: 2 }, statuses, 'unknown'], [runs, { ...statuses, sha: 'd'.repeat(40) }, 'unknown'],
  [{ ...runs, check_runs: [{ ...run, head_sha: 'd'.repeat(40) }] }, statuses, 'unknown'],
  [{ ...runs, check_runs: [{ ...run, status: 'queued', conclusion: null }] }, noStatuses, 'pending'],
  [{ ...runs, check_runs: [{ ...run, conclusion: 'cancelled' }] }, statuses, 'failed'],
  [runs, { ...statuses, statuses: [{ context: 'ci', state: 'pending' }], state: 'pending' }, 'pending'],
  [runs, { ...statuses, statuses: [{ context: 'ci', state: 'error' }], state: 'failure' }, 'failed'],
  [runs, { ...statuses, state: 'failure' }, 'failed'],
])('evaluates checks and combined status only on matching complete results %#', async (checks, status, ci) => {
  const { github } = await fixture([pr], checks, status)
  expect((await github.find(target))?.ci).toBe(ci)
})

it('never retries a write or exposes raw failure output and preserves caller cancellation', async () => {
  const { github, host, spawn, controller } = await fixture('offline', 'truncated', { ...pr, state: 'closed' }, [pr], runs, statuses, pr, { merged: false })
  for (const code of ['TEAM_GITHUB_UNCONFIRMED', 'TEAM_GITHUB_UNCONFIRMED', 'TEAM_GITHUB_MISMATCH']) {
    await expect(github.create(target, 'fix')).rejects.toMatchObject({ code })
  }
  await expect(github.merge(target, 42)).rejects.toMatchObject({ code: 'TEAM_GITHUB_UNCONFIRMED' })
  expect(spawn.mock.calls.filter(([call]) => call.argv.includes('PUT'))).toHaveLength(1)
  host.mockRejectedValueOnce(new TeamError('local only', 'TEAM_GITHUB_LOCAL'))
  await expect(github.find(target)).rejects.toMatchObject({ code: 'TEAM_GITHUB_LOCAL' })
  controller.abort(new Error('cancelled'))
  await expect(github.find(target)).rejects.toThrow('cancelled')
})

it('stops before PUT when CI changes, revalidation fails or the pull request moves during CI reads', async () => {
  const { github, spawn } = await fixture(
    [pr], runs, { ...statuses, state: 'failure' },
    [pr], runs, statuses, { ...pr, head: { ...pr.head, sha: 'd'.repeat(40) } },
    [pr], runs, statuses, { ...pr, base: { ...pr.base, ref: 'different' } },
    [pr], runs, statuses, 'offline',
  )
  for (let i = 0; i < 4; i++) await expect(github.merge(target, 42)).rejects.toMatchObject({ code: 'TEAM_GITHUB_MISMATCH' })
  expect(spawn.mock.calls.every(([call]) => call.argv.includes('GET'))).toBe(true)
})
