/**
 * Build the official `ocean serve` image from the npm package, then wait until the started
 * container prints its listener URL and answers an HTTP request on it.
 */
import { execFile, spawn } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import type { Readable } from 'node:stream'
import { dirname, join, resolve } from 'node:path'
import { parseArgs, promisify } from 'node:util'
import { randomUUID } from 'node:crypto'
import { isIP } from 'node:net'

const run = promisify(execFile)
const root = resolve(import.meta.dirname, '..')

/** Budget of one Docker command other than the image build. */
const DOCKER_TIMEOUT_MS = 300_000
/** The image build downloads the CLI and its dependency tree from an npm registry. */
const BUILD_TIMEOUT_MS = 900_000
/** Startup budget inside the container, including first-boot profile creation. */
const READY_TIMEOUT_MS = 60_000
/** Budget of the HTTP request made from inside the container. */
const PROBE_TIMEOUT_MS = 15_000
/** Log tail retained for readiness detection and diagnostics. */
const LOG_TAIL = 8192
/** Characters of a failed command's stderr kept in the thrown error. */
const STDERR_TAIL = 4000
/** The image ID `docker image inspect --format '{{.Id}}'` reports. */
const IMAGE_ID = /^sha256:[a-f0-9]{64}$/u

const OPTIONS = {
  tag: { type: 'string', description: 'after the smoke passes, tag the tested image with this name in the local daemon (release mode)' },
  'id-file': { type: 'string', description: 'after the smoke passes, create this file with the tested image ID and keep the image (release mode)' },
} as const

/** Parsed smoke options: either release-mode option keeps the tested image; they are alternatives. */
export interface SmokeOptions {
  readonly tag: string | undefined
  readonly idFile: string | undefined
}

/**
 * Parse the smoke's options. `--tag` and `--id-file` serve different consumers and are not
 * combined: two independent side effects could otherwise land in an inconsistent state when the
 * second one fails. The ID file must not exist: it is created exclusively, never overwritten, so a
 * stale ID from an earlier run cannot be mistaken for this run's result.
 * @param argv - Command-line arguments.
 * @returns The optional tag to apply or the file to create with the tested image ID.
 */
export function parseOptions(argv: string[]): SmokeOptions {
  const { values } = parseArgs({ args: argv, options: OPTIONS })
  const tag = values.tag
  const idFile = values['id-file']
  if (tag !== undefined && idFile !== undefined) throw new Error('--tag and --id-file are alternatives: pass one, the ID file records the tested image for a later docker save, the tag names it in the local daemon')
  return { tag, idFile }
}

/**
 * How an unreachable Docker ends the run: a skip message for a disposable local smoke, a failure
 * in release mode, where a later `docker save` would otherwise keep nothing or a stale image.
 * @param error - The failed Docker probe.
 * @param release - Whether an image must be left behind.
 * @returns The error to throw, or the line to print before returning.
 */
export function dockerUnavailable(error: unknown, release: boolean): Error | string {
  const reason = `Docker is unavailable: ${failureText(error)}`
  return release
    ? new Error(`verify-docker-image: ${reason}; no tested image can be produced, so nothing may be saved`)
    : `verify-docker-image: skipped, ${reason}`
}

/**
 * The `ocean serve:` startup line carrying the listener URL. Other lines with the same
 * prefix report a startup failure, and an unterminated line may still be growing, so only
 * a newline-terminated URL with an authority counts.
 */
const READY_LINE = /^ocean serve: (?<url>https?:\/\/[^\s/]+\S*)\n/mu

/**
 * The readiness URL in a log tail.
 * @param text - Log tail.
 * @returns The listener URL, or undefined while the line is absent, unterminated, or not a valid URL.
 */
export function readinessUrl(text: string): URL | undefined {
  const raw = READY_LINE.exec(text)?.groups?.url
  if (raw === undefined) return undefined
  try { return new URL(raw) }
  catch {
    // A malformed URL is a startup failure, not readiness.
    return undefined
  }
}

/** A followed container log: its streams, its settlement, and the way to stop following it. */
export interface LogSource {
  readonly stdout: Readable
  readonly stderr: Readable
  /** Settles once the log process has exited or been killed. */
  readonly closed: Promise<void>
  /** Stops following the log and settles {@link closed}. */
  stop(): Promise<void>
}

/**
 * Resolve the readiness URL from a followed log. Rejects with the log tail when the log ends
 * first or the budget elapses; the follower is stopped before returning.
 * @param source - The followed log.
 * @param timeoutMs - Readiness budget.
 * @returns The listener URL.
 */
export async function readinessFromLog(source: LogSource, timeoutMs: number): Promise<URL> {
  let text = ''
  const ready = Promise.withResolvers<URL>()
  const read = (chunk: Buffer): void => {
    text = (text + chunk.toString()).slice(-LOG_TAIL)
    const url = readinessUrl(text)
    if (url !== undefined) ready.resolve(url)
  }
  source.stdout.on('data', read); source.stderr.on('data', read)
  const deadline = setTimeout(() => { ready.reject(new Error(`ocean readiness timed out after ${timeoutMs} ms:\n${text}`)) }, timeoutMs)
  const ended = source.closed.then(() => { ready.reject(new Error(`ocean exited before readiness:\n${text}`)) })
  try { return await ready.promise }
  finally {
    clearTimeout(deadline)
    await source.stop()
    await ended
  }
}

