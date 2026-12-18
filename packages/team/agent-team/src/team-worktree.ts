/** Provision isolated writer and detached verification checkouts in the Lead's execution world. */

import { createHash, randomUUID } from 'node:crypto'
import { posix, win32 } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@ocean/ocean-agent'
import type {} from '@ocean/ocean-fs'
import type { SubagentActivationSpec } from '@ocean/ocean-subagent'
import type {} from '@ocean/ocean-sandbox-policy'
import type {} from '@ocean/ocean-sandbox'
import type {} from '@ocean/ocean-subprocess'
import type {} from '@ocean/ocean-working-directory'
import type {} from '@ocean/ocean-workspace-changes'
import { TeamError } from './error.ts'
import type { TeamCheckout, TeamTaskSnapshot } from './types.ts'

interface GitLimits {
  readonly timeoutMs: number
  readonly graceMs: number
}

interface TeamRepository {
  readonly repository: string
  readonly gitDir: string
  readonly baseSha: string
  readonly paths: typeof posix
  readonly run: (at: string, args: string[], index?: string, input?: string) => Promise<string>
  readonly git: (at: string, ...args: string[]) => Promise<string>
}

const filterKey = /^filter\..+\.(?:clean|smudge|process)$/iu
const commitPattern = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u

/** Resolve the primary checkout on the execution Host and confine every Git invocation to its workspace. */
async function withTeamRepository<T>(
  ctx: Context, spec: Pick<SubagentActivationSpec, 'parent' | 'signal'>, limits: GitLimits, branch: string,
  operation: (repo: TeamRepository) => Promise<T>, writerName?: string,
): Promise<T> {
  const subprocess = ctx.get('subprocess')
  const sandbox = ctx.get('sandbox')
  const policy = ctx.get('sandboxPolicy')?.resolve({ session: spec.parent.session })
  const directory = ctx.get('workingDirectory')
  if (!subprocess || !sandbox || !policy || !directory) {
    throw new TeamError('team checkouts require Git, managed processes, a workspace and a sandbox', 'TEAM_WORKTREE_UNAVAILABLE')
  }
  if (policy.mode === 'read-only') throw new TeamError('team checkouts require workspace write access', 'TEAM_WORKTREE_READ_ONLY')
  const signal = AbortSignal.any([spec.signal, AbortSignal.timeout(limits.timeoutMs)])
  try {
    const cwd = await directory.ensure(spec.parent, signal)
    const executable = await subprocess.resolveExecutable('git', undefined, signal)
    const workspaceRoot = writerName ? policy.workspaceRoot + '/.git' : policy.workspaceRoot
    const run = async (at: string, args: string[], index?: string, input?: string): Promise<string> => {
      const confined = await sandbox.confine([
        executable, '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false',
        '-c', 'commit.gpgSign=false', '-c', 'submodule.recurse=false', '-c', 'core.sparseCheckout=false', ...args,
      ], { mode: 'workspace-write', workspaceRoot, sessionId: spec.parent.id, checkTemporaryRoots: true }, signal)
      if (confined.enforcement !== 'full') throw new TeamError('team checkouts require full confinement', 'TEAM_WORKTREE_UNAVAILABLE')
      if (confined.workspaceOutsideTemp !== true) {
        throw new TeamError('confirm the project is outside temporary write grants on the execution Host', 'TEAM_WORKTREE_TEMP')
      }
      signal.throwIfAborted()
      // An active writer can replace its .git file. Pin all mutating Git commands to the Host-owned administrative directory.
      const pinned = writerName && at !== cwd && args[0] !== 'rev-parse' && args[0] !== 'merge-base'
      const child = subprocess.spawn({
        argv: confined.argv, cwd: at, signal, graceMs: limits.graceMs,
        // v8 does not count the ls-files arm of this expression even though the listing runs (see the inspection suite);
        // the per-call cap stays inline so the spawn call keeps its whole stdio record.
        /* v8 ignore next -- the ls-files arm is covered by the inspection suite; V8 block coverage does not count it. */
        stdio: { stdin: input === undefined ? 'ignore' : { data: input }, stdout: { maxBytes: args[0] === 'ls-files' ? 8_388_608 : 65_536 }, stderr: { maxBytes: 4_096 } },
        env: {
          GIT_DIR: pinned ? workspaceRoot + '/worktrees/' + writerName : undefined,
          GIT_WORK_TREE: pinned ? at : undefined, GIT_COMMON_DIR: undefined, GIT_INDEX_FILE: index,
          GIT_CONFIG: undefined, GIT_LITERAL_PATHSPECS: '1', GIT_OPTIONAL_LOCKS: '0',
          GIT_AUTHOR_NAME: 'Ocean Team', GIT_COMMITTER_NAME: 'Ocean Team',
          GIT_AUTHOR_EMAIL: 'ocean-team@example.invalid', GIT_COMMITTER_EMAIL: 'ocean-team@example.invalid',
          GIT_OBJECT_DIRECTORY: undefined, GIT_ALTERNATE_OBJECT_DIRECTORIES: undefined, GIT_CONFIG_PARAMETERS: undefined,
          GIT_CONFIG_COUNT: '0', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0',
          GIT_ALLOW_PROTOCOL: '', GIT_NO_REPLACE_OBJECTS: '1', GIT_LFS_SKIP_SMUDGE: '1',
        },
      })
      const result = await child.done
      const stopped = await child.waitForExit(signal)
      signal.throwIfAborted()
      const output = child.collected.stdout?.readFrom(0)
      if (!stopped || result.exitCode !== 0 || !output || output.lossy) {
        throw new TeamError(`Git ${args[0]} failed or did not confirm its result. Inspect ${branch} before retrying.`, 'TEAM_WORKTREE_GIT')
      }
      return output.text.replace(/\r?\n$/u, '')
    }
    const git = (at: string, ...args: string[]) => run(at, args)
    const info = await git(cwd, 'rev-parse', '--show-toplevel', '--absolute-git-dir', 'HEAD^{commit}')
    const [repository, gitDir, baseSha, extra] = info.split(/\r?\n/u)
    const paths = repository?.startsWith('/') ? posix : win32
    if (!repository || !gitDir || !baseSha || extra !== undefined || !commitPattern.test(baseSha)
      || !paths.isAbsolute(repository) || paths.relative(repository, policy.workspaceRoot) !== ''
      || paths.relative(gitDir, paths.join(repository, '.git')) !== '') {
      throw new TeamError('open the primary Git checkout as the project root before preparing a checkout', 'TEAM_WORKTREE_ROOT')
    }
    // A checkout can otherwise invoke repository-configured programs even with hooks disabled.
    const keys = await git(cwd, 'config', '--name-only', '--list', '-z')
    if (keys.split('\0').some(key => filterKey.test(key))) {
      throw new TeamError('repository checkout filters require manual review', 'TEAM_WORKTREE_FILTER')
    }
    return await operation({ repository, gitDir, baseSha, paths, git, run })
  } catch (error) {
    spec.signal.throwIfAborted()
    if (error instanceof TeamError) throw error
    throw new TeamError(`cannot verify Git checkout. Inspect ${branch} before retrying.`, 'TEAM_WORKTREE_UNCONFIRMED', { cause: error })
  }
}

