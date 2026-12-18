import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { SessionId } from '@ocean/ocean-session'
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

describe('git facade refusals and bounds', () => {
  const signal = new AbortController().signal
  const head = 'a'.repeat(40)
  const next = 'b'.repeat(40)

  it('reports git as unavailable without a runner, truncated output, and empty messages or paths', async () => {
    const missing = new GitFacade(async () => null)
    await expect(missing.status('/repo', signal)).rejects.toThrow('git is unavailable')
    const truncated = facade(() => ({ ...ok('x'), truncated: true }))
    await expect(truncated.git.status('/repo', signal)).rejects.toThrow('output was truncated')
    const b = facade()
    await expect(b.git.stage('/repo', [], signal)).resolves.toBeUndefined()
    await expect(b.git.unstage('/repo', [], signal)).resolves.toBeUndefined()
    await expect(b.git.commit('/repo', '  ', signal)).rejects.toThrow('nonempty message')
    expect(b.calls).toEqual([])
    await b.git.commit('/repo', 'message', signal)
    await b.git.push('/repo', { approved: true, remote: 'origin', branch: 'main' }, signal)
    await b.git.push('/repo', { approved: true }, signal)
    expect(b.calls.map(call => call.args)).toEqual([
      ['commit', '--no-verify', '-m', 'message'],
      ['push', 'origin', 'main'],
      ['push'],
    ])
  })

  it('refuses worktrees without a full base commit or with a usable branch name', async () => {
    const b = facade()
    await expect(b.git.addWorktree('/repo', { path: '/repo/.git/wt', base: 'abc' }, signal)).rejects.toThrow('full base commit')
    await expect(b.git.addWorktree('/repo', { path: '/repo/.git/wt', base: head, branch: ' ' }, signal)).rejects.toThrow('requires a branch name')
    await expect(b.git.addWorktree('/repo', { path: '/repo/.git/wt', base: head, branch: '-bad' }, signal)).rejects.toThrow('requires a branch name')
    expect(b.calls).toEqual([])
  })

  it('refuses scratch commits with a partial head, a blank message, and repeated or malformed files', async () => {
    const b = facade()
    const request = { expectedHead: head, files: ['src/a.ts'], writeScopes: ['src'], message: 'x' }
    await expect(b.git.commitScratch('/repo', { ...request, expectedHead: 'abc' }, signal)).rejects.toThrow('full expected head')
    await expect(b.git.commitScratch('/repo', { ...request, message: ' ' }, signal)).rejects.toThrow('nonempty message')
    await expect(b.git.commitScratch('/repo', { ...request, message: 'a\0b' }, signal)).rejects.toThrow('nonempty message')
    await expect(b.git.commitScratch('/repo', { ...request, files: [] }, signal)).rejects.toThrow('unique files')
    await expect(b.git.commitScratch('/repo', { ...request, files: ['src/a.ts', 'src/a.ts'] }, signal)).rejects.toThrow('unique files')
    for (const file of ['src\\a', 'src:a', 'src/a\nb', 'src//a', 'src/./a', 'src/../a', 'src/a.', 'src/a ', '.git/config', 'src/.git']) {
      await expect(b.git.commitScratch('/repo', { ...request, files: [file] }, signal)).rejects.toThrow('inside the write scopes')
    }
    expect(b.calls).toEqual([])
  })

  it('refuses a scratch diff that touches an unselected path, a non-regular mode, or an unmerged entry', async () => {
    const root = await mkdtemp(join(tmpdir(), 'ocean-git-facade-'))
    const entry = (header: string, path: string) => ok(`${header}\0${path}\0`)
    const changes: [string, GitRunResult][] = [
      ['unselected path', entry(':100644 100644 ' + head + ' ' + next + ' M', 'src/other.ts')],
      ['symlink', entry(':100644 120000 ' + head + ' ' + next + ' M', 'src/a.ts')],
      ['unmerged', entry(':100644 100644 ' + head + ' ' + next + ' U', 'src/a.ts')],
    ]
    for (const [kind, change] of changes) {
      const b = facade(args => args[0] === 'rev-parse' ? ok(root + '\n') : args[0] === 'diff-index' ? change : ok())
      await expect(b.git.commitScratch('/repo', { expectedHead: head, files: ['src/a.ts'], writeScopes: ['src'], message: 'x' }, signal),
        kind).rejects.toThrow('only selected regular files')
    }
    const b = facade((args) => {
      if (args[0] === 'rev-parse') return ok(root + '\n')
      if (args[0] === 'diff-index') return entry(':100644 100644 ' + head + ' ' + next + ' M', 'src/a.ts')
      if (args[0] === 'commit-tree') return ok('short\n')
      return ok()
    })
    await expect(b.git.commitScratch('/repo', { expectedHead: head, files: ['src/a.ts'], writeScopes: ['src'], message: 'x' }, signal))
      .rejects.toThrow('no full commit id')
    await rm(root, { recursive: true, force: true })
  })

  it('confines worktree, scratch, and ref commands under the caller-session sandbox scope', async () => {
    const root = await mkdtemp(join(tmpdir(), 'ocean-git-facade-'))
    const scope = { sessionId: SessionId('scoped'), workspaceRoot: '/repo' }
    const b = facade((args) => {
      if (args[0] === 'rev-parse') return ok(root + '\n')
      if (args[0] === 'diff-index') return ok(':100644 100644 ' + head + ' ' + next + ' M\0src/a.ts\0')
      if (args[0] === 'write-tree') return ok('tree\n')
      if (args[0] === 'commit-tree') return ok(next + '\n')
      return ok()
    })
    await b.git.addWorktree('/repo', { path: '/repo/.git/wt', base: head }, signal, scope)
    await b.git.removeWorktree('/repo', '/repo/.git/wt', signal, scope)
    await b.git.commitScratch('/repo', { expectedHead: head, files: ['src/a.ts'], writeScopes: ['src'], message: 'x', sandbox: scope }, signal)
    await b.git.updateRef('/repo', 'refs/heads/task', next, head, signal, scope)
    await b.git.syncIndex('/repo', head, next, signal, scope)
    expect(b.calls.every(call => call.options.sandbox === scope)).toBe(true)
    expect(b.calls.map(call => call.args[0])).toEqual(['-c', 'worktree', 'rev-parse', 'read-tree', 'add', 'diff-index', 'write-tree', 'commit-tree', 'update-ref', 'read-tree'])
    await rm(root, { recursive: true, force: true })
  })

  it('refuses ref updates without a full ref or full commit ids', async () => {
    const b = facade()
    await expect(b.git.updateRef('/repo', 'heads/task', next, head, signal)).rejects.toThrow('full ref')
    await expect(b.git.updateRef('/repo', 'refs/heads/task', 'abc', head, signal)).rejects.toThrow('full commit ids')
    await expect(b.git.updateRef('/repo', 'refs/heads/task', next, 'abc', signal)).rejects.toThrow('full commit ids')
    await expect(b.git.syncIndex('/repo', 'abc', next, signal)).rejects.toThrow('full commit ids')
    await expect(b.git.syncIndex('/repo', head, 'abc', signal)).rejects.toThrow('full commit ids')
    expect(b.calls).toEqual([])
  })

  it('parses bare and reason-less locked worktrees and a rename whose source record is missing', () => {
    expect(parseGitWorktrees('bare\nworktree /bare\nlocked\n\n')).toEqual([{ path: '/bare', head: null, branch: null, bare: true, locked: 'locked' }])
    // The split remainder after a trailing NUL stands in for the missing source as an empty origin.
    expect(parseGitStatus('R  src/new.ts\0')).toEqual([{ index: 'R', worktree: ' ', path: 'src/new.ts', origPath: '' }])
  })
})