/**
 * Validate `NPM_REGISTRY` as a registry base URL: http on loopback or https anywhere, without
 * credentials, query, or fragment. Build arguments are recorded in the image history, the image
 * build runs `npm install` unauthenticated, and a rejected value is never echoed.
 * @param raw - Environment value.
 * @returns The registry URL, or undefined when the variable is unset or blank.
 */
export function registryArgument(raw: string | undefined): string | undefined {
  const value = raw?.trim()
  if (value === undefined || value === '') return undefined
  let url: URL
  try { url = new URL(value) }
  catch { throw new Error('NPM_REGISTRY must be a registry base URL: http on loopback or https, without credentials, query, or fragment') }
  const loopback = url.hostname === 'localhost' || url.hostname === '[::1]'
    || (url.hostname.startsWith('127.') && isIP(url.hostname) === 4)
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) throw new Error('NPM_REGISTRY must use https; plain http is accepted only for a loopback registry')
  if (url.username !== '' || url.password !== '') throw new Error('NPM_REGISTRY must not carry credentials; the image build runs npm install unauthenticated')
  if (url.search !== '' || url.hash !== '') throw new Error('NPM_REGISTRY must be a base URL without a query or fragment; build arguments are recorded in the image history')
  return value
}

/**
 * The `docker build` argument vector for the image: the only path a registry reaches the daemon
 * through, so it validates the raw variable itself instead of trusting an earlier check.
 * @param version - Published `@ocean/ocean` version to install.
 * @param rawRegistry - Raw `NPM_REGISTRY` value.
 * @param tag - Image tag.
 * @returns The argument vector and the validated registry it carries.
 */
export function dockerBuildArgs(
  version: string, rawRegistry: string | undefined, tag: string,
): { args: string[]; registry: string | undefined } {
  const registry = registryArgument(rawRegistry)
  return {
    registry,
    args: ['build', '--build-arg', `OCEAN_VERSION=${version}`, ...registry === undefined ? [] : ['--build-arg', `NPM_REGISTRY=${registry}`],
      '--tag', tag, join(root, 'apps/cli')],
  }
}

/** The command's stderr tail, or its error message when it did not start or wrote nothing. */
export function failureText(error: unknown): string {
  if (!(error instanceof Error)) return String(error)
  const stderr = 'stderr' in error && typeof error.stderr === 'string' ? error.stderr.trim() : ''
  const detail = stderr === '' ? error.message : stderr.slice(-STDERR_TAIL)
  return 'killed' in error && error.killed === true ? `${detail}\n(command killed: timeout or signal)` : detail
}

async function docker(args: string[], timeoutMs: number = DOCKER_TIMEOUT_MS): Promise<string> {
  return (await run('docker', args, { timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 })).stdout.trim()
}

/** Follow a container's log with `docker logs`; stopping kills the follower. */
function followLogs(container: string): LogSource {
  const logs = spawn('docker', ['logs', '--follow', container], { stdio: ['ignore', 'pipe', 'pipe'] })
  const closed = new Promise<void>((resolve) => { logs.once('close', () => { resolve() }); logs.once('error', () => { resolve() }) })
  return {
    stdout: logs.stdout, stderr: logs.stderr, closed,
    stop: async () => { logs.kill('SIGTERM'); await closed },
  }
}

/**
 * Remove the tag this run created. Only that tag is this run's property: the image ID may also be
 * referenced by a pre-existing tag with the same content, so the image is never removed by ID.
 * @param buildTag - The unique tag the build produced.
 */
async function removeBuildTag(buildTag: string): Promise<void> {
  try { await docker(['image', 'rm', buildTag]) }
  catch (error) { console.error(`verify-docker-image: could not remove ${buildTag}: ${failureText(error)}`) }
}

/**
 * The in-container HTTP availability probe: fetch the advertised URL on loopback and accept only
 * an Ocean answer, the index (200) or the device sign-in fence (401); both carry the product
 * name. A 401 proves the listener answers, not that a device can authenticate; the device flow is
 * not exercised here.
 */
const PROBE_SCRIPT = [
  `const response = await fetch(process.argv[1], { redirect: 'manual', signal: AbortSignal.timeout(${PROBE_TIMEOUT_MS}) });`,
  'const body = await response.text();',
  'console.log(`HTTP ${response.status} ${response.headers.get(\'content-type\') ?? \'\'}`);',
  'process.exit((response.status === 200 || response.status === 401) && body.includes("Ocean") ? 0 : 1);',
].join('\n')