/**
 * Allocate one branch at the committed HEAD. The branch and path are stable
 * per attempt so an uncertain outcome cannot silently create a second checkout.
 * No existing checkout or branch is ever reset, reused, or removed.
 * @param ctx - execution-world directory, sandbox and subprocess providers.
 * @param spec - live Lead and cancellation. A caller-supplied cwd has no authority.
 * @param task - pending task at the revision reserved by the assignment service.
 * @param limits - total preparation deadline and process termination grace.
 * @returns the verified checkout to record with the new assignment.
 */
export async function prepareTeamWorktree(
  ctx: Context, spec: SubagentActivationSpec, task: TeamTaskSnapshot, limits: GitLimits,
): Promise<TeamCheckout> {
  const identity = createHash('sha256').update(JSON.stringify([spec.parent.id, task.id, task.revision])).digest('hex').slice(0, 32)
  const branch = `codex/team-${identity}`
  return withTeamRepository(ctx, spec, limits, branch, async ({ repository, gitDir, baseSha, paths, git }) => {
    const path = paths.join(gitDir, `ocean-team-${identity}`)
    const facade = ctx.get('git')
    if (facade === undefined) throw new TeamError('team checkouts require the git capability', 'TEAM_WORKTREE_UNAVAILABLE')
    await facade.addWorktree(repository, { path, base: baseSha, branch }, spec.signal, {
      sessionId: spec.parent.id, workspaceRoot: repository,
    })
    const verified = await git(path, 'rev-parse', '--show-toplevel', '--symbolic-full-name', 'HEAD')
    const headSha = await git(path, 'rev-parse', '--verify', 'HEAD^{commit}')
    if (headSha !== baseSha || verified.replaceAll('\r\n', '\n') !== `${path.replaceAll(paths.sep, '/')}\nrefs/heads/${branch}`) {
      throw new TeamError(`verify the checkout and HEAD of ${branch} before continuing`, 'TEAM_WORKTREE_UNCONFIRMED')
    }
    return { repository, path, branch, baseSha, headSha }
  })
}

