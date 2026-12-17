/** Consumer-facing Git operations over one bounded runner. */
import type { GitRunOptions, GitRunResult } from './git.ts'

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
      const origPath = records[at + 1]
      at += 1
      entries.push({ index, worktree, path, ...origPath === undefined ? {} : { origPath } })
    } else {
      entries.push({ index, worktree, path })
    }
  }
  return entries
}

/** Status, staging, commit, push, and hook facts for one repository path. */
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

  private async run(args: readonly string[], cwd: string, signal: AbortSignal): Promise<GitRunResult> {
    const runner = await this.runner()
    if (runner === null) throw new Error('git is unavailable')
    const result = await runner.run(args, { cwd, signal })
    if (result.exitCode !== 0) throw new GitCommandError(args, result)
    if (result.truncated) throw new Error(`git ${args.join(' ')} output was truncated`)
    return result
  }
}
