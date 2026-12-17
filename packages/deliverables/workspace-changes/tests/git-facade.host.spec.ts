import { describe, expect, it, vi } from 'vitest'
import type { GitRunOptions, GitRunResult } from '../src/git.ts'
import { GitCommandError, GitFacade, GitPushApprovalError, parseGitStatus, parseGitWorktrees } from '../src/git-facade.ts'

const ok = (stdout = ''): GitRunResult => ({ exitCode: 0, stdout, stderr: '', truncated: false })

function facade(result: (args: readonly string[]) => GitRunResult = () => ok()) {
  const calls: { args: readonly string[]; options: GitRunOptions }[] = []
  const run = vi.fn(async (args: readonly string[], options: GitRunOptions) => {
    calls.push({ args, options })
    return result(args)
  })
  return { git: new GitFacade(async () => ({ run })), calls, run }
}

describe('git facade', () => {
  it('parses porcelain status including renames', () => {
    expect(parseGitStatus(' M src/a.ts\0R  src/new.ts\0src/old.ts\0?? note.txt\0')).toEqual([
      { index: ' ', worktree: 'M', path: 'src/a.ts' },
      { index: 'R', worktree: ' ', path: 'src/new.ts', origPath: 'src/old.ts' },
      { index: '?', worktree: '?', path: 'note.txt' },
    ])
  })

  it('parses registered worktrees, including detached and locked entries', () => {
    expect(parseGitWorktrees('worktree /repo\nHEAD abc\nbranch refs/heads/main\n\nworktree /repo/wt\nHEAD def\ndetached\nlocked busy\n')).toEqual([
      { path: '/repo', head: 'abc', branch: 'refs/heads/main', bare: false },
      { path: '/repo/wt', head: 'def', branch: null, bare: false, locked: 'busy' },
    ])
  })

  it('runs bounded status, staging, commit, and hook lookup', async () => {
    const b = facade(args => ok(args[0] === 'commit' ? 'abc123\n' : args[0] === 'status' ? ' M a\0' : 'hooks'))
    const signal = new AbortController().signal
    expect(await b.git.status('/repo', signal)).toEqual([{ index: ' ', worktree: 'M', path: 'a' }])
    await b.git.stage('/repo', ['a'], signal)
    await b.git.unstage('/repo', ['a'], signal)
    expect(await b.git.commit('/repo', 'message', signal)).toBe('abc123')
    expect(await b.git.worktrees('/repo', signal)).toEqual([])
    expect(await b.git.hooksInfo('/repo', signal)).toEqual({ path: 'hooks' })
    expect(b.calls.map(call => call.args)).toEqual([
      ['status', '--porcelain=v1', '-z'],
      ['add', '--', 'a'],
      ['reset', '-q', 'HEAD', '--', 'a'],
      ['commit', '--no-verify', '-m', 'message'],
      ['worktree', 'list', '--porcelain'],
      ['rev-parse', '--git-path', 'hooks'],
    ])
  })

  it('refuses unapproved pushes and reports command failures', async () => {
    const b = facade(args => args[0] === 'status' ? { exitCode: 1, stdout: '', stderr: 'boom', truncated: false } : ok())
    await expect(b.git.push('/repo', { approved: false }, new AbortController().signal)).rejects.toBeInstanceOf(GitPushApprovalError)
    await expect(b.git.status('/repo', new AbortController().signal)).rejects.toBeInstanceOf(GitCommandError)
  })
})