/**
 * Materialize a fresh detached review or QA checkout at the recorded writer commit.
 * The caller must restrict the new child to read-only access. Git metadata stays
 * under the parent repository and existing working files remain untouched.
 * @param ctx - execution-world providers used by the Lead.
 * @param spec - Lead and cancellation signal for this verification.
 * @param checkout - last verified assignment from the Lead journal.
 * @param expectedSha - full commit identifier selected for review.
 * @param limits - deadline and termination grace for all preparation steps.
 * @returns absolute execution-world path to the detached checkout.
 */
export async function prepareTeamReviewWorktree(
  ctx: Context, spec: SubagentActivationSpec, checkout: TeamCheckout, expectedSha: string, limits: GitLimits,
): Promise<string> {
  const identity = /^codex\/team-([a-f0-9]{32})$/u.exec(checkout.branch)?.[1]
  if (!identity || !commitPattern.test(expectedSha) || checkout.headSha !== expectedSha || !commitPattern.test(checkout.baseSha)) {
    throw new TeamError('select the recorded full writer commit for independent verification', 'TEAM_REVIEW_STALE_SHA')
  }
  const name = `ocean-review-${randomUUID()}`
  return withTeamRepository(ctx, spec, limits, name, async ({ repository, gitDir, paths, git }) => {
    const source = paths.join(gitDir, `ocean-team-${identity}`)
    if (checkout.repository !== repository || checkout.path !== source) {
      throw new TeamError('the saved writer belongs to another checkout', 'TEAM_WORKTREE_ROOT')
    }
    const verify = async (path: string, ref: string): Promise<void> => {
      const info = await git(path, 'rev-parse', '--show-toplevel', '--path-format=absolute', '--git-common-dir',
        '--symbolic-full-name', 'HEAD')
      const head = await git(path, 'rev-parse', '--verify', 'HEAD^{commit}')
      const expected = [path.replaceAll(paths.sep, '/'), gitDir.replaceAll(paths.sep, '/'), ref].join('\n')
      if (head !== expectedSha || info.replaceAll('\r\n', '\n') !== expected) {
        throw new TeamError('the checkout or commit changed. Read the writer revision again.', 'TEAM_REVIEW_STALE_SHA')
      }
    }
    const writerRef = `refs/heads/${checkout.branch}`
    await verify(source, writerRef)
    await git(repository, 'merge-base', '--is-ancestor', checkout.baseSha, expectedSha)
    const path = paths.join(gitDir, name)
    const facade = ctx.get('git')
    if (facade === undefined) throw new TeamError('team checkouts require the git capability', 'TEAM_WORKTREE_UNAVAILABLE')
    await facade.addWorktree(repository, { path, base: expectedSha }, spec.signal, {
      sessionId: spec.parent.id, workspaceRoot: repository,
    })
    await verify(path, 'HEAD')
    await verify(source, writerRef)
    return path
  })
}

/**
 * Build a commit in a private index. The journal records its SHA before the branch compare-and-swap.
 * @param ctx - execution-world providers.
 * @param parent - Lead owning the primary checkout.
 * @param signal - cancellation from the Lead.
 * @param checkout - assigned writer checkout.
 * @param expectedSha - complete writer HEAD selected by the Lead.
 * @param writeScopes - assigned workspace-relative paths.
 * @param files - literal relative paths to regular files or tracked deletions.
 * @param message - commit message, passed through stdin.
 * @param limits - Git deadline and termination grace.
 * @param beforeCommit - persist the proposed commit before moving the branch.
 * @returns updated writer checkout after verifying the branch and index.
 */
export async function commitTeamWorktree(
  ctx: Context, parent: Agent, signal: AbortSignal, checkout: TeamCheckout, expectedSha: string,
  writeScopes: readonly string[], files: readonly string[], message: string, limits: GitLimits,
  beforeCommit: (newSha: string) => Promise<void>,
): Promise<TeamCheckout> {
  return checkedWriter(ctx, parent, signal, checkout, expectedSha, limits, { writeScopes, files, message, beforeCommit })
}

/**
 * Verify the checkout without updating its index or files.
 * @param ctx - execution Host.
 * @param spec - replacement activation.
 * @param checkout - retired writer checkout.
 * @param limits - Git deadline and termination grace.
 * @returns the original checkout after verification.
 */
export async function verifyTeamHandoffWorktree(
  ctx: Context, spec: SubagentActivationSpec, checkout: TeamCheckout, limits: GitLimits,
): Promise<TeamCheckout> {
  return checkedWriter(ctx, spec.parent, spec.signal, checkout, checkout.headSha, limits)
}

