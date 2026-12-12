/** Explicit publication of a reviewed writer commit through the signed-in local GitHub CLI. */
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { platform, userInfo } from 'node:os'
import { delimiter, dirname, isAbsolute, join, relative, sep } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@ocean/ocean-agent'
import type { SubprocessRuntime } from '@ocean/ocean-subprocess'
import type {} from '@ocean/ocean-sandbox'
import type {} from '@ocean/ocean-sandbox-policy'
import type {} from '@ocean/ocean-working-directory'
import { TeamError } from './error.ts'
import type { TeamCheckout } from './types.ts'

interface Limits {
  timeoutMs: number
  graceMs: number
}

interface GitHubHost {
  runtime: SubprocessRuntime
  executable: string
  path: string
  home: string
  env: NodeJS.ProcessEnv
}

/**
 * Validate the owner, project and writer ref before constructing any Git or API arguments.
 * @param repository - explicit owner/repository without a transport suffix.
 * @param branch - Ocean writer branch.
 * @param headSha - full GitHub commit id.
 * @returns whether all three values are unambiguous.
 */
export function validTeamBranch(repository: string, branch: string, headSha: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_-][A-Za-z0-9._-]{0,99}$/u.test(repository)
    && !/\.git$/iu.test(repository) && /^codex\/team-[0-9a-f]{32}$/u.test(branch) && /^[a-f0-9]{40}$/u.test(headSha)
}

async function trustedTool(runtime: SubprocessRuntime, name: string, path: string, signal: AbortSignal): Promise<string> {
  const binary = await runtime.resolveExecutable(name, { PATH: path, PATHEXT: '.EXE' }, signal)
  const canonical = await realpath(binary)
  const directories = path.split(delimiter)
  if (!directories.includes(dirname(canonical)) && !canonical.startsWith('/opt/homebrew/Cellar/')
    && !canonical.startsWith('/usr/local/Cellar/') && !canonical.startsWith('/usr/lib/git-core/')) {
    throw new TeamError('install git and gh outside the workspace in a trusted tool directory', 'TEAM_GITHUB_LOCAL')
  }
  return canonical
}

/**
 * Pin the CLI executable and profile outside project-controlled lookup paths.
 * @param ctx - Host execution providers.
 * @param signal - cancellation during local discovery.
 * @returns local runtime and noninteractive CLI settings shared by Git and GitHub API requests.
 */
