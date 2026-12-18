/** Consumer-facing Git operations over one bounded runner. */
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { GitRunOptions, GitRunResult, GitSandboxScope } from './git.ts'

const scratchChange = /^:(?:100644|100755|000000) (?:100644|100755|000000) [a-f0-9]+ [a-f0-9]+ [AMD]$/u

/** Status, staging, commits, pushes, worktrees, and hook facts for one repository path. */
declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Bounded Git capability used by repository-aware Host plugins. */
    git: GitFacade
  }
}

/** One porcelain-v1 status entry. */
export interface GitStatusEntry {
  /** Index-side status letter. */
  readonly index: string
  /** Worktree-side status letter. */
  readonly worktree: string
  /** Repository-relative path. */
  readonly path: string
  /** Rename/copy source when the entry carries one. */
  readonly origPath?: string
}

/** One registered worktree. */
export interface GitWorktreeInfo {
  /** Absolute or repository-provided worktree path. */
  readonly path: string
  /** Full commit checked out, or null for a bare entry. */
  readonly head: string | null
  /** Full branch ref, null when detached or bare. */
  readonly branch: string | null
  /** Whether this is the bare main entry. */
  readonly bare: boolean
  /** Lock reason, when locked. */
  readonly locked?: string
}

/**
 * Parse `git worktree list --porcelain` blocks.
 * @param output - porcelain records.
 * @returns registered worktrees in command order.
 */
export function parseGitWorktrees(output: string): GitWorktreeInfo[] {
  const rows: GitWorktreeInfo[] = []
  for (const block of output.split(/\r?\n\r?\n/u)) {
    let path: string | undefined
    let head: string | null = null
    let branch: string | null = null
    let bare = false
    let locked: string | undefined
    for (const line of block.split(/\r?\n/u)) {
      if (line.startsWith('worktree ')) path = line.slice('worktree '.length)
      else if (line.startsWith('HEAD ')) head = line.slice('HEAD '.length)
      else if (line.startsWith('branch ')) branch = line.slice('branch '.length)
      else if (line === 'bare') bare = true
      else if (line.startsWith('locked')) locked = line.slice('locked'.length).trim() || 'locked'
    }
    if (path !== undefined) rows.push({ path, head, branch, bare, ...locked === undefined ? {} : { locked } })
  }
  return rows
}

/** A git command exited nonzero. */
export class GitCommandError extends Error {
  /**
   * @param command - failed git arguments.
   * @param result - settled command facts.
   */
  constructor(readonly command: readonly string[], readonly result: GitRunResult) {
    super(`git ${command.join(' ')} failed: ${result.stderr.trim()}`)
    this.name = 'GitCommandError'
  }
}

/** A push was requested without an explicit approval. */
export class GitPushApprovalError extends Error {
  constructor() {
    super('git push requires an explicit approval')
    this.name = 'GitPushApprovalError'
  }
}

/** Inputs for creating one linked worktree. */
export interface GitWorktreeCreateRequest {
  /** Absolute checkout path. */
  readonly path: string
  /** Full commit the checkout starts from. */
  readonly base: string
  /** New branch name; omitted creates a detached checkout. */
  readonly branch?: string
}

/** Inputs for a commit built in a seam-owned scratch index. */
export interface GitScratchCommitRequest {
  /** Full commit id the scratch index starts from. */
  readonly expectedHead: string
  /** Literal repository-relative regular files or tracked deletions. */
  readonly files: readonly string[]
  /** Workspace-relative scopes every selected file must stay inside. */
  readonly writeScopes: readonly string[]
  /** Nonempty commit message. */
  readonly message: string
  /** Confine every command under this caller-session scope. */
  readonly sandbox?: GitSandboxScope | undefined
}

/** Facts produced before a scratch commit is attached to a branch. */
export interface GitScratchCommitResult {
  /** New commit object id. */
  readonly headSha: string
  /** Tree object id the commit points to. */
  readonly tree: string
}

/** The bounded runner the facade depends on; {@link GitRunner} satisfies it. */
export interface GitRunnerLike {
  run(args: readonly string[], options: GitRunOptions): Promise<GitRunResult>
}

/**
 * Parse porcelain-v1 `-z` output, including rename/copy source entries.
 * @param output - NUL-separated status records.
 * @returns parsed entries in command order.
 */
export function parseGitStatus(output: string): GitStatusEntry[] {
  const records = output.split('\0')
  const entries: GitStatusEntry[] = []
  for (let at = 0; at < records.length; at += 1) {
    const record = records[at]
    if (record === undefined || record.length < 4) continue
    const index = record.charAt(0)
    const worktree = record.charAt(1)
    const path = record.slice(3)
    if (index === 'R' || index === 'C' || worktree === 'R' || worktree === 'C') {
      // `split` yields the record after a rename's path even when it is empty.
      const [origPath = ''] = records.slice(at + 1, at + 2)
      at += 1
      entries.push({ index, worktree, path, origPath })
    } else {
      entries.push({ index, worktree, path })
    }
  }
  return entries
}