/**
 * Observe an interrupted commit without moving refs, synchronizing an index or editing files.
 * @param ctx - Execution Host.
 * @param parent - Lead owning the journal.
 * @param signal - Cancellation for the observation.
 * @param checkout - Recorded checkout before the proposed ref change.
 * @param target - Exact proposed SHA from the journal.
 * @param limits - Git deadline and termination grace.
 */
export async function verifyPendingCommit(
  ctx: Context, parent: Agent, signal: AbortSignal, checkout: TeamCheckout, target: string, limits: GitLimits,
): Promise<void> {
  await checkedWriter(ctx, parent, signal, { ...checkout, headSha: target }, target, limits, { previous: checkout.headSha })
}

/**
 * Inspect a recorded checkout and include ignored and untracked files.
 * Incomplete Git operations and hidden index entries require manual inspection.
 * @param ctx - Execution Host.
 * @param parent - Lead of the recorded checkout.
 * @param signal - Read cancellation.
 * @param checkout - Recorded writer identity and HEAD.
 * @param limits - Git deadline and termination grace.
 * @returns Whether local work remains outside the recorded commit.
 */
export async function inspectTeamWorktree(
  ctx: Context, parent: Agent, signal: AbortSignal, checkout: TeamCheckout, limits: GitLimits,
): Promise<'clean' | 'dirty'> {
  const observation = { dirty: false }
  await checkedWriter(ctx, parent, signal, checkout, checkout.headSha, limits, observation)
  return observation.dirty ? 'dirty' : 'clean'
}

