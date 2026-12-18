/** Real Git snapshots for independent review and QA, isolated from the caller's checkout. */
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import AgentLoop from '@ocean/ocean-agent-loop'
import { mountAgentLoopTestDependencies } from '@ocean/ocean-agent-loop-testkit'
import LocalFileSystem from '@ocean/ocean-fs-local'
import { SandboxProvider, type ConfinedArgv } from '@ocean/ocean-sandbox'
import { LocalSandboxProvider } from '@ocean/ocean-sandbox-local'
import SandboxPolicyService from '@ocean/ocean-sandbox-policy'
import { SessionId } from '@ocean/ocean-session'
import type { SubagentActivationSpec } from '@ocean/ocean-subagent'
import LocalSubprocessRuntime from '@ocean/ocean-subprocess-local'
import * as WorkspaceGit from '@ocean/ocean-workspace-changes/startup'
import { expect, it, onTestFinished, vi } from 'vitest'
import { outsideTempWorkspaceParent } from '../../../../scripts/snapshot-workspace-parent.ts'
import { MockAdapter } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { mountWorkingDirectoryFixture } from '../../../subagent/subagent/tests/working-directory-fixture.ts'
import { commitTeamWorktree, prepareTeamReviewWorktree, prepareTeamWorktree, verifyPendingCommit, verifyTeamHandoffWorktree } from '../src/team-worktree.ts'
import { TeamTaskId } from '../src/types.ts'

class GitFixtureSandbox extends SandboxProvider {
  async confine(argv: readonly string[]): Promise<ConfinedArgv> {
    return { argv: [...argv], enforcement: 'full', workspaceOutsideTemp: true, denialSignatures: [], runnerFailureRules: [] }
  }
}

function git(cwd: string, ...args: string[]) {
  return execFileSync('git', ['-c', 'user.name=Review', '-c', 'user.email=review@example.invalid',
    '-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', ...args], {
    cwd, encoding: 'utf8', env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
  }).trim()
}

const limits = { timeoutMs: 30_000, graceMs: 3_000 }
// Real Git processes can exceed Vitest's 5 s default under v8 coverage.
const testTimeout = { timeout: 90_000 }

async function fixture() {
  const root = realpathSync(mkdtempSync(join(outsideTempWorkspaceParent(), 'ocean review-')))
  const ctx = new Context()
  onTestFinished(async () => {
    await ctx.fiber.dispose()
    rmSync(root, { recursive: true, force: true })
  })
  git(root, 'init', '--quiet')
  writeFileSync(join(root, 'result'), 'base')
  git(root, 'add', 'result')
  git(root, 'commit', '--quiet', '-m', 'initial')
  await mountAgentLoopTestDependencies(ctx)
  await mountWorkingDirectoryFixture(ctx)
  await ctx.plugin(SandboxPolicyService, { mode: 'workspace-write', workspaceRoot: root })
  await ctx.plugin(LocalSubprocessRuntime)
  await ctx.plugin(LocalFileSystem, { cwd: root })
  if (process.platform === 'darwin') await ctx.plugin(LocalSandboxProvider)
  else await ctx.plugin(GitFixtureSandbox)
  await ctx.plugin(WorkspaceGit, { timeoutMs: 30_000, outputMaxBytes: 8 * 1024 * 1024 })
  await ctx.plugin(AgentLoop, { agents: [] })
  ctx.llm.registerAdapter(['mock'], new MockAdapter([]))
  const parent = await ctx.agentLoop.create(SessionId('verification'), { provider: 'mock', model: 'mock' }, { cwd: root })
  const spec: SubagentActivationSpec = {
    parent, provider: 'spawn', delivery: 'parent', signal: new AbortController().signal,
    label: 'verify', prompt: [{ type: 'text', text: 'verify' }], cwd: '/ignored',
  }
  const writer = await prepareTeamWorktree(ctx, spec, {
    id: TeamTaskId('task-1'), status: 'pending', revision: 1, subject: 'test', description: 'edit', blockedBy: [], writeScopes: ['result'],
  }, limits)
  writeFileSync(join(writer.path, 'result'), 'committed fix')
  git(writer.path, 'commit', '--quiet', '-am', 'fix')
  const checkout = { ...writer, headSha: git(writer.path, 'rev-parse', 'HEAD') }
  const commit = (files = ['result'], before: (sha: string) => Promise<void> = async () => {}, scopes = ['result']) =>
    commitTeamWorktree(ctx, parent, spec.signal, checkout, checkout.headSha, scopes, files, 'fix', limits, before)
  return { ctx, root, spec, checkout, commit }
}