export async function teamGitHubHost(ctx: Context, signal: AbortSignal): Promise<GitHubHost> {
  const runtime = ctx.get('subprocess')
  const { LocalSubprocessRuntime } = await import('@ocean/ocean-subprocess-local')
  if (!(runtime instanceof LocalSubprocessRuntime)) throw new TeamError('GitHub actions require a local Host', 'TEAM_GITHUB_LOCAL')
  const home = userInfo().homedir
  const windows = platform() === 'win32'
  const path = (windows ? ['C:\\Program Files\\GitHub CLI', 'C:\\Program Files\\Git\\cmd', 'C:\\Windows\\System32']
    : ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/snap/bin', join(home, '.local/bin')]).join(delimiter)
  const env: NodeJS.ProcessEnv = {
    PATH: path, HOME: home, GH_CONFIG_DIR: join(home, windows ? 'AppData/Roaming/GitHub CLI' : '.config/gh'),
    GH_HOST: 'github.com', GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1', GH_NO_EXTENSION_UPDATE_NOTIFIER: '1',
    GH_REPO: undefined, GH_DEBUG: undefined, GH_TOKEN: undefined, GITHUB_TOKEN: undefined, GH_FORCE_TTY: undefined,
    GH_PAGER: '', PAGER: '', NO_COLOR: '1', LD_PRELOAD: undefined, DYLD_INSERT_LIBRARIES: undefined,
    BASH_ENV: undefined, ENV: undefined, CDPATH: undefined,
  }
  for (const key of Object.keys(process.env)) if (/^GIT_/iu.test(key)) env[key] = undefined
  const executable = await trustedTool(runtime, 'gh', path, signal)
  return { runtime, executable, home, path, env }
}

function unconfirmed(): TeamError {
  return new TeamError('Git did not confirm publication. Inspect the remote branch before retrying.', 'TEAM_PUBLISH_UNCONFIRMED')
}

async function accessBranch(
  ctx: Context, root: Agent, checkout: TeamCheckout, repository: string, signal: AbortSignal, limits: Limits, publish: boolean,
): Promise<'absent' | 'published'> {
  const { branch, headSha } = checkout
  if (!validTeamBranch(repository, branch, headSha) || checkout.commitPendingSha || checkout.baseSha === headSha) {
    throw new TeamError('select an explicit GitHub repository and confirmed writer commit', 'TEAM_GITHUB_TARGET')
  }
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(limits.timeoutMs)])
  try {
    deadline.throwIfAborted()
    const sandbox = ctx.get('sandbox')
    const policy = ctx.get('sandboxPolicy')?.resolve({ session: root.session })
    const cwd = await ctx.get('workingDirectory')?.ensure(root, deadline)
    if (!sandbox || !policy || policy.mode === 'read-only' || cwd !== checkout.repository || cwd !== policy.workspaceRoot) {
      throw new TeamError('open the original writable project on its local Host', 'TEAM_PUBLISH_ROOT')
    }
    const gitDir = join(cwd, '.git')
    if (await realpath(gitDir) !== gitDir || checkout.path !== join(gitDir, 'ocean-team-' + branch.slice('codex/team-'.length))) {
      throw new TeamError('verify the primary Git directory and the assigned checkout', 'TEAM_PUBLISH_ROOT')
    }
    const { runtime, executable, path, env } = await teamGitHubHost(ctx, deadline)
    const git = await trustedTool(runtime, 'git', path, deadline)
    if ([git, executable].some((file) => {
      const local = relative(cwd, file)
      return !isAbsolute(local) && !local.startsWith('..' + sep)
    })) {
      throw new TeamError('install git and gh outside the project', 'TEAM_GITHUB_LOCAL')
    }
    const ref = 'refs/heads/' + branch
    const url = 'https://github.com/' + repository + '.git'
    const run = async (directory: string, args: string[], network = false): Promise<string> => {
      const command = await sandbox.confine([
        git, '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', 'http.followRedirects=false',
        '-c', 'credential.helper=', '-c', 'credential.helper=!"$TEAM_GITHUB_CLI" auth git-credential', ...args,
      ], { mode: 'read-only', workspaceRoot: cwd, sessionId: root.id }, deadline)
      if (command.enforcement !== 'full') throw new TeamError('Git publication requires full confinement', 'TEAM_PUBLISH_ROOT')
      deadline.throwIfAborted()
      const child = runtime.spawn({
        argv: command.argv, cwd: directory, signal: deadline, graceMs: limits.graceMs,
        env: {
          ...env, TEAM_GITHUB_CLI: executable, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', GIT_CONFIG_NOSYSTEM: '1',
          GIT_CONFIG_GLOBAL: '/dev/null', GIT_ALLOW_PROTOCOL: network ? 'https' : '', GIT_NO_REPLACE_OBJECTS: '1',
          GIT_DIR: directory, GIT_OBJECT_DIRECTORY: join(gitDir, 'objects'), GIT_CONFIG_COUNT: '0',
        },
        stdio: { stdin: 'ignore', stdout: { maxBytes: 8192 }, stderr: { maxBytes: 4096 } },
      })
      const result = await child.done
      const stopped = await child.waitForExit(deadline)
      const output = child.collected.stdout?.readFrom(0)
      deadline.throwIfAborted()
      if (!stopped || result.exitCode !== 0 || !output || output.lossy) throw unconfirmed()
      return output.text.replace(/\r?\n$/u, '')
    }
    const origin = await run(gitDir, ['config', '--local', '--no-includes', '-z', '--get-regexp',
      '^(remote\\.origin\\.(url|pushurl|mirror|receivepack)|include.*\\.path|url\\..*)$'])
    const values = ['https://github.com/', 'git@github.com:'].flatMap(prefix => [repository, repository + '.git']
      .map(name => 'remote.origin.url\n' + prefix + name + '\0'))
    if (!values.some(value => value.toLowerCase() === origin.toLowerCase())) {
      throw new TeamError('verify the sole GitHub origin and remove redirects or alternate push targets', 'TEAM_PUBLISH_ORIGIN')
    }
    if (publish && await run(gitDir, ['rev-parse', '--verify', '--end-of-options', ref + '^{commit}']) !== headSha) {
      throw new TeamError('verify the local writer commit before publishing', 'TEAM_PUBLISH_STALE')
    }
    // A private bare directory borrows only objects. Git cannot load repository URL rewrites, helpers or push options.
    const isolated = await mkdtemp(join(gitDir, 'ocean-publish-'))
    try {
      await mkdir(join(isolated, 'refs'))
      await writeFile(join(isolated, 'HEAD'), headSha + '\n', { flag: 'wx' })
      if (publish) {
        await run(isolated, ['push', '--no-verify', '--no-follow-tags', '--recurse-submodules=no',
          '--force-with-lease=' + ref + ':', '--', url, headSha + ':' + ref], true)
        return 'published'
      }
      const row = await run(isolated, ['ls-remote', '--refs', '--', url, ref], true)
      if (!row) return 'absent'
      if (row === headSha + '\t' + ref) return 'published'
      throw new TeamError('the remote branch differs from the reviewed commit. Do not overwrite it', 'TEAM_PUBLISH_CONFLICT')
    } finally {
      await rm(isolated, { recursive: true, force: true })
    }
  } catch (error) {
    signal.throwIfAborted()
    if (error instanceof TeamError) throw error
    // Transport errors and Git output may contain credentials.
    throw unconfirmed()
  }
}

/**
 * Check the exact destination before publication or after a lost reply.
 * @param ctx - local execution providers.
 * @param root - Lead owning the checkout.
 * @param checkout - confirmed writer branch.
 * @param repository - user-selected owner/repository.
 * @param signal - cancellation during the lookup.
 * @param limits - total deadline and termination grace.
 * @returns absent or published at the selected SHA. A different ref value raises TEAM_PUBLISH_CONFLICT.
 */
export function inspectTeamBranch(
  ctx: Context, root: Agent, checkout: TeamCheckout, repository: string, signal: AbortSignal, limits: Limits,
): Promise<'absent' | 'published'> {
  return accessBranch(ctx, root, checkout, repository, signal, limits, false)
}

/**
 * Create the remote ref only while it is absent. The caller verifies the resulting SHA with inspectTeamBranch.
 * @param ctx - local execution providers.
 * @param root - Lead owning the checkout.
 * @param checkout - confirmed writer branch.
 * @param repository - user-selected owner/repository.
 * @param signal - cancellation during the push.
 * @param limits - total deadline and termination grace.
 * @returns fulfillment after Git reports success.
 */
export async function publishTeamBranch(
  ctx: Context, root: Agent, checkout: TeamCheckout, repository: string, signal: AbortSignal, limits: Limits,
): Promise<void> {
  await accessBranch(ctx, root, checkout, repository, signal, limits, true)
}