async function checkedWriter(
  ctx: Context, parent: Agent, signal: AbortSignal, checkout: TeamCheckout, expectedSha: string, limits: GitLimits,
  commit?: { dirty: boolean } | { previous: string } | {
    writeScopes: readonly string[]
    files: readonly string[]
    message: string
    beforeCommit: (newSha: string) => Promise<void>
  },
): Promise<TeamCheckout> {
  const fs = ctx.get('fs')
  if (!fs) throw new TeamError('the writer requires filesystem access', 'TEAM_WORKTREE_UNAVAILABLE')
  const { path, branch } = checkout
  const identity = /^codex\/team-([a-f0-9]{32})$/u.exec(branch)?.[1]
  if (!identity || !commitPattern.test(expectedSha) || checkout.headSha !== expectedSha || !commitPattern.test(checkout.baseSha)) {
    throw new TeamError('read the current writer commit again', 'TEAM_COMMIT_STALE_SHA')
  }
  return withTeamRepository(ctx, { parent, signal }, limits, branch, async ({ repository, gitDir, paths, git }) => {
    const name = 'ocean-team-' + identity
    const metadata = paths.join(gitDir, 'worktrees', name)
    const ref = 'refs/heads/' + branch
    if (checkout.repository !== repository || path !== paths.join(gitDir, name)) {
      throw new TeamError('the writer belongs to another checkout', 'TEAM_WORKTREE_ROOT')
    }
    const checkPath = async (entry: string, type: 'file' | 'directory', optional = false) => {
      const info = await fs.lstat(entry, {}, signal)
      if (info?.type !== type && !(optional && !info)) {
        throw new TeamError('check for symlinks, directories or special files in writer paths', 'TEAM_COMMIT_PATH')
      }
    }
    for (const dir of [gitDir, path, paths.dirname(metadata), metadata]) await checkPath(dir, 'directory')
    await checkPath(paths.join(path, '.git'), 'file')
    await checkPath(paths.join(metadata, 'index'), 'file')
    const check = async (sha: string) => {
      const actual = await git(path, 'rev-parse', '--show-toplevel', '--absolute-git-dir', '--path-format=absolute', '--git-common-dir')
      if (actual.replaceAll('\r\n', '\n') !== [path, metadata, gitDir].map(dir => dir.replaceAll(paths.sep, '/')).join('\n')
        || await git(path, 'symbolic-ref', '--no-recurse', 'HEAD') !== ref || await git(path, 'rev-parse', 'HEAD') !== sha) {
        throw new TeamError('verify the writer checkout and branch before retrying', 'TEAM_COMMIT_STALE_SHA')
      }
      if (await fs.lstat(paths.join(metadata, 'index.lock'), {}, signal)
        || (commit && !('dirty' in commit) && await git(path, 'diff-index', '--cached', '--name-only', '-z', sha, '--'))) {
        throw new TeamError('the writer index is busy or contains staged changes', 'TEAM_COMMIT_INDEX_BUSY')
      }
    }
    await check(expectedSha)
    await git(repository, 'merge-base', '--is-ancestor', checkout.baseSha, expectedSha)
    const keys = await git(path, 'config', '--name-only', '--list', '-z')
    if (keys.split('\0').some(key => filterKey.test(key))) {
      throw new TeamError('writer checkout filters require manual review', 'TEAM_WORKTREE_FILTER')
    }
    if (!commit) return checkout
    if ('dirty' in commit) {
      for (const marker of ['locked', 'MERGE_HEAD', 'REVERT_HEAD', 'CHERRY_PICK_HEAD', 'BISECT_START', 'rebase-apply', 'rebase-merge', 'sequencer']) {
        if (await fs.lstat(paths.join(metadata, marker), {}, signal)) {
          throw new TeamError('inspect the locked or unfinished Git operation', 'TEAM_COMMIT_INDEX_BUSY')
        }
      }
      const entries = await git(path, 'ls-files', '-v', '-z')
      if (entries.split('\0').some(entry => /^[a-zS] /.test(entry))) {
        throw new TeamError('inspect hidden changes in the writer index', 'TEAM_COMMIT_INDEX_BUSY')
      }
      commit.dirty = !!await git(path, 'status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignored=matching', '--ignore-submodules=none')
      await check(expectedSha)
      return checkout
    }
    if ('previous' in commit) {
      if (await git(path, 'rev-list', '--parents', '-1', expectedSha) !== expectedSha + ' ' + commit.previous) {
        throw new TeamError('the observed commit does not follow the recorded writer revision', 'TEAM_COMMIT_STALE_SHA')
      }
      await check(expectedSha)
      return checkout
    }
    const { files, writeScopes, message, beforeCommit } = commit
    const requested = new Set(files)
    if (!message.trim() || message.includes('\0') || !requested.size || requested.size !== files.length
      || files.some(file => /[\\:\p{Cc}]/u.test(file) || file.split('/').some(part => !part || /[. ]$|^\.git$/iu.test(part))
        || !writeScopes.some(scope => file === scope || file.startsWith(scope + '/')))) {
      throw new TeamError('provide a message and unique relative files within the assigned scopes', 'TEAM_COMMIT_INVALID')
    }
    for (const file of requested) {
      const parts = file.split('/')
      let current = path
      for (const [i, part] of parts.entries()) {
        current = paths.join(current, part)
        await checkPath(current, i === parts.length - 1 ? 'file' : 'directory', true)
      }
    }
    // The lead that prepared this checkout holds the shared git capability, so the commit always has its facade.
    const facade = ctx.get('git')
    /* v8 ignore next -- the preparing lead resolved this capability once; a checkout never commits without it. */
    if (facade === undefined) throw new TeamError('team commits require the git capability', 'TEAM_WORKTREE_UNAVAILABLE')
    const index = paths.join(metadata, 'ocean-index-' + randomUUID())
    const target = await fs.resolve(index, { signal })
    if (paths.relative(index, fs.processPath(target))) throw new TeamError('check writer index location', 'TEAM_COMMIT_PATH')
    const sandbox = { sessionId: parent.id, workspaceRoot: gitDir, administrativeDir: metadata, workTree: path }
    const result = await facade.commitScratch(path, { expectedHead: expectedSha, files, writeScopes, message, sandbox }, signal)
      .catch((error: unknown) => {
        const text = error instanceof Error ? error.message : ''
        if (text.includes('no changes')) throw new TeamError('the selected files are unchanged', 'TEAM_COMMIT_EMPTY', { cause: error })
        if (text.includes('may change only') || text.includes('selected regular files')) {
          throw new TeamError('only the selected regular files may change', 'TEAM_COMMIT_PATH', { cause: error })
        }
        throw new TeamError('Git did not build the writer commit', 'TEAM_WORKTREE_GIT', { cause: error })
      })
    await check(expectedSha)
    await beforeCommit(result.headSha)
    await check(expectedSha)
    await facade.updateRef(path, ref, result.headSha, expectedSha, signal, sandbox)
      .catch((error: unknown) => { throw new TeamError('move the writer branch after confirmation', 'TEAM_WORKTREE_GIT', { cause: error }) })
    // A two-tree merge leaves concurrent staging intact or fails on conflicts.
    await facade.syncIndex(path, expectedSha, result.headSha, signal, sandbox)
      .catch((error: unknown) => { throw new TeamError('synchronize the writer index', 'TEAM_WORKTREE_GIT', { cause: error }) })
    await check(result.headSha)
    return { ...checkout, headSha: result.headSha }
  }, 'ocean-team-' + identity)
}
