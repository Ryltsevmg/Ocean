/** Exercise Git metadata on disposable repositories. The subprocess fixture never executes a transport. */
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs'
import * as os from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import AgentLoop from '@ocean/ocean-agent-loop'
import { mountAgentLoopTestDependencies } from '@ocean/ocean-agent-loop-testkit'
import { SandboxProvider, type ConfinedArgv } from '@ocean/ocean-sandbox'
import SandboxPolicyService from '@ocean/ocean-sandbox-policy'
import { SessionId } from '@ocean/ocean-session'
import type { SubprocessSpawnSpec } from '@ocean/ocean-subprocess'
import LocalSubprocessRuntime from '@ocean/ocean-subprocess-local'
import { expect, it, onTestFinished, vi } from 'vitest'
import { MockAdapter } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { mountWorkingDirectoryFixture } from '../../../subagent/subagent/tests/working-directory-fixture.ts'
import { inspectTeamBranch, publishTeamBranch, teamGitHubHost, validTeamBranch } from '../src/team-publish.ts'

vi.mock('node:os', async importOriginal => ({ ...await importOriginal<typeof os>() }))

const signal = new AbortController().signal
const limits = { timeoutMs: 5000, graceMs: 250 }
const repository = 'Example/Demo'
const branch = 'codex/team-' + 'a'.repeat(32)
const ref = 'refs/heads/' + branch

class PublishSandbox extends SandboxProvider {
  partial = false
  async confine(argv: readonly string[]): Promise<ConfinedArgv> {
    return { argv: [...argv], enforcement: this.partial ? 'partial' : 'full', denialSignatures: [], runnerFailureRules: [] }
  }
}