/** Status, staging, commits, pushes, worktrees, and hook facts for one repository path. */
export class GitFacade {
  /**
   * @param runner - resolves the shared bounded git runner, or none without git.
   */
  constructor(private readonly runner: () => Promise<GitRunnerLike | null>) {}

  /**
   * Read the working-tree status.
   * @param cwd - repository or nested working directory.
   * @param signal - caller lifetime.
   * @returns parsed porcelain entries.
   */
  async status(cwd: string, signal: AbortSignal): Promise<GitStatusEntry[]> {
    const result = await this.run(['status', '--porcelain=v1', '-z'], cwd, signal)
    return parseGitStatus(result.stdout)
  }

  /**
   * Create one linked worktree at a full commit.
   * @param cwd - source repository working directory.
   * @param request - checkout path, base commit, and optional new branch.
   * @param signal - caller lifetime.
   * @param sandbox - optional caller-session confinement scope.
   */
  async addWorktree(cwd: string, request: GitWorktreeCreateRequest, signal: AbortSignal, sandbox?: GitSandboxScope): Promise<void> {
    if (!/^[0-9a-f]{40}$|^[0-9a-f]{64}$/u.test(request.base)) throw new Error('git worktree add requires a full base commit')
    if (request.branch !== undefined && (request.branch.trim() === '' || request.branch.startsWith('-'))) throw new Error('git worktree add requires a branch name')
    await this.run([
      '-c', 'core.hooksPath=/dev/null', 'worktree', 'add', '--quiet',
      ...request.branch === undefined ? ['--detach'] : ['-b', request.branch], '--', request.path, request.base,
    ], cwd, signal, undefined, undefined, sandbox)
  }

  /**
   * Remove one clean linked worktree without touching its branch.
   * @param cwd - source repository working directory.
   * @param path - checkout path.
   * @param signal - caller lifetime.
   * @param sandbox - optional caller-session confinement scope.
   */
  async removeWorktree(cwd: string, path: string, signal: AbortSignal, sandbox?: GitSandboxScope): Promise<void> {
    await this.run(['worktree', 'remove', '--', path], cwd, signal, undefined, undefined, sandbox)
  }

  /**
   * List registered worktrees.
   * @param cwd - repository working directory.
   * @param signal - caller lifetime.
   * @returns parsed worktree registrations.
   */
  async worktrees(cwd: string, signal: AbortSignal): Promise<GitWorktreeInfo[]> {
    const result = await this.run(['worktree', 'list', '--porcelain'], cwd, signal)
    return parseGitWorktrees(result.stdout)
  }

  /**
   * Stage paths.
   * @param cwd - repository working directory.
   * @param paths - paths relative to the repository root.
   * @param signal - caller lifetime.
   */
  async stage(cwd: string, paths: readonly string[], signal: AbortSignal): Promise<void> {
    if (paths.length === 0) return
    await this.run(['add', '--', ...paths], cwd, signal)
  }

  /**
   * Unstage paths without touching their worktree content.
   * @param cwd - repository working directory.
   * @param paths - paths relative to the repository root.
   * @param signal - caller lifetime.
   */
  async unstage(cwd: string, paths: readonly string[], signal: AbortSignal): Promise<void> {
    if (paths.length === 0) return
    await this.run(['reset', '-q', 'HEAD', '--', ...paths], cwd, signal)
  }

  /**
   * Commit the current index with hooks disabled.
   * @param cwd - repository working directory.
   * @param message - nonempty commit message.
   * @param signal - caller lifetime.
   * @returns the committed object name.
   */
  async commit(cwd: string, message: string, signal: AbortSignal): Promise<string> {
    if (message.trim() === '') throw new Error('git commit requires a nonempty message')
    const result = await this.run(['commit', '--no-verify', '-m', message], cwd, signal)
    return result.stdout.trim()
  }

  /**
   * Push an explicitly approved remote/branch.
   * @param cwd - repository working directory.
   * @param request - approval plus optional remote and branch.
   * @param signal - caller lifetime.
   */
  async push(
    cwd: string,
    request: { approved: boolean; remote?: string; branch?: string },
    signal: AbortSignal,
  ): Promise<void> {
    if (!request.approved) throw new GitPushApprovalError()
    await this.run([
      'push',
      ...request.remote === undefined ? [] : [request.remote],
      ...request.branch === undefined ? [] : [request.branch],
    ], cwd, signal)
  }

  /**
   * Report the hooks directory Git would consult.
   * @param cwd - repository working directory.
   * @param signal - caller lifetime.
   * @returns the repository-relative or absolute hooks path.
   */
  async hooksInfo(cwd: string, signal: AbortSignal): Promise<{ path: string }> {
    const result = await this.run(['rev-parse', '--git-path', 'hooks'], cwd, signal)
    return { path: result.stdout.trim() }
  }