it('creates two detached copies of the reviewed commit and leaves both original checkouts unchanged', testTimeout, async () => {
  const { ctx, root, spec, checkout } = await fixture()
  writeFileSync(join(root, 'result'), 'local edits')
  writeFileSync(join(checkout.path, 'result'), 'unsubmitted change')
  const branches = git(root, 'for-each-ref', 'refs/heads')
  const review = await prepareTeamReviewWorktree(ctx, spec, checkout, checkout.headSha, limits)
  const qa = await prepareTeamReviewWorktree(ctx, spec, checkout, checkout.headSha, limits)
  expect(new Set([root, checkout.path, review, qa]).size).toBe(4)
  for (const path of [review, qa]) {
    expect(git(path, 'rev-parse', 'HEAD')).toBe(checkout.headSha)
    expect(git(path, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('HEAD')
    expect(readFileSync(join(path, 'result'), 'utf8')).toBe('committed fix')
  }
  expect(git(root, 'for-each-ref', 'refs/heads')).toBe(branches)
  expect(readFileSync(join(checkout.path, 'result'), 'utf8')).toBe('unsubmitted change')
  expect(readFileSync(join(root, 'result'), 'utf8')).toBe('local edits')
})

it('refuses aliases, a different repository, another checkout and a moved branch before allocation', testTimeout, async () => {
  const { ctx, root, spec, checkout } = await fixture()
  const before = git(root, 'worktree', 'list', '--porcelain')
  for (const sha of ['HEAD', checkout.baseSha, checkout.headSha.slice(0, 8), '--detach']) {
    await expect(prepareTeamReviewWorktree(ctx, spec, checkout, sha, limits)).rejects.toMatchObject({ code: 'TEAM_REVIEW_STALE_SHA' })
  }
  for (const other of [{ repository: '/other' }, { path: root }]) {
    await expect(prepareTeamReviewWorktree(ctx, spec, { ...checkout, ...other }, checkout.headSha, limits))
      .rejects.toMatchObject({ code: 'TEAM_WORKTREE_ROOT' })
  }
  expect(git(root, 'worktree', 'list', '--porcelain')).toBe(before)
  git(checkout.path, 'commit', '--quiet', '--allow-empty', '-m', 'later')
  await expect(prepareTeamReviewWorktree(ctx, spec, checkout, checkout.headSha, limits)).rejects.toMatchObject({ code: 'TEAM_REVIEW_STALE_SHA' })
  expect(git(root, 'worktree', 'list', '--porcelain')).not.toContain('ocean-review-')
})

it('refuses delivery when the author advances HEAD during detached checkout creation', testTimeout, async () => {
  const { ctx, spec, checkout } = await fixture()
  const spawn = ctx.subprocess.spawn.bind(ctx.subprocess)
  const raced = vi.spyOn(ctx.subprocess, 'spawn').mockImplementation((request) => {
    if (request.argv.includes('--detach')) git(checkout.path, 'commit', '--quiet', '--allow-empty', '-m', 'concurrent')
    return spawn(request)
  })
  try {
    await expect(prepareTeamReviewWorktree(ctx, spec, checkout, checkout.headSha, limits)).rejects.toMatchObject({ code: 'TEAM_REVIEW_STALE_SHA' })
  } finally { raced.mockRestore() }
})

it('verifies a retired handoff checkout without changing it', testTimeout, async () => {
  const { ctx, spec, checkout } = await fixture()
  await expect(verifyTeamHandoffWorktree(ctx, spec, checkout, limits)).resolves.toEqual(checkout)
})

it('refuses to confirm a Git answer whose collected output lost its head', testTimeout, async () => {
  const { ctx, commit } = await fixture()
  const spawn = ctx.subprocess.spawn.bind(ctx.subprocess)
  // Every non-ls-files answer keeps only 65 536 bytes, so a pathspec listing above that cap loses its head.
  const flooded = vi.spyOn(ctx.subprocess, 'spawn').mockImplementation((request) => {
    if (request.argv[1] !== 'ls-files' && request.argv[1] !== 'commit' && request.argv[1] !== 'rev-parse'
      && request.argv[1] !== 'config' && request.argv[1] !== 'merge-base' && request.argv[1] !== 'symbolic-ref'
      && request.argv[1] !== 'update-ref' && request.argv[1] !== 'read-tree' && request.argv[1] !== 'diff-index') {
      return spawn({ ...request, stdio: { ...request.stdio, stdout: { maxBytes: 8 } } })
    }
    return spawn(request)
  })
  try {
    await expect(commit()).rejects.toMatchObject({ code: 'TEAM_WORKTREE_GIT' })
  } finally { flooded.mockRestore() }
})

it('wraps a failed index synchronization as the writer staying unsynchronized', testTimeout, async () => {
  const { ctx, checkout, commit } = await fixture()
  const facade = ctx.get('git')
  if (facade === undefined) throw new Error('the fixture must mount the shared git capability')
  // An edit gives the candidate commit content, and the sync refusal is the only failure this case isolates.
  writeFileSync(join(checkout.path, 'result'), 'synced draft')
  const sync = vi.spyOn(facade, 'syncIndex').mockRejectedValue(new Error('index write refused'))
  try {
    await expect(commit()).rejects.toMatchObject({ code: 'TEAM_WORKTREE_GIT', message: 'synchronize the writer index' })
  } finally { sync.mockRestore() }
})

it('journals the exact candidate before publishing only selected changes and preserves unrelated edits', testTimeout, async () => {
  const { root, checkout, commit } = await fixture()
  writeFileSync(join(root, 'result'), 'local edit')
  writeFileSync(join(checkout.path, 'result'), 'new')
  writeFileSync(join(checkout.path, 'other'), 'unrelated')
  const before = vi.fn(async (sha: string) => {
    expect(git(checkout.path, 'rev-parse', 'HEAD')).toBe(checkout.headSha)
    expect(git(checkout.path, 'show', sha + ':result')).toBe('new')
  })
  const writer = await commit(['result'], before)
  expect(before).toHaveBeenCalledWith(writer.headSha)
  expect(git(checkout.path, 'rev-parse', 'HEAD^')).toBe(checkout.headSha)
  expect(git(checkout.path, 'status', '--porcelain')).toBe('?? other')
  expect(readFileSync(join(root, 'result'), 'utf8')).toBe('local edit')
})

it('rejects invalid paths, directories, symlinks, unchanged files, staged work and executable filters', testTimeout, async () => {
  const { ctx, root, checkout, commit } = await fixture()
  for (const file of ['../result', '/result', ':(glob)*', 'result/.git/config', 'outside']) {
    await expect(commit([file])).rejects.toMatchObject({ code: 'TEAM_COMMIT_INVALID' })
  }
  await expect(commit()).rejects.toMatchObject({ code: 'TEAM_COMMIT_EMPTY' })
  mkdirSync(join(checkout.path, 'folder'))
  await expect(commit(['folder'], undefined, ['folder'])).rejects.toMatchObject({ code: 'TEAM_COMMIT_PATH' })
  // A refusal outside the recognized Git messages still reports a writer commit that was not built.
  const facade = ctx.get('git')
  if (facade === undefined) throw new Error('the fixture must mount the shared git capability')
  const scratch = vi.spyOn(facade, 'commitScratch').mockRejectedValue('not an Error')
  try { await expect(commit()).rejects.toMatchObject({ code: 'TEAM_WORKTREE_GIT', message: 'Git did not build the writer commit' }) }
  finally { scratch.mockRestore() }
  symlinkSync(root, join(checkout.path, 'alias'), 'junction')
  await expect(commit(['alias/result'], undefined, ['alias'])).rejects.toMatchObject({ code: 'TEAM_COMMIT_PATH' })
  writeFileSync(join(checkout.path, 'other'), 'staged')
  git(checkout.path, 'add', 'other')
  await expect(commit()).rejects.toMatchObject({ code: 'TEAM_COMMIT_INDEX_BUSY' })
  expect(git(checkout.path, 'show', ':other')).toBe('staged')
  git(root, 'config', 'filter.test.clean', 'false')
  await expect(commit()).rejects.toMatchObject({ code: 'TEAM_WORKTREE_FILTER' })
  expect(git(checkout.path, 'rev-parse', 'HEAD')).toBe(checkout.headSha)
})

it('leaves the branch alone on failed journaling or a competing commit during journaling', testTimeout, async () => {
  const { checkout, commit } = await fixture()
  writeFileSync(join(checkout.path, 'result'), 'new')
  await expect(commit(undefined, vi.fn(async () => { throw new Error('disk full') }))).rejects.toMatchObject({
    code: 'TEAM_WORKTREE_UNCONFIRMED',
  })
  expect(git(checkout.path, 'rev-parse', 'HEAD')).toBe(checkout.headSha)
  await expect(commit(undefined, vi.fn(async () => {
    git(checkout.path, 'commit', '--quiet', '--allow-empty', '-m', 'concurrent')
  }))).rejects.toMatchObject({ code: 'TEAM_COMMIT_STALE_SHA' })
  expect(git(checkout.path, 'log', '-1', '--format=%s')).toBe('concurrent')
  expect(git(checkout.path, 'diff', '--cached')).toBe('')
})

it('uses a branch compare-and-swap even if HEAD advances at publication', testTimeout, async () => {
  const { checkout, ctx, commit } = await fixture()
  rmSync(join(checkout.path, 'result'))
  const spawn = ctx.subprocess.spawn.bind(ctx.subprocess)
  const race = vi.spyOn(ctx.subprocess, 'spawn').mockImplementation((request) => {
    if (request.argv.includes('update-ref')) git(checkout.path, 'commit', '--quiet', '--allow-empty', '-m', 'last instant')
    return spawn(request)
  })
  try {
    await expect(commit()).rejects.toMatchObject({ code: 'TEAM_WORKTREE_GIT' })
    expect(git(checkout.path, 'log', '-1', '--format=%s')).toBe('last instant')
    expect(git(checkout.path, 'diff', '--cached')).toBe('')
  } finally { race.mockRestore() }
})

it('checks provider availability, recorded identity and resolved index path before staging', testTimeout, async () => {
  const { ctx, checkout, spec, root, commit } = await fixture()
  const bare = new Context()
  onTestFinished(() => bare.fiber.dispose())
  await expect(prepareTeamReviewWorktree(bare, spec, checkout, checkout.headSha, limits))
    .rejects.toMatchObject({ code: 'TEAM_WORKTREE_UNAVAILABLE' })
  // A Host with no shared git capability cannot prepare or review a checkout once the runner resolved its executable.
  const withoutGit = new Context()
  onTestFinished(() => withoutGit.fiber.dispose())
  await mountAgentLoopTestDependencies(withoutGit)
  await mountWorkingDirectoryFixture(withoutGit)
  await withoutGit.plugin(SandboxPolicyService, { mode: 'workspace-write', workspaceRoot: root })
  await withoutGit.plugin(LocalSubprocessRuntime)
  await withoutGit.plugin(LocalFileSystem, { cwd: root })
  if (process.platform === 'darwin') await withoutGit.plugin(LocalSandboxProvider)
  else await withoutGit.plugin(GitFixtureSandbox)
  await withoutGit.plugin(AgentLoop, { agents: [] })
  withoutGit.llm.registerAdapter(['mock'], new MockAdapter([]))
  await expect(prepareTeamWorktree(withoutGit, spec, { id: TeamTaskId('task-3'), status: 'pending', revision: 1, subject: 'test', description: 'edit', blockedBy: [], writeScopes: ['result'] }, limits))
    .rejects.toMatchObject({ code: 'TEAM_WORKTREE_UNAVAILABLE', message: 'team checkouts require the git capability' })
  await expect(prepareTeamReviewWorktree(withoutGit, spec, checkout, checkout.headSha, limits))
    .rejects.toMatchObject({ code: 'TEAM_WORKTREE_UNAVAILABLE', message: 'team checkouts require the git capability' })
  const submit = (world: Context, saved = checkout) => commitTeamWorktree(
    world, spec.parent, spec.signal, saved, checkout.headSha, ['result'], ['result'], 'fix', limits, vi.fn(),
  )
  await expect(submit(bare)).rejects.toMatchObject({ code: 'TEAM_WORKTREE_UNAVAILABLE' })
  await expect(submit(ctx, { ...checkout, headSha: checkout.baseSha })).rejects.toMatchObject({ code: 'TEAM_COMMIT_STALE_SHA' })
  await expect(submit(ctx, { ...checkout, path: root })).rejects.toMatchObject({ code: 'TEAM_WORKTREE_ROOT' })
  const alias = vi.spyOn(ctx.fs, 'processPath').mockReturnValue(root)
  try { await expect(commit()).rejects.toMatchObject({ code: 'TEAM_COMMIT_PATH' }) }
  finally { alias.mockRestore() }
  git(root, 'config', 'extensions.worktreeConfig', 'true')
  git(checkout.path, 'config', '--worktree', 'filter.test.process', 'false')
  await expect(commit()).rejects.toMatchObject({ code: 'TEAM_WORKTREE_FILTER' })
})

it('stops on unexpected Git responses and a writer checkout whose HEAD changed during allocation', testTimeout, async () => {
  const { ctx, spec, checkout, commit } = await fixture()
  writeFileSync(join(checkout.path, 'result'), 'new')
  const spawn = ctx.subprocess.spawn.bind(ctx.subprocess)
  let replace = 'rev-parse'
  const injected = vi.spyOn(ctx.subprocess, 'spawn').mockImplementation((request) => {
    const index = request.argv.includes(replace) ? request.argv.indexOf(replace === '--symbolic-full-name' ? 'rev-parse' : replace) : -1
    if (index < 0) return spawn(request)
    return spawn({ ...request, argv: [...request.argv.slice(0, index), 'rev-parse', '--show-prefix'] })
  })
  try {
    await expect(commit()).rejects.toMatchObject({ code: 'TEAM_WORKTREE_ROOT' })
    replace = 'commit-tree'
    await expect(commit()).rejects.toMatchObject({ code: 'TEAM_WORKTREE_GIT' })
    replace = '--symbolic-full-name'
    await expect(prepareTeamWorktree(ctx, spec, {
      id: TeamTaskId('task-2'), status: 'pending', revision: 1, subject: 'test', description: 'edit', blockedBy: [], writeScopes: ['result'],
    }, limits)).rejects.toMatchObject({ code: 'TEAM_WORKTREE_UNCONFIRMED' })
  } finally { injected.mockRestore() }
  expect(git(checkout.path, 'rev-parse', 'HEAD')).toBe(checkout.headSha)
})

it('rejects a directory substituted after filesystem checks when Git reports unrequested children', testTimeout, async () => {
  const { ctx, checkout, commit } = await fixture()
  const spawn = ctx.subprocess.spawn.bind(ctx.subprocess)
  const race = vi.spyOn(ctx.subprocess, 'spawn').mockImplementation((request) => {
    if (request.argv.includes('add')) {
      rmSync(join(checkout.path, 'result'))
      mkdirSync(join(checkout.path, 'result'))
      writeFileSync(join(checkout.path, 'result', 'nested'), 'unexpected')
    }
    return spawn(request)
  })
  try { await expect(commit()).rejects.toMatchObject({ code: 'TEAM_COMMIT_PATH' }) }
  finally { race.mockRestore() }
  expect(git(checkout.path, 'rev-parse', 'HEAD')).toBe(checkout.headSha)
})

it('only acknowledges the journaled direct child with a synchronized index and preserves later edits', testTimeout, async () => {
  const { ctx, spec, checkout, commit } = await fixture()
  const file = join(checkout.path, 'result')
  writeFileSync(file, 'new version')
  const updated = await commit()
  const verify = (previous = checkout.headSha, target = updated.headSha) =>
    verifyPendingCommit(ctx, spec.parent, spec.signal, { ...checkout, headSha: previous }, target, limits)
  await expect(verify(checkout.baseSha)).rejects.toMatchObject({ code: 'TEAM_COMMIT_STALE_SHA' })
  await expect(verify(checkout.headSha, checkout.baseSha)).rejects.toMatchObject({ code: 'TEAM_COMMIT_STALE_SHA' })
  git(checkout.path, 'read-tree', checkout.headSha)
  await expect(verify()).rejects.toMatchObject({ code: 'TEAM_COMMIT_INDEX_BUSY' })
  expect(git(checkout.path, 'diff', '--cached', '--name-only')).toBe('result')
  git(checkout.path, 'read-tree', updated.headSha)
  writeFileSync(file, 'next draft')
  const refs = git(checkout.path, 'reflog', '--format=%H')
  await expect(verify()).resolves.toBeUndefined()
  expect(readFileSync(file, 'utf8')).toBe('next draft')
  expect(git(checkout.path, 'reflog', '--format=%H')).toBe(refs)
})
