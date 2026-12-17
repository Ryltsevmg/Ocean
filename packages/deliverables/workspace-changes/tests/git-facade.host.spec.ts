import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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

  it('builds a commit in a temporary index and moves a ref after the caller persists it', async () => {
    const root = await mkdtemp(join(tmpdir(), 'ocean-git-facade-'))
    const head = 'a'.repeat(40)
    const next = 'b'.repeat(40)
    const b = facade((args) => {
      if (args[0] === 'rev-parse') return ok(root + '\n')
      if (args[0] === 'diff-index') return ok(':100644 100644 ' + head + ' ' + next + ' M\0src/a.ts\0')
      if (args[0] === 'write-tree') return ok('tree\n')
      if (args[0] === 'commit-tree') return ok(next + '\n')
      return ok()
    })
    const signal = new AbortController().signal
    await expect(b.git.commitScratch('/repo', {
      expectedHead: head, files: ['src/a.ts'], writeScopes: ['src'], message: 'change',
    }, signal)).resolves.toEqual({ headSha: next, tree: 'tree' })
    const scratchCalls = b.calls.filter(call => ['read-tree', 'add', 'diff-index', 'write-tree', 'commit-tree'].includes(call.args[0] ?? ''))
    expect(scratchCalls.map(call => call.args)).toEqual([
      ['read-tree', head], ['add', '--', 'src/a.ts'], ['diff-index', '--cached', '--raw', '--no-renames', '-z', head, '--'],
      ['write-tree'], ['commit-tree', 'tree', '-p', head, '-F', '-'],
    ])
    expect(scratchCalls[0]?.options.env?.GIT_INDEX_FILE).toContain('ocean-git-')
    expect(scratchCalls[4]?.options.stdin).toBe('change')
    await b.git.updateRef('/repo', 'refs/heads/task', next, head, signal)
    await b.git.syncIndex('/repo', head, next, signal)
    expect(b.calls.slice(-2).map(call => call.args)).toEqual([
      ['update-ref', '--no-deref', 'refs/heads/task', next, head],
      ['read-tree', '-i', '-m', head, next],
    ])
    await rm(root, { recursive: true, force: true })
  })

  it('rejects scratch commits outside the write scopes or without changes', async () => {
    const root = await mkdtemp(join(tmpdir(), 'ocean-git-facade-'))
    const b = facade(args => args[0] === 'rev-parse' ? ok(root + '\n') : ok())
    const signal = new AbortController().signal
    await expect(b.git.commitScratch('/repo', {
      expectedHead: 'a'.repeat(40), files: ['other/a.ts'], writeScopes: ['src'], message: 'x',
    }, signal)).rejects.toThrow('write scopes')
    await expect(b.git.commitScratch('/repo', {
      expectedHead: 'a'.repeat(40), files: ['src/a.ts'], writeScopes: ['src'], message: 'x',
    }, signal)).rejects.toThrow('no changes')
    await rm(root, { recursive: true, force: true })
  })

  it('creates and removes linked worktrees at full commits', async () => {
    const b = facade()
    const signal = new AbortController().signal
    await b.git.addWorktree('/repo', { path: '/repo/.git/wt', base: 'a'.repeat(40), branch: 'codex/team-task' }, signal)
    await b.git.addWorktree('/repo', { path: '/repo/.git/review', base: 'b'.repeat(40) }, signal)
    await b.git.removeWorktree('/repo', '/repo/.git/wt', signal)
    expect(b.calls.map(call => call.args)).toEqual([
      ['-c', 'core.hooksPath=/dev/null', 'worktree', 'add', '--quiet', '-b', 'codex/team-task', '--', '/repo/.git/wt', 'a'.repeat(40)],
      ['-c', 'core.hooksPath=/dev/null', 'worktree', 'add', '--quiet', '--detach', '--', '/repo/.git/review', 'b'.repeat(40)],
      ['worktree', 'remove', '--', '/repo/.git/wt'],
    ])
  })

  it('refuses unapproved pushes and reports command failures', async () => {
    const b = facade(args => args[0] === 'status' ? { exitCode: 1, stdout: '', stderr: 'boom', truncated: false } : ok())
    await expect(b.git.push('/repo', { approved: false }, new AbortController().signal)).rejects.toBeInstanceOf(GitPushApprovalError)
    await expect(b.git.status('/repo', new AbortController().signal)).rejects.toBeInstanceOf(GitCommandError)
  })
})