  /**
   * Build a commit in a temporary index without touching the repository index, work tree, or refs.
   * @param cwd - repository or nested working directory.
   * @param request - expected base, selected files, write scopes, and message.
   * @param signal - caller lifetime.
   * @returns the new commit and its tree before any ref moves.
   */
  async commitScratch(cwd: string, request: GitScratchCommitRequest, signal: AbortSignal): Promise<GitScratchCommitResult> {
    if (!/^[0-9a-f]{40}$|^[0-9a-f]{64}$/u.test(request.expectedHead)) throw new Error('git scratch commit requires a full expected head')
    if (request.message.trim() === '' || request.message.includes('\0')) throw new Error('git scratch commit requires a nonempty message')
    if (request.files.length === 0 || new Set(request.files).size !== request.files.length) throw new Error('git scratch commit requires unique files')
    for (const file of request.files) {
      if (/[\\:\p{Cc}]/u.test(file) || file.split('/').some(part => part === '' || part === '.' || part === '..' || /[. ]$|^\.git$/iu.test(part))
        || !request.writeScopes.some(scope => file === scope || file.startsWith(scope + '/'))) {
        throw new Error('git scratch commit files must be unique relative paths inside the write scopes')
      }
    }
    const gitDir = (await this.run(['rev-parse', '--absolute-git-dir'], cwd, signal, undefined, undefined, request.sandbox)).stdout.trim()
    const scratch = await mkdtemp(join(gitDir, 'ocean-git-'))
    try {
      const index = join(scratch, 'index')
      const env = { GIT_INDEX_FILE: index }
      await this.run(['read-tree', request.expectedHead], cwd, signal, env, undefined, request.sandbox)
      await this.run(['add', '--', ...request.files], cwd, signal, env, undefined, request.sandbox)
      const changes = (await this.run(['diff-index', '--cached', '--raw', '--no-renames', '-z', request.expectedHead, '--'], cwd, signal, env, undefined, request.sandbox)).stdout
      if (changes === '') throw new Error('git scratch commit has no changes')
      const records = changes.slice(0, -1).split('\0')
      for (const [at, entry] of records.entries()) {
        if (at % 2 === 1 ? !request.files.includes(entry) : !scratchChange.test(entry)) {
          throw new Error('git scratch commit may change only selected regular files')
        }
      }
      const tree = (await this.run(['write-tree'], cwd, signal, env, undefined, request.sandbox)).stdout.trim()
      const headSha = (await this.run(['commit-tree', tree, '-p', request.expectedHead, '-F', '-'], cwd, signal, undefined, request.message, request.sandbox)).stdout.trim()
      if (!/^[0-9a-f]{40}$|^[0-9a-f]{64}$/u.test(headSha)) throw new Error('git scratch commit returned no full commit id')
      return { headSha, tree }
    } finally {
      await rm(scratch, { recursive: true, force: true })
    }
  }

  /**
   * Move one ref with compare-and-swap.
   * @param cwd - repository working directory.
   * @param ref - full ref name.
   * @param newSha - target commit.
   * @param expectedSha - current commit the update expects.
   * @param signal - caller lifetime.
   * @param sandbox - optional caller-session confinement scope.
   */
  async updateRef(
    cwd: string, ref: string, newSha: string, expectedSha: string, signal: AbortSignal, sandbox?: GitSandboxScope,
  ): Promise<void> {
    if (!ref.startsWith('refs/')) throw new Error('git updateRef requires a full ref')
    if (!/^[0-9a-f]{40}$|^[0-9a-f]{64}$/u.test(newSha) || !/^[0-9a-f]{40}$|^[0-9a-f]{64}$/u.test(expectedSha)) throw new Error('git updateRef requires full commit ids')
    await this.run(['update-ref', '--no-deref', ref, newSha, expectedSha], cwd, signal, undefined, undefined, sandbox)
  }

  /**
   * Synchronize the repository index from one committed base to a new commit without touching the work tree.
   * @param cwd - repository working directory.
   * @param previous - previous commit.
   * @param next - new commit.
   * @param signal - caller lifetime.
   * @param sandbox - optional caller-session confinement scope.
   */
  async syncIndex(
    cwd: string, previous: string, next: string, signal: AbortSignal, sandbox?: GitSandboxScope,
  ): Promise<void> {
    if (!/^[0-9a-f]{40}$|^[0-9a-f]{64}$/u.test(previous) || !/^[0-9a-f]{40}$|^[0-9a-f]{64}$/u.test(next)) throw new Error('git syncIndex requires full commit ids')
    await this.run(['read-tree', '-i', '-m', previous, next], cwd, signal, undefined, undefined, sandbox)
  }

  private async run(
    args: readonly string[], cwd: string, signal: AbortSignal,
    env?: Readonly<Record<string, string>>, stdin?: string, sandbox?: GitSandboxScope,
  ): Promise<GitRunResult> {
    const runner = await this.runner()
    if (runner === null) throw new Error('git is unavailable')
    const result = await runner.run(args, {
      cwd, signal, ...env === undefined ? {} : { env }, ...stdin === undefined ? {} : { stdin },
      ...sandbox === undefined ? {} : { sandbox },
    })
    if (result.exitCode !== 0) throw new GitCommandError(args, result)
    if (result.truncated) throw new Error(`git ${args.join(' ')} output was truncated`)
    return result
  }
}
