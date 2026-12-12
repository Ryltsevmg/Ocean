/** Provision and launch an Ocean Host over SSH on Linux, Windows with WSL2, or macOS. */

import { randomUUID } from 'node:crypto'
import { gte, valid } from 'semver'
import { macHostScripts } from './remote-macos.ts'
import { LINUX_PROCESS_IDENTITY, REMOTE_SWITCH } from './remote-switch.ts'

/** One command run on the remote machine, with its exit status and captured output. */
export interface RemoteSshRun {
  readonly status: number | null
  readonly stdout: string
  readonly stderr: string
  readonly error?: Error
}

/** Steps a provisioning run reports, in order. */
export type RemoteSshStep = 'inspect' | 'download' | 'verify' | 'extract' | 'serve' | 'pair'

/** Progress of one provisioning run: which step is running, and the failure that ended it. */
export interface RemoteSshProgress {
  /** Step that just started or just finished. */
  readonly step: RemoteSshStep
  /** True when the step finished; false when it started. */
  readonly done: boolean
}

/** A remote machine the app can prepare and start. */
export interface RemoteSshTarget {
  /** OpenSSH destination as typed, such as `bigpc` or `user@host`. */
  readonly host: string
  /** Exact Ocean version to install; the archive must be published for it. */
  readonly version: string
  /** Machine architecture to install, from the remote `uname -m` probe. */
  readonly arch: 'x64' | 'arm64'
}

/** Failures a provisioning run reports without exposing remote output. */
export type RemoteSshErrorCode = 'DESKTOP_SSH_HOST_INVALID' | 'DESKTOP_SSH_UNREACHABLE' | 'DESKTOP_SSH_UNSUPPORTED'
  | 'DESKTOP_SSH_TOOLS_MISSING' | 'DESKTOP_SSH_DOWNLOAD_FAILED' | 'DESKTOP_SSH_CHECKSUM_FAILED'
  | 'DESKTOP_SSH_EXTRACT_FAILED' | 'DESKTOP_SSH_SERVE_FAILED' | 'DESKTOP_SSH_RELEASE_MISSING'
  | 'DESKTOP_SSH_PAIR_FAILED' | 'DESKTOP_SSH_ARCHIVE_OLD'
  | 'DESKTOP_SSH_SWITCH_BUSY' | 'DESKTOP_SSH_SWITCH_MANUAL' | 'DESKTOP_SSH_SWITCH_RECOVERY' | 'DESKTOP_SSH_SWITCH_VERSION'

/** A provisioning failure carrying a classification and the step that produced it. */
export class RemoteSshError extends Error {
  readonly code: RemoteSshErrorCode
  readonly step: RemoteSshStep

  /**
   * @param code - Failure category for localized reporting.
   * @param step - Step that failed.
   * @param message - Secret-free diagnostic for the log.
   * @param options - Optional cause.
   */
  constructor(code: RemoteSshErrorCode, step: RemoteSshStep, message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'RemoteSshError'
    this.code = code
    this.step = step
  }
}

/** Test hook for the executables Desktop runs by name, `ssh` and `tailscale`; production runs the one found on `PATH`. */
export const remoteSsh: {
  run: (command: string, args: readonly string[], signal?: AbortSignal, input?: string) => Promise<RemoteSshRun>
} = {
  async run(command, args, signal, input) {
    const { spawn } = await import('node:child_process')
    return await new Promise<RemoteSshRun>((resolvePromise) => {
      signal?.throwIfAborted()
      const grouped = signal !== undefined && process.platform !== 'win32'
      const child = spawn(command, [...args], { stdio: 'pipe', detached: grouped })
      const stop = (): void => {
        if (grouped && child.pid !== undefined) {
          try { process.kill(-child.pid, 'SIGKILL') }
          catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') child.kill('SIGKILL') }
        } else child.kill('SIGKILL')
      }
      signal?.addEventListener('abort', stop, { once: true })
      let failure: Error | undefined
      child.stdin.on('error', (error) => { failure = error })
      child.stdin.end(input)
      let stdout = ''
      let stderr = ''
      child.stdout.setEncoding('utf8')
      child.stderr.setEncoding('utf8')
      child.stdout.on('data', (chunk: string) => { stdout += chunk })
      child.stderr.on('data', (chunk: string) => { stderr += chunk })
      child.on('error', (error) => { failure = error })
      child.on('close', (status) => {
        signal?.removeEventListener('abort', stop)
        resolvePromise(failure === undefined ? { status, stdout, stderr } : { status: null, stdout, stderr, error: failure })
      })
    })
  },
}