async function fixture(url = 'git@github.com:example/demo.git') {
  const cwd = realpathSync(mkdtempSync(join(os.tmpdir(), 'ocean-publish-test-')))
  const ctx = new Context()
  onTestFinished(async () => {
    vi.restoreAllMocks()
    await ctx.fiber.dispose()
    rmSync(cwd, { recursive: true, force: true })
  })
  const git = (...args: string[]) => execFileSync('git', [
    '-c', 'core.hooksPath=/dev/null', '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false',
    ...args,
  ], { cwd, encoding: 'utf8', env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' } }).trim()
  git('init', '--quiet')
  git('commit', '--quiet', '--allow-empty', '-m', 'base')
  const baseSha = git('rev-parse', 'HEAD')
  git('commit', '--quiet', '--allow-empty', '-m', 'writer')
  const headSha = git('rev-parse', 'HEAD')
  git('branch', branch)
  git('remote', 'add', 'origin', url)
  const path = join(cwd, '.git', 'ocean-team-' + 'a'.repeat(32))
  mkdirSync(path)
  const checkout = { repository: cwd, path, branch, headSha, baseSha }
  await mountAgentLoopTestDependencies(ctx)
  await mountWorkingDirectoryFixture(ctx)
  await ctx.plugin(SandboxPolicyService, { mode: 'workspace-write', workspaceRoot: cwd })
  await ctx.plugin(PublishSandbox)
  await ctx.plugin(LocalSubprocessRuntime)
  await ctx.plugin(AgentLoop, { agents: [] })
  ctx.llm.registerAdapter(['mock'], new MockAdapter([]))
  const lead = await ctx.agentLoop.create(SessionId('lead'), { provider: 'mock', model: 'mock' }, { cwd })
  const runtime = ctx.subprocess
  // A real executable inside /usr/bin; some hosts symlink /usr/bin/false to a cargo path outside the trusted root.
  const executable = process.platform === 'win32' ? 'C:\\Windows\\System32\\where.exe' : '/usr/bin/true'
  const resolve = vi.spyOn(runtime, 'resolveExecutable').mockResolvedValue(executable)
  const transport: SubprocessSpawnSpec[] = []
  const remote = { text: '', fail: false, lossy: false, throw: false }
  vi.spyOn(runtime, 'spawn').mockImplementation((spec) => {
    const { argv } = spec
    let text = ''
    let exitCode = 0
    if (argv.includes('config') || argv.includes('rev-parse')) {
      text = execFileSync('git', argv.slice(1), { cwd: spec.cwd, env: { ...spec.env, PATH: process.env.PATH }, encoding: 'utf8' })
    } else {
      transport.push(spec)
      expect(spec.env?.GIT_ALLOW_PROTOCOL).toBe('https')
      expect(spec.cwd).not.toBe(cwd)
      expect(readdirSync(spec.cwd).sort()).toEqual(['HEAD', 'refs'])
      const local = execFileSync('git', ['rev-parse', '--verify', 'HEAD'], {
        cwd: spec.cwd, env: { ...spec.env, PATH: process.env.PATH, GIT_ALLOW_PROTOCOL: '' }, encoding: 'utf8',
      })
      expect(local.trim()).toBe(headSha)
      if (remote.throw) throw new Error('private transport detail')
      if (remote.fail) exitCode = 1
      text = remote.text
    }
    return {
      done: Promise.resolve({ exitCode, signal: null }), terminate: vi.fn(), waitForExit: async () => true,
      stdin: undefined, stdout: undefined, stderr: undefined, control: undefined,
      collected: { stdout: { readFrom: () => ({ text, nextOffset: text.length, lossy: remote.lossy }) } },
    }
  })
  const inspect = () => inspectTeamBranch(ctx, lead, checkout, repository, signal, limits)
  const publish = () => publishTeamBranch(ctx, lead, checkout, repository, signal, limits)
  return { git, ctx, checkout, executable, resolve, transport, remote, inspect, publish }
}

it('publishes only a new explicit branch, and resolves an unanswered push by reading its SHA', async () => {
  const { checkout, executable, resolve, transport, remote, inspect, publish } = await fixture()
  expect(await inspect()).toBe('absent')
  remote.fail = true
  await expect(publish()).rejects.toMatchObject({ code: 'TEAM_PUBLISH_UNCONFIRMED' })
  remote.fail = false
  remote.text = checkout.headSha + '\t' + ref + '\n'
  expect(await inspect()).toBe('published')
  const requests = transport.filter(item => item.argv.includes('push'))
  expect(requests).toHaveLength(1)
  const { argv, env } = requests[0]!
  expect(argv).toEqual(expect.arrayContaining([
    '--no-verify', 'core.hooksPath=/dev/null', 'http.followRedirects=false', '--force-with-lease=' + ref + ':',
    'https://github.com/Example/Demo.git', checkout.headSha + ':' + ref, 'credential.helper=!"$TEAM_GITHUB_CLI" auth git-credential',
  ]))
  expect(env?.TEAM_GITHUB_CLI).toBe(realpathSync(executable))
  expect(resolve.mock.calls[0]![1]?.PATH).not.toContain(checkout.repository)
  expect(readdirSync(join(checkout.repository, '.git')).some(item => item.startsWith('ocean-publish-'))).toBe(false)
  remote.text = checkout.baseSha + '\t' + ref
  await expect(inspect()).rejects.toMatchObject({ code: 'TEAM_PUBLISH_CONFLICT' })
})

it('refuses a different local commit and alternate push destinations before transport', async () => {
  const { git, checkout, transport, inspect, publish } = await fixture('https://github.com/Example/Demo')
  await publish()
  git('update-ref', ref, checkout.baseSha)
  await expect(publish()).rejects.toMatchObject({ code: 'TEAM_PUBLISH_STALE' })
  git('config', 'remote.origin.pushurl', 'https://github.com/other/repo')
  await expect(inspect()).rejects.toMatchObject({ code: 'TEAM_PUBLISH_ORIGIN' })
  git('config', '--unset', 'remote.origin.pushurl')
  git('config', 'url.https://example.invalid/.insteadOf', 'https://github.com/')
  await expect(inspect()).rejects.toMatchObject({ code: 'TEAM_PUBLISH_ORIGIN' })
  expect(transport).toHaveLength(1)
})

it('rejects ambiguous destinations, a wrong origin and unchecked branch data', async () => {
  const { checkout, transport, publish } = await fixture('https://github.com.example.invalid/Example/Demo')
  await expect(publish()).rejects.toMatchObject({ code: 'TEAM_PUBLISH_ORIGIN' })
  for (const name of ['other', 'a/b.git', 'a/b?test', 'a/../b', 'a/b\n']) expect(validTeamBranch(name, branch, checkout.headSha)).toBe(false)
  expect(validTeamBranch(repository, 'main', checkout.headSha)).toBe(false)
  expect(validTeamBranch(repository, branch, 'HEAD')).toBe(false)
  checkout.headSha = checkout.baseSha
  await expect(publish()).rejects.toMatchObject({ code: 'TEAM_GITHUB_TARGET' })
  expect(transport).toHaveLength(0)
})

it('requires a trusted local runtime, confinement and the original workspace', async () => {
  await expect(teamGitHubHost(new Context(), signal)).rejects.toMatchObject({ code: 'TEAM_GITHUB_LOCAL' })
  const { ctx, checkout, resolve, transport, inspect } = await fixture()
  resolve.mockResolvedValueOnce(checkout.path)
  await expect(inspect()).rejects.toMatchObject({ code: 'TEAM_GITHUB_LOCAL' })
  const sandbox = ctx.sandbox as PublishSandbox
  sandbox.partial = true
  await expect(inspect()).rejects.toMatchObject({ code: 'TEAM_PUBLISH_ROOT' })
  checkout.path += '-elsewhere'
  await expect(inspect()).rejects.toMatchObject({ code: 'TEAM_PUBLISH_ROOT' })
  checkout.repository += '-elsewhere'
  await expect(inspect()).rejects.toMatchObject({ code: 'TEAM_PUBLISH_ROOT' })
  expect(transport).toHaveLength(0)
})

it('withholds truncated output and private failure details', async () => {
  const { remote, inspect } = await fixture()
  remote.lossy = true
  await expect(inspect()).rejects.toMatchObject({ code: 'TEAM_PUBLISH_UNCONFIRMED' })
  remote.lossy = false
  remote.throw = true
  await expect(inspect()).rejects.toThrow('Inspect the remote branch')
})

it('rejects a helper inside the active project even if the project is a tool search root', async () => {
  const { checkout, resolve, inspect, transport } = await fixture()
  const user = os.userInfo()
  vi.spyOn(os, 'userInfo').mockReturnValue({ ...user, homedir: checkout.repository })
  const binary = join(checkout.repository, '.local', 'bin', 'gh')
  mkdirSync(binary, { recursive: true })
  resolve.mockResolvedValueOnce(binary)
  await expect(inspect()).rejects.toMatchObject({ code: 'TEAM_GITHUB_LOCAL' })
  expect(transport).toHaveLength(0)
})

it('selects a noninteractive local CLI profile independently of project PATH and inherited Git configuration', async () => {
  const { ctx, resolve } = await fixture()
  vi.stubEnv('GIT_TRACE', '1')
  onTestFinished(() => { vi.unstubAllEnvs() })
  const host = await teamGitHubHost(ctx, signal)
  expect(host.env).toMatchObject({ GIT_TRACE: undefined, GH_HOST: 'github.com', GH_PROMPT_DISABLED: '1', GH_TOKEN: undefined })
  vi.spyOn(os, 'platform').mockReturnValue(process.platform === 'win32' ? 'linux' : 'win32')
  await expect(teamGitHubHost(ctx, signal)).rejects.toMatchObject({ code: 'TEAM_GITHUB_LOCAL' })
  expect(resolve.mock.calls[0]![1]?.PATH).not.toBe(resolve.mock.calls[1]![1]?.PATH)
})