/**
 * Build `apps/cli/Dockerfile` for the checkout's version, start one container with the image's
 * defaults, and wait until it prints its listener URL and answers on it. The registry variable is
 * validated before anything touches Docker. Without Docker a disposable run skips, while release
 * mode (`--tag` or `--id-file`) fails so that nothing stale can be saved.
 *
 * Identity: the build uses a unique tag; its image ID is fixed right after the build and the
 * container runs by that ID and is checked against it. Once the smoke passes the container is
 * removed first; only then is the image retained: `--id-file` creates its file exclusively with
 * that ID (never overwriting), or `--tag` applies the given name after a best-effort existence
 * check, which another Docker writer could still race, so no absolute no-overwrite is promised.
 * Cleanup removes only the unique tag this run created, never an image by ID and never a
 * pre-existing tag.
 * @param argv - `--id-file <path>` records the tested image ID in a new file, or `--tag <name>` names it.
 */
export async function verifyDockerImage(argv: string[]): Promise<void> {
  const { tag: releaseTag, idFile } = parseOptions(argv)
  const release = releaseTag !== undefined || idFile !== undefined
  const { version } = JSON.parse(await readFile(join(root, 'package.json'), 'utf8')) as { version: string }
  const buildTag = `ocean-smoke:${randomUUID()}`
  const build = dockerBuildArgs(version, process.env.NPM_REGISTRY, buildTag)
  try { await docker(['version', '--format', '{{.Server.Version}}']) }
  catch (error) {
    const outcome = dockerUnavailable(error, release)
    if (typeof outcome === 'string') { console.log(outcome); return }
    throw outcome
  }
  const container = `ocean-smoke-${randomUUID()}`
  let imageBuilt = false
  let buildTagRemoved = false
  let retained = false
  let builtId: string | undefined
  let started = false
  try {
    try { await docker(build.args, BUILD_TIMEOUT_MS) }
    catch (error) {
      throw new Error(`docker build failed for @ocean/ocean@${version} from ${build.registry ?? 'the public npm registry'};`
        + ' the registry must serve that version to an unauthenticated npm install:\n' + failureText(error), { cause: error })
    }
    imageBuilt = true
    builtId = await docker(['image', 'inspect', buildTag, '--format', '{{.Id}}'])
    if (!IMAGE_ID.test(builtId)) throw new Error(`docker image inspect ${buildTag} returned no image ID: ${builtId}`)
    await docker(['run', '--detach', '--name', container, '--env', 'OCEAN_TELEMETRY_DISABLED=1', builtId, 'serve', '--host', '127.0.0.1', '--port', '0'])
    started = true
    const running = await docker(['inspect', container, '--format', '{{.Image}}'])
    if (running !== builtId) throw new Error(`container ${container} runs image ${running}, not the built ${builtId}`)
    const url = await readinessFromLog(followLogs(container), READY_TIMEOUT_MS)
    const user = await docker(['exec', container, 'id', '-u'])
    if (user === '0') throw new Error('ocean serve runs as root; the image must switch to its non-root user')
    let answer: string
    try { answer = await docker(['exec', container, 'node', '-e', PROBE_SCRIPT, url.href]) }
    catch (error) {
      throw new Error(`ocean serve did not answer at ${url.href} from inside the container:\n${failureText(error)}`, { cause: error })
    }
    // The smoke is complete: remove the container before any release side effect, so a cleanup
    // failure leaves no tag or ID file behind.
    await docker(['rm', '--force', '--volumes', container])
    started = false
    if (releaseTag !== undefined) {
      const existing = await docker(['image', 'ls', '--quiet', releaseTag])
      if (existing !== '') throw new Error(`tag ${releaseTag} already exists (${existing}); remove it or choose another --tag, this run does not replace it`)
      await docker(['tag', builtId, releaseTag])
      // The release name now carries the tested image; a lingering unique tag is only cosmetic.
      buildTagRemoved = true
      await removeBuildTag(buildTag)
    }
    if (idFile !== undefined) {
      await mkdir(dirname(idFile), { recursive: true })
      await writeFile(idFile, `${builtId}\n`, { flag: 'wx' }).catch((error: unknown) => {
        if (error instanceof Error && 'code' in error && error.code === 'EEXIST') {
          throw new Error(`--id-file ${idFile} already exists; this run does not overwrite it`, { cause: error })
        }
        throw error
      })
    }
    retained = release
    console.log(`verify-docker-image: ${releaseTag ?? buildTag} (${builtId}) ready as uid ${user}: ${answer} at ${url.href} (device authentication not exercised)`)
  } catch (error) {
    if (!started) throw error
    throw new Error(`${error instanceof Error ? error.message : String(error)}\nocean container diagnostics:\n${await containerLog(container)}`, { cause: error })
  } finally {
    try { if (started) await docker(['rm', '--force', '--volumes', container]) }
    finally { if (imageBuilt && !buildTagRemoved && !retained) await removeBuildTag(buildTag) }
  }
}

/** The container's log for diagnostics; a failed read reports itself instead of replacing the original error. */
async function containerLog(container: string): Promise<string> {
  try {
    const logs = await run('docker', ['logs', container], { timeout: DOCKER_TIMEOUT_MS, maxBuffer: 1024 * 1024 })
    return `${logs.stdout}\n${logs.stderr}`.trim()
  } catch (error) { return `(docker logs failed: ${failureText(error)})` }
}

if (import.meta.main) await verifyDockerImage(process.argv.slice(2))