/** OpenSSH destination characters; anything else could smuggle another option or command. */
export const SSH_DESTINATION = /^[A-Za-z0-9][A-Za-z0-9_.@-]*$/u

/** Release archive names and the machine architectures they cover. */
const ARCHITECTURES: Readonly<Record<string, 'x64' | 'arm64'>> = { x86_64: 'x64', amd64: 'x64', aarch64: 'arm64', arm64: 'arm64' }

/** Commands a provisioning run needs on the remote machine, and the probe for each. */
const TOOLS = ['curl', 'wget', 'tar', 'sha256sum', 'flock', 'setsid'] as const

/** Where a prepared Host lives on the remote machine, relative to its home directory. */
const INSTALL_ROOT = '.ocean-server'

/** Base URL of the published release assets. */
const RELEASE_ROOT = 'https://github.com/Ryltsevmg/Ocean/releases/download'

/**
 * Validate an OpenSSH destination before it reaches an argument list.
 * @param host - Destination as typed by the user.
 * @returns The destination, unchanged.
 * @throws {RemoteSshError} When it is empty or carries characters OpenSSH would interpret.
 */
export function parseSshTarget(host: string): string {
  const trimmed = host.trim()
  if (trimmed === '' || trimmed.length > 255 || !SSH_DESTINATION.test(trimmed)) {
    throw new RemoteSshError('DESKTOP_SSH_HOST_INVALID', 'inspect', 'Ocean remote SSH: the destination is not a valid OpenSSH host')
  }
  return trimmed
}

/**
 * Archive name published for one version and architecture.
 * @param version - Exact Ocean version.
 * @param arch - Machine architecture.
 * @returns The release asset name.
 */
export function archiveName(version: string, arch: 'x64' | 'arm64'): string {
  return `ocean-${version}-linux-${arch}${gte(version, '1.1.6') ? '' : '-unsigned'}.tar.gz`
}

function releaseBase(version: string): string {
  return `${RELEASE_ROOT}/${gte(version, '1.1.5') ? 'ocean-v' : 'v'}${version}`
}

/**
 * Release asset URLs for one version and architecture.
 * @param version - Exact Ocean version.
 * @param arch - Machine architecture.
 * @returns The archive URL and the checksum manifest URL beside it.
 */
export function releaseUrls(version: string, arch: 'x64' | 'arm64'): { archive: string; sums: string } {
  const base = releaseBase(version)
  return { archive: `${base}/${archiveName(version, arch)}`, sums: `${base}/SHA256SUMS` }
}

/** HTTPS ports tried when the caller pins none; 443 first, so a machine that serves nothing keeps the familiar address. */
export const SERVE_PORT_CANDIDATES: readonly number[] = [443, 8443, 9443, 10443]

/**
 * Read the HTTPS ports the machine's Tailscale already serves another site on, in
 * the shape the Host reads them: `Web` authorities, and `TCP` entries that are not
 * this Host's own HTTPS publications.
 * @param json - Output of `tailscale serve status --json`.
 * @returns Ports another site occupies; empty when the output cannot be read.
 */
export function servePortsInUse(json: string): Set<number> {
  const ports = new Set<number>()
  let parsed: unknown
  try { parsed = JSON.parse(json.trim() === '' ? '{}' : json) } catch (_error) {
    // Unreadable output says nothing about occupied ports; the Host reports its own refusal.
    return ports
  }
  if (typeof parsed !== 'object' || parsed === null) return ports
  const { Web: web, TCP: tcp } = parsed as { Web?: unknown; TCP?: unknown }
  if (typeof web === 'object' && web !== null) {
    for (const authority of Object.keys(web)) ports.add(portOfAuthority(authority))
  }
  if (typeof tcp === 'object' && tcp !== null) {
    for (const [key, entry] of Object.entries(tcp)) {
      const port = Number(key)
      // An HTTPS entry is this Host's own published port; a raw TCP forward is something else's.
      const https = typeof entry === 'object' && entry !== null && 'HTTPS' in entry && (entry as { HTTPS?: unknown }).HTTPS === true
      if (Number.isInteger(port) && !https) ports.add(port)
    }
  }
  return ports
}

/**
 * @param authority - `Web` key: a host name, with `:port` only when it is not 443.
 * @returns The HTTPS port that authority serves.
 */
function portOfAuthority(authority: string): number {
  const tail = authority.slice(authority.lastIndexOf(':') + 1)
  if (tail === authority) return 443
  const port = Number(tail)
  return Number.isInteger(port) ? port : 443
}

/**
 * Choose the HTTPS port to publish on.
 * @param requested - Port the caller pinned, or undefined to pick a free one.
 * @param inUse - Ports the machine's Tailscale already serves.
 * @returns The pinned port, else the first free candidate, else 443 for the Host to report.
 */
export function chooseServePort(requested: number | undefined, inUse: ReadonlySet<number>): number {
  if (requested !== undefined) return requested
  return SERVE_PORT_CANDIDATES.find(port => !inUse.has(port)) ?? 443
}

/** One provisioning run: the destination, the version, and the hook that reports progress. */
export interface RemoteSshRequest {
  readonly host: string
  readonly version: string
  /** Called when a step starts and again when it finishes. */
  readonly onProgress?: (progress: RemoteSshProgress) => void
  /** Cancels the active SSH child and prevents later steps. A remote switch may have completed before disconnection. */
  readonly signal?: AbortSignal
  /** Test hook: the executable that runs the command, `ssh` by default. */
  readonly command?: string
  /**
   * Tailscale HTTPS port to publish on, pinning it. Without it the provisioner
   * publishes on 443, or on the first free port when the machine already serves
   * that one: the Host refuses to replace another site rather than taking its
   * port.
   */
  readonly servePort?: number
}

/** Result of a completed run: the advertised address and a pairing link for a new device. */
export interface RemoteSshResult {
  readonly address: string
  /** Directory on the remote machine that holds this version, relative to its home. */
  readonly directory: string
  /** One-time `ocean://pair` link the Host minted for this app, with its expiry. */
  readonly link: string
  readonly expiresAt: string
}

/** Read the last nonempty line of a command's standard output. */
function lastLine(text: string): string {
  return text.trim().split(/\r?\n/u).filter(line => line !== '').at(-1) ?? ''
}

/** Refuse a step whose command did not succeed. */
function requireSuccess(run: RemoteSshRun, code: RemoteSshErrorCode, step: RemoteSshStep, what: string): void {
  if (run.error !== undefined || run.status !== 0) {
    throw new RemoteSshError(code, step, `Ocean remote SSH: ${what} failed with status ${String(run.status)}`, {
      ...run.error === undefined ? {} : { cause: run.error },
    })
  }
}

/**
 * Prepare and start a Host on a remote machine. Each step receives a POSIX shell
 * script over SSH; the run stops at the first failure and reports which step
 * produced it, so the dialog can name the stage instead of a raw status.
 * @param request - destination, version, progress hook, cancellation, and test command.
 * @returns The advertised HTTPS address and the install directory.
 * @throws {RemoteSshError} When the destination is invalid, the machine is not a
 *   supported target, a required tool is missing, or a step fails.
 */
export async function provisionRemoteHost(request: RemoteSshRequest): Promise<RemoteSshResult> {
  const host = parseSshTarget(request.host)
  if (!/^[0-9]+\.[0-9]+\.[0-9]+(?:[-+][0-9A-Za-z.-]+)*$/u.test(request.version) || valid(request.version) === null) {
    throw new RemoteSshError('DESKTOP_SSH_UNSUPPORTED', 'inspect', 'Ocean remote SSH: invalid release version')
  }
  if (request.servePort !== undefined && (!Number.isInteger(request.servePort) || request.servePort < 1 || request.servePort > 65535)) {
    throw new RemoteSshError('DESKTOP_SSH_UNSUPPORTED', 'inspect', 'Ocean remote SSH: invalid HTTPS port')
  }
  const command = request.command ?? 'ssh'
  const args = ['-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-T', '--', host]
  let wsl = false
  // Stdin preserves quoted scripts across OpenSSH shells, including cmd.exe's command-line length limit.
  const execute = (script: string, signal?: AbortSignal): Promise<RemoteSshRun> => {
    const shell = wsl ? 'wsl.exe --exec /bin/sh -s' : '/bin/sh -s'
    const guard = wsl ? `case "$(uname -r)" in *microsoft-standard-WSL2*) ;; *) exit 1;; esac
test "$(id -u)" -ne 0 && cd "$HOME" || exit 1
` : ''
    // Parse the entire command before acting. A truncated SSH stream must not execute a partial switch.
    return remoteSsh.run(command, [...args, shell], signal, guard + '{\n' + script + '\n} </dev/null\n')
  }
  const run = async (step: RemoteSshStep, script: string, report = true): Promise<RemoteSshRun> => {
    if (report) request.onProgress?.({ step, done: false })
    request.signal?.throwIfAborted()
    const result = await execute(script, request.signal)
    request.signal?.throwIfAborted()
    return result
  }

  const readyAddress = (started: RemoteSshRun): string => {
    const address = lastLine(started.stdout).replace(/^ocean serve:\s*/u, '').trim()
    if (!address.startsWith('https://')) {
      throw new RemoteSshError('DESKTOP_SSH_SERVE_FAILED', 'serve', 'Ocean remote SSH: missing HTTPS address')
    }
    request.onProgress?.({ step: 'serve', done: true })
    return address
  }
  const finishPairing = (paired: RemoteSshRun, address: string, directory: string): RemoteSshResult => {
    if (paired.error !== undefined || paired.status !== 0) {
      throw new RemoteSshError('DESKTOP_SSH_PAIR_FAILED', 'pair', 'Ocean remote SSH: the Host did not mint a pairing link')
    }
    let issued: { link?: unknown; expiresAt?: unknown } | null
    try {
      issued = JSON.parse(lastLine(paired.stdout)) as typeof issued
    } catch (cause) {
      throw new RemoteSshError('DESKTOP_SSH_PAIR_FAILED', 'pair', 'Ocean remote SSH: the pairing reply is not JSON', { cause })
    }
    if (issued === null || typeof issued.link !== 'string' || typeof issued.expiresAt !== 'string') {
      throw new RemoteSshError('DESKTOP_SSH_PAIR_FAILED', 'pair', 'Ocean remote SSH: the pairing reply has no link')
    }
    request.onProgress?.({ step: 'pair', done: true })
    return { address, directory, link: issued.link, expiresAt: issued.expiresAt }
  }

  // Discover the platform, tools and managed release in one SSH round trip.
  const directory = `${INSTALL_ROOT}/${request.version}`
  const probe = `uname -s; uname -m
for tool in curl wget tar sha256sum flock setsid; do command -v "$tool" || echo "missing:$tool"; done
root="$HOME/${INSTALL_ROOT}"
if test "$(uname -s)" = Linux && test -S "$root/run/admin.sock" &&
   test -f "$root/run/owner" && test -f "$root/run/active-release" &&
   test "$(cat "$root/run/active-release")" = "$HOME/${directory}" &&
   read -r pid birth port < "$root/run/owner" && test -d "/proc/$pid" &&
   { test -z "${request.servePort ?? ''}" || test "$port" = "${request.servePort ?? ''}"; }; then
  echo active-release
fi`
  let inspected = await run('inspect', probe)
  if (inspected.status === 1 || inspected.status === 127 || inspected.status === 9009) {
    wsl = true
    inspected = await run('inspect', probe, false)
  }
  requireSuccess(inspected, 'DESKTOP_SSH_UNREACHABLE', 'inspect', 'connecting to the remote machine')
  const lines = inspected.stdout.trim().split(/\r?\n/u).map(line => line.trim())
  /* v8 ignore next -- split always yields a first element, so this arm cannot run. */
  const operatingSystem = lines[0] ?? ''
  if (operatingSystem === 'Darwin' && lines[1] === 'arm64') {
    const scripts = macHostScripts(request.version, releaseBase(request.version))
    const local = await run('inspect', scripts.inspect, false)
    requireSuccess(local, 'DESKTOP_SSH_TOOLS_MISSING', 'inspect', 'checking macOS tools')
    const action = lastLine(local.stdout)
    if (action !== 'installed' && action !== 'download') {
      throw new RemoteSshError('DESKTOP_SSH_UNSUPPORTED', 'inspect', 'Ocean remote SSH: invalid bundle status')
    }
    request.onProgress?.({ step: 'inspect', done: true })
    if (action === 'download') {
      try {
        const download = await run('download', scripts.download)
        const missing = /404|not found/iu.test(download.stderr)
        requireSuccess(download, missing ? 'DESKTOP_SSH_RELEASE_MISSING' : 'DESKTOP_SSH_DOWNLOAD_FAILED', 'download', 'downloading Ocean')
        request.onProgress?.({ step: 'download', done: true })
        requireSuccess(await run('verify', scripts.verify), 'DESKTOP_SSH_CHECKSUM_FAILED', 'verify', 'checking the ZIP')
        request.onProgress?.({ step: 'verify', done: true })
        requireSuccess(await run('extract', scripts.extract), 'DESKTOP_SSH_EXTRACT_FAILED', 'extract', 'installing Ocean')
        request.onProgress?.({ step: 'extract', done: true })
      } finally {
        const cleaning = execute(scripts.cleanup, AbortSignal.timeout(2_000)).catch(() => undefined)
        if (!request.signal?.aborted) await cleaning
      }
    }
    const status = await run('serve', scripts.status)
    requireSuccess(status, 'DESKTOP_SSH_SERVE_FAILED', 'serve', 'checking Ocean and Tailscale')
    const port = chooseServePort(request.servePort, servePortsInUse(status.stdout))
    const started = await run('serve', scripts.start(port), false)
    requireSuccess(started, started.status === 41 ? 'DESKTOP_SSH_SWITCH_MANUAL' : 'DESKTOP_SSH_SERVE_FAILED', 'serve', 'starting Ocean')
    const address = readyAddress(started)
    return finishPairing(await run('pair', scripts.pair), address, scripts.directory)
  }
  if (operatingSystem !== 'Linux') {
    throw new RemoteSshError('DESKTOP_SSH_UNSUPPORTED', 'inspect', 'Ocean remote SSH: unsupported OS or architecture')
  }
  const arch = ARCHITECTURES[lines[1] ?? '']
  if (arch === undefined) {
    throw new RemoteSshError('DESKTOP_SSH_UNSUPPORTED', 'inspect', `Ocean remote SSH: the remote architecture ${JSON.stringify(lines[1] ?? '')} has no published archive`)
  }
  const missing = TOOLS.filter(tool => lines.includes(`missing:${tool}`))
  if (lines.includes('active-release') && !missing.includes('flock')) {
    request.onProgress?.({ step: 'inspect', done: true })
    const owner = `set -eu
root="$HOME/${INSTALL_ROOT}"
target="$HOME/${directory}"
socket="$root/run/admin.sock"
for path in "$root" "$root/run" "$target" "$socket" "$root/run/provision.lock"; do test ! -L "$path" || exit 41; done
exec 9>>"$root/run/provision.lock"
flock -n 9 || exit 40
test ! -e "$root/run/pending-switch" || exit 42
test "$(cat "$root/run/active-release")" = "$target" || exit 41
read -r pid expected port < "$root/run/owner"
case "$pid" in ''|*[!0-9]*|0|1) exit 41;; esac
test "$(cat "$root/serve.pid")" = "$pid" || exit 41
test "$(readlink "/proc/$pid/exe")" = "$target/resources/runtime/primary-runtime/dependencies/node/bin/node" || exit 41
${LINUX_PROCESS_IDENTITY}
test "$(birth "$pid")" = "$expected" && owns_socket "$pid" || exit 41
cli="$target/resources/runtime/cli/bin/ocean"
`
    const running = await run('serve', owner + `"$cli" remote-device --socket "$socket" list >/dev/null
awk '$1 == "ocean" && $2 == "serve:" {address=$3} END { print address }' "$root/serve.log"`)
    requireSuccess(running, running.status === 40 ? 'DESKTOP_SSH_SWITCH_BUSY'
      : running.status === 42 ? 'DESKTOP_SSH_SWITCH_RECOVERY' : 'DESKTOP_SSH_SWITCH_MANUAL', 'serve', 'checking the active Host')
    const address = readyAddress(running)
    return finishPairing(await run('pair', owner + '"$cli" remote-device --socket "$socket" pair desktop --ttl 600'), address, directory)
  }
  if (missing.length !== 0) {
    // A downloader is interchangeable, so only the absence of both is fatal.
    const fatal = missing.filter(tool => tool !== 'curl' && tool !== 'wget')
    if (fatal.length > 0 || missing.length === 2) {
      throw new RemoteSshError('DESKTOP_SSH_TOOLS_MISSING', 'inspect', `Ocean remote SSH: the remote machine lacks ${missing.join(', ')}`)
    }
  }
  request.onProgress?.({ step: 'inspect', done: true })

  const urls = releaseUrls(request.version, arch)
  const roots = `set -eu\numask 077\nroot="$HOME/${INSTALL_ROOT}"\nstage="$root/.prepare-${randomUUID()}"\ntarget="$HOME/${directory}"\ntest ! -L "$root" && test ! -L "$root/run" && test ! -L "$target" || exit 1`
  const staged = `${roots}\nexec 8>"$stage/operation.lock"\nflock -n 8`
  try {
    const downloader = missing.includes('curl')
      ? `wget -q -O "$archive" ${JSON.stringify(urls.archive)}`
      : `curl -fsSL -o "$archive" ${JSON.stringify(urls.archive)}`
    const fetch = await run('download', [
      roots,
      'mkdir -p "$root" && mkdir "$stage"',
      'exec 8>"$stage/operation.lock" && flock -n 8',
      'archive="$stage/download.tar.gz"',
      'sums="$stage/SHA256SUMS"',
      downloader,
      missing.includes('curl') ? `wget -q -O "$sums" ${JSON.stringify(urls.sums)}` : `curl -fsSL -o "$sums" ${JSON.stringify(urls.sums)}`,
    ].join('\n'))
    if (fetch.error !== undefined || fetch.status !== 0) {
      // A missing release asset is the common cause, so it is reported apart from a network failure.
      const missingRelease = /404|not found|ERROR 404/iu.test(fetch.stderr)
      throw new RemoteSshError(missingRelease ? 'DESKTOP_SSH_RELEASE_MISSING' : 'DESKTOP_SSH_DOWNLOAD_FAILED', 'download',
        `Ocean remote SSH: downloading ${archiveName(request.version, arch)} failed with status ${String(fetch.status)}`)
    }
    request.onProgress?.({ step: 'download', done: true })

    const verified = await run('verify', [
      staged,
      'cd "$stage"',
      `expected=$(grep ${JSON.stringify(` ${archiveName(request.version, arch)}`)} SHA256SUMS | cut -d" " -f1)`,
      'test -n "$expected"',
      'actual=$(sha256sum download.tar.gz | cut -d" " -f1)',
      'test "$expected" = "$actual"',
    ].join('\n'))
    requireSuccess(verified, 'DESKTOP_SSH_CHECKSUM_FAILED', 'verify', 'verifying the downloaded archive')
    request.onProgress?.({ step: 'verify', done: true })

    const extracted = await run('extract', [
      staged,
      'mkdir "$stage/runtime"',
      'tar -xzf "$stage/download.tar.gz" -C "$stage/runtime" --strip-components=1',
      'test -x "$stage/runtime/resources/runtime/cli/bin/ocean"',
    ].join('\n'))
    requireSuccess(extracted, 'DESKTOP_SSH_EXTRACT_FAILED', 'extract', 'unpacking the archive')

    // A published archive older than this app lacks the flags used below; naming that is more useful
    // than an unknown-option line from the Host's log.
    // Part of the extraction step: it reads what the archive can do, so it reports no step of its own.
    const capabilities = await run('extract', `${staged}\n"$stage/runtime/resources/runtime/cli/bin/ocean" serve --help`, false)
    requireSuccess(capabilities, 'DESKTOP_SSH_EXTRACT_FAILED', 'extract', 'reading the archive\'s serve options')
    if (!capabilities.stdout.includes('--tailscale-serve')) {
      throw new RemoteSshError('DESKTOP_SSH_ARCHIVE_OLD', 'extract',
        `Ocean remote SSH: the ${request.version} archive predates --tailscale-serve`)
    }
    request.onProgress?.({ step: 'extract', done: true })

    // The Host is started detached from this connection: a dropped SSH session must not stop it.
    // `tailscale serve` needs root unless the account is an operator, and a node that already serves a
    // path allows only root to change that configuration, so the mapping goes through a wrapper that
    // falls back to passwordless sudo. The administrator socket directory must be private to this user.
    const prepared = await run('serve', [
      staged,
      'mkdir -p "$root/run"',
      'chmod 700 "$root" "$root/run"',
      'wrapper="$root/run/tailscale-ocean"',
      'printf "%s\\n" "#!/bin/sh" "if tailscale \\"\\$@\\" 2>/dev/null; then exit 0; fi"'
        + ' "exec sudo -n /usr/bin/tailscale \\"\\$@\\"" > "$stage/wrapper"',
      'chmod 700 "$stage/wrapper" && mv -f "$stage/wrapper" "$wrapper"',
    ].join('\n'))
    requireSuccess(prepared, 'DESKTOP_SSH_SERVE_FAILED', 'serve', 'preparing the Tailscale command')

    // Another site may already hold 443; the Host refuses to replace it, so the port is chosen here.
    const status = await run('serve', [staged,
      'for installed in "$root"/*; do test ! -x "$installed/resources/runtime/cli/bin/ocean" || printf "ocean-release %s\\n" "${installed##*/}"; done',
      '"$root/run/tailscale-ocean" serve status --json',
    ].join('\n'), false)
    const lines = status.stdout.split(/\r?\n/u)
    const releases = lines.filter(line => line.startsWith('ocean-release ')).map(line => line.slice('ocean-release '.length))
    const eligible = releases.filter(version => /^[0-9][0-9A-Za-z.+-]*$/u.test(version)
      && valid(version) !== null && gte(request.version, version))
    const httpsPort = chooseServePort(request.servePort, servePortsInUse(lines.filter(line => !line.startsWith('ocean-release ')).join('\n')))

    const started = await run('serve', [staged, `port=${String(httpsPort)}`,
      `eligible=" ${[request.version, ...eligible].join(' ')} "`, `pinned=${request.servePort === undefined ? '' : 'yes'}`, REMOTE_SWITCH].join('\n'), false)
    if (started.error !== undefined || started.status !== 0) {
      // The Host's own last lines say why, and the wrapper keeps them free of credentials.
      const diagnostic = lastLine(started.stderr)
      const switchError: Readonly<Record<number, RemoteSshErrorCode>> = {
        40: 'DESKTOP_SSH_SWITCH_BUSY', 41: 'DESKTOP_SSH_SWITCH_MANUAL', 42: 'DESKTOP_SSH_SWITCH_RECOVERY', 43: 'DESKTOP_SSH_SWITCH_VERSION',
      }
      const code = switchError[started.status ?? -1] ?? 'DESKTOP_SSH_SERVE_FAILED'
      throw new RemoteSshError(code, 'serve',
        `Ocean remote SSH: the Host did not report a ready address${diagnostic === '' ? '' : `: ${diagnostic}`}`)
    }
    const address = readyAddress(started)

    // A new device is minted here rather than typed: the Host's own administrator socket is local to it,
    // so SSH is the only way to ask without a token that does not exist yet.
    const paired = await run('pair', [
      staged,
      'exec 9>"$root/run/provision.lock" && flock -n 9',
      'test "$(cat "$root/run/active-release")" = "$target"',
      'test "$(cat "$root/run/owner")" = "$(cat "$stage/served-owner")"',
      LINUX_PROCESS_IDENTITY, 'read -r pid expected port < "$stage/served-owner"', 'socket="$root/run/admin.sock"',
      'test "$(birth "$pid")" = "$expected" && owns_socket "$pid" || exit 1',
      '"$target/resources/runtime/cli/bin/ocean" remote-device --socket "$root/run/admin.sock" pair desktop --ttl 600',
    ].join('\n'))
    return finishPairing(paired, address, directory)
  } finally {
    // A disconnected switch keeps its own lock and recovery files until its outcome is known.
    const cleanup = `${roots}\ntest -d "$stage" || exit 0\nexec 8>"$stage/operation.lock"\nflock -n 8 || exit 0\ntest ! -e "$stage/recover" || exit 0\nrm -rf "$stage"`
    const cleaning = execute(cleanup, AbortSignal.timeout(2_000)).catch(() => undefined)
    if (!request.signal?.aborted) await cleaning
  }
}
