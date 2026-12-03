/** Readiness oracle, log follower, registry argument, and image-ID handling of the smoke, without real Docker. */
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join, resolve } from 'node:path'
import { PassThrough } from 'node:stream'
import yaml from 'js-yaml'
import { describe, expect, it } from 'vitest'
import { dockerBuildArgs, dockerUnavailable, parseOptions, readinessFromLog, readinessUrl, registryArgument } from './verify-docker-image.ts'

const root = resolve(import.meta.dirname, '..')

const READY = 'ocean serve: http://127.0.0.1:3080/\n'
const FAILURE = 'ocean serve: use TLS for a non-loopback listener or bind to loopback behind an HTTPS proxy\n'

/** A followed log over in-memory streams; `exit` settles it the way a container exit does. */
function fakeLog() {
  const stdout = new PassThrough()
  const stderr = new PassThrough()
  const closed = Promise.withResolvers<undefined>()
  return {
    stdout, stderr, closed: closed.promise,
    exit: (): void => { closed.resolve(undefined) },
    stop: async (): Promise<void> => { stdout.end(); stderr.end(); closed.resolve(undefined) },
  }
}

describe('readiness oracle', () => {
  it('accepts only a newline-terminated listener URL', () => {
    expect(readinessUrl(READY)?.href).toBe('http://127.0.0.1:3080/')
    expect(readinessUrl(`booting\n${READY}listening\n`)?.href).toBe('http://127.0.0.1:3080/')
    expect(readinessUrl('ocean serve: https://[::1]:8443/\n')?.href).toBe('https://[::1]:8443/')
  })

  it('rejects same-prefix failures, unterminated lines, malformed URLs, and other profiles', () => {
    expect(readinessUrl(FAILURE)).toBeUndefined()
    expect(readinessUrl('ocean serve: http://127.0.0.1:30')).toBeUndefined()
    expect(readinessUrl('ocean serve: http:///x\n')).toBeUndefined()
    expect(readinessUrl('ocean serve: http://127.0.0.1:99999/\n')).toBeUndefined()
    expect(readinessUrl('ocean web: http://127.0.0.1:3080/\n')).toBeUndefined()
  })
})

describe('log follower', () => {
  it('resolves when the readiness line arrives split across chunks on either stream', async () => {
    for (const stream of ['stdout', 'stderr'] as const) {
      const log = fakeLog()
      const pending = readinessFromLog(log, 1_000)
      log[stream].write('ocean ser')
      log[stream].write('ve: http://127.0.0.1:30')
      log[stream].write('80/\n')
      expect((await pending).href).toBe('http://127.0.0.1:3080/')
    }
  })

  it('rejects with the log tail when the container exits without readiness', async () => {
    const log = fakeLog()
    const pending = readinessFromLog(log, 1_000)
    log.stderr.write(FAILURE)
    log.exit()
    await expect(pending).rejects.toThrow(/exited before readiness[\s\S]*use TLS/u)
  })

  it('rejects when the readiness budget elapses', async () => {
    const log = fakeLog()
    await expect(readinessFromLog(log, 20)).rejects.toThrow(/timed out after 20 ms/u)
  })

  it('keeps reading when a failure line precedes the listener line', async () => {
    const log = fakeLog()
    const pending = readinessFromLog(log, 1_000)
    log.stderr.write(FAILURE)
    log.stdout.write(READY)
    expect((await pending).href).toBe('http://127.0.0.1:3080/')
  })
})

describe('registry argument', () => {
  it('treats an unset or blank variable as the public default', () => {
    expect(registryArgument(undefined)).toBeUndefined()
    expect(registryArgument('  ')).toBeUndefined()
  })

  it('accepts https anywhere and plain http only on loopback, both without credentials, query, or fragment', () => {
    expect(registryArgument('https://npm.example.internal/')).toBe('https://npm.example.internal/')
    expect(registryArgument('http://127.0.0.1:4873/')).toBe('http://127.0.0.1:4873/')
    expect(registryArgument('http://127.1:4873/')).toBe('http://127.1:4873/')
    expect(registryArgument('http://localhost:4873/')).toBe('http://localhost:4873/')
    for (const value of ['http://npm.example.internal/', 'http://127.evil.example/', 'http://127.0.0.1.evil.example/']) {
      expect(() => { registryArgument(value) }, value).toThrow(/plain http is accepted only for a loopback registry/u)
    }
  })

  it('rejects every other value without echoing it', () => {
    const rejected = [
      'npm.example.internal',
      'ftp://npm.example.internal/',
      'https://token@npm.example.internal/',
      'https://npm.example.internal/?token=secret',
      'https://npm.example.internal/#secret',
    ]
    for (const value of rejected) {
      let message = ''
      try { registryArgument(value) }
      catch (error) { message = error instanceof Error ? error.message : String(error) }
      expect(message, value).toMatch(/^NPM_REGISTRY must/u)
      expect(message, value).not.toContain('npm.example.internal')
    }
  })
})

describe('options and Docker availability', () => {
  it('parses an optional tag or an optional ID file, never both', () => {
    expect(parseOptions([])).toEqual({ tag: undefined, idFile: undefined })
    expect(parseOptions(['--id-file', 'IMAGE_ID'])).toEqual({ tag: undefined, idFile: 'IMAGE_ID' })
    expect(parseOptions(['--tag', 'ocean:1.1.3'])).toEqual({ tag: 'ocean:1.1.3', idFile: undefined })
    expect(() => { parseOptions(['--tag', 'ocean:1.1.3', '--id-file', 'IMAGE_ID']) }).toThrow(/--tag and --id-file are alternatives/u)
  })

  it('fails closed without Docker when an image must be left behind, and only then skips', () => {
    const probe = Object.assign(new Error('Command failed: docker version'), { stderr: 'Cannot connect to the Docker daemon' })
    const release = dockerUnavailable(probe, true)
    expect(release).toBeInstanceOf(Error)
    expect((release as Error).message).toMatch(/Docker is unavailable: Cannot connect[\s\S]*no tested image can be produced/u)
    expect(dockerUnavailable(probe, false)).toMatch(/^verify-docker-image: skipped, Docker is unavailable: Cannot connect/u)
  })
})

describe('docker build arguments', () => {
  const context = resolve(import.meta.dirname, '..', 'apps/cli')
  const buildArgValues = (args: string[]): string[] => args.flatMap((arg, index) => arg === '--build-arg' ? [args[index + 1] ?? ''] : [])

  it('reach the daemon only as the validated registry, never with credentials, query, or fragment', () => {
    expect(dockerBuildArgs('1.1.3', undefined, 'ocean:1.1.3')).toEqual({
      registry: undefined,
      args: ['build', '--build-arg', 'OCEAN_VERSION=1.1.3', '--tag', 'ocean:1.1.3', context],
    })
    const privateBuild = dockerBuildArgs('1.1.3', 'https://npm.example.internal/', 'ocean:1.1.3')
    expect(privateBuild.registry).toBe('https://npm.example.internal/')
    expect(privateBuild.args).toEqual(['build', '--build-arg', 'OCEAN_VERSION=1.1.3', '--build-arg', 'NPM_REGISTRY=https://npm.example.internal/', '--tag', 'ocean:1.1.3', context])
    for (const value of buildArgValues(privateBuild.args)) expect(value).not.toMatch(/[?#@]/u)
  })

  it('refuse a registry that carries a secret before any argument exists', () => {
    const secret = 'https://token:hunter2@npm.example.internal/?token=secret#x'
    expect(() => { dockerBuildArgs('1.1.3', secret, 'ocean:1.1.3') }).toThrow(/^NPM_REGISTRY must not carry credentials/u)
  })
})

const BUILT = `sha256:${'a'.repeat(64)}`
const SWAPPED = `sha256:${'b'.repeat(64)}`

/** A `docker` that answers the smoke's calls, logs its argv, and re-points any tag lookup after the first. */
const FAKE_DOCKER = `#!/bin/bash
set -u
printf '%s\\n' "$*" >> "$FAKE_CALLS"
case "$1" in
  version) echo 27.0.0 ;;
  build) echo built ;;
  image)
    if [ "$2" = inspect ]; then
      if [ "\${FAKE_INSPECT_FAIL:-0}" = 1 ]; then echo 'Error: No such image' >&2; exit 1; fi
      n=$(( $(cat "$FAKE_DIR/inspects" 2>/dev/null || echo 0) + 1 ))
      echo "$n" > "$FAKE_DIR/inspects"
      if [ "$n" -eq 1 ]; then echo "$FAKE_BUILT_ID"; else echo "$FAKE_SWAPPED_ID"; fi
    fi
    if [ "$2" = ls ] && [ "\${FAKE_TAG_EXISTS:-0}" = 1 ]; then echo "$FAKE_SWAPPED_ID"; fi
    if [ "$2" = rm ] && [ "\${FAKE_TAG_RM_FAIL:-0}" = 1 ]; then echo 'Error: conflict' >&2; exit 1; fi ;;
  run) echo fake-container ;;
  inspect) if [ "\${FAKE_IMAGE_MISMATCH:-0}" = 1 ]; then echo "$FAKE_SWAPPED_ID"; else echo "$FAKE_BUILT_ID"; fi ;;
  logs) printf 'ocean serve: http://127.0.0.1:3080/\\n'; if [ "$2" = --follow ]; then exec sleep 30; fi ;;
  exec)
    case "$3" in
      id) echo 1000 ;;
      node) if [ "\${FAKE_PROBE_FAIL:-0}" = 1 ]; then echo 'HTTP 503 text/plain'; exit 1; fi; echo 'HTTP 401 text/html; charset=utf-8' ;;
    esac ;;
  tag|rm) ;;
  *) echo "fake docker: unexpected $*" >&2; exit 2 ;;
esac
`

/** Run the smoke end to end against the fake docker first on PATH; report its output and every docker call. */
interface SmokeRun {
  status: number | null
  stdout: string
  stderr: string
  calls: string[]
}

async function runSmoke(dir: string, args: string[], env: NodeJS.ProcessEnv = {}): Promise<SmokeRun> {
  const calls = join(dir, 'calls.log')
  const result = spawnSync(process.execPath, ['--import', 'tsx/esm', join(root, 'scripts/verify-docker-image.ts'), ...args], {
    cwd: root,
    env: {
      ...process.env, PATH: `${dir}${delimiter}${process.env.PATH ?? ''}`,
      FAKE_CALLS: calls, FAKE_DIR: dir, FAKE_BUILT_ID: BUILT, FAKE_SWAPPED_ID: SWAPPED, ...env,
    },
    encoding: 'utf8', timeout: 60_000,
  })
  const recorded = existsSync(calls) ? (await readFile(calls, 'utf8')).split('\n').filter(line => line !== '') : []
  return { status: result.status, stdout: result.stdout, stderr: result.stderr, calls: recorded }
}

/** The one `image rm` a run may issue: the unique tag it built under, never an image ID or another tag. */
const OWN_TAG = /^image rm ocean-smoke:[0-9a-f-]{36}$/u

function expectOnlyOwnTagRemoved(calls: string[]): void {
  const removals = calls.filter(call => call.startsWith('image rm '))
  expect(removals).toHaveLength(1)
  expect(removals[0]).toMatch(OWN_TAG)
}

/** A run that never issued `tag`: docker saw no tagging command and removed only its unique smoke tag. */
function expectNeverTagged(calls: string[]): void {
  expect(calls.some(call => call.startsWith('tag '))).toBe(false)
  expectOnlyOwnTagRemoved(calls)
}

function indexAfter(calls: string[], later: (call: string) => boolean, earlier: (call: string) => boolean): number {
  const before = calls.findIndex(earlier)
  const after = calls.findIndex(later)
  expect(before).toBeGreaterThanOrEqual(0)
  expect(after).toBeGreaterThan(before)
  return after
}

describe('image-ID handling against a fake docker', () => {
  it.skipIf(process.platform === 'win32')('removes the container, then names the release tag with the built ID', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ocean-docker-image-'))
    try {
      await writeFile(join(dir, 'docker'), FAKE_DOCKER, { mode: 0o755 })
      const run = await runSmoke(dir, ['--tag', 'ocean:fake'])
      expect(run.status, run.stderr).toBe(0)
      expect(run.stdout).toContain(`ocean:fake (${BUILT}) ready as uid 1000: HTTP 401 text/html; charset=utf-8 at http://127.0.0.1:3080/`)
      const runs = run.calls.filter(call => call.startsWith('run '))
      expect(runs).toHaveLength(1)
      expect(runs[0]).toContain(` ${BUILT} serve --host 127.0.0.1 --port 0`)
      expect(runs[0]).not.toContain('ocean:fake')
      expect(await readFile(join(dir, 'inspects'), 'utf8')).toBe('1\n')
      const imageIndex = indexAfter(run.calls, call => call.startsWith('inspect ocean-smoke-') && call.endsWith(' --format {{.Image}}'), call => call.startsWith('run --detach '))
      const probeIndex = run.calls.findIndex(call => call.startsWith('exec ocean-smoke-') && call.includes(' node -e '))
      expect(probeIndex).toBeGreaterThan(imageIndex)
      const removedIndex = run.calls.findIndex(call => call.startsWith('rm --force --volumes '))
      expect(removedIndex).toBeGreaterThan(probeIndex)
      const lookupIndex = run.calls.indexOf('image ls --quiet ocean:fake')
      expect(lookupIndex).toBeGreaterThan(removedIndex)
      expect(run.calls.indexOf(`tag ${BUILT} ocean:fake`)).toBeGreaterThan(lookupIndex)
      expectOnlyOwnTagRemoved(run.calls)
    } finally { await rm(dir, { recursive: true, force: true }) }
  })

  it.skipIf(process.platform === 'win32')('with an ID file, records the tested ID and keeps the image under its unique tag', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ocean-docker-image-'))
    try {
      await writeFile(join(dir, 'docker'), FAKE_DOCKER, { mode: 0o755 })
      const idFile = join(dir, 'IMAGE_ID')
      const run = await runSmoke(dir, ['--id-file', idFile])
      expect(run.status, run.stderr).toBe(0)
      expect(await readFile(idFile, 'utf8')).toBe(`${BUILT}\n`)
      expect(run.calls.filter(call => call.startsWith('run '))).toEqual([expect.stringContaining(` ${BUILT} serve --host 127.0.0.1 --port 0`)])
      expect(run.calls.some(call => call.startsWith('image rm ') || call.startsWith('tag '))).toBe(false)
      expect(run.calls.findIndex(call => call.startsWith('rm --force --volumes '))).toBeGreaterThanOrEqual(0)
    } finally { await rm(dir, { recursive: true, force: true }) }
  })

  it.skipIf(process.platform === 'win32')('never shows the release tag to docker when the smoke fails, and removes only its own tag', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ocean-docker-image-'))
    try {
      await writeFile(join(dir, 'docker'), FAKE_DOCKER, { mode: 0o755 })
      const run = await runSmoke(dir, ['--tag', 'ocean:fake'], { FAKE_PROBE_FAIL: '1' })
      expect(run.status).not.toBe(0)
      expect(run.stderr).toContain('ocean serve did not answer at http://127.0.0.1:3080/')
      expect(run.calls.some(call => call.includes('ocean:fake'))).toBe(false)
      expectNeverTagged(run.calls)
    } finally { await rm(dir, { recursive: true, force: true }) }
  })

  it.skipIf(process.platform === 'win32')('fails before any probe when the container does not run the built image', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ocean-docker-image-'))
    try {
      await writeFile(join(dir, 'docker'), FAKE_DOCKER, { mode: 0o755 })
      const run = await runSmoke(dir, ['--tag', 'ocean:fake'], { FAKE_IMAGE_MISMATCH: '1' })
      expect(run.status).not.toBe(0)
      expect(run.stderr).toContain(`runs image ${SWAPPED}, not the built ${BUILT}`)
      expect(run.calls.some(call => call.startsWith('exec ') || call.startsWith('logs --follow'))).toBe(false)
      expect(run.calls.some(call => call.includes('ocean:fake'))).toBe(false)
      expectOnlyOwnTagRemoved(run.calls)
    } finally { await rm(dir, { recursive: true, force: true }) }
  })

  it.skipIf(process.platform === 'win32')('refuses to replace an existing release tag', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ocean-docker-image-'))
    try {
      await writeFile(join(dir, 'docker'), FAKE_DOCKER, { mode: 0o755 })
      const run = await runSmoke(dir, ['--tag', 'ocean:fake'], { FAKE_TAG_EXISTS: '1' })
      expect(run.status).not.toBe(0)
      expect(run.stderr).toContain(`tag ocean:fake already exists (${SWAPPED})`)
      expectNeverTagged(run.calls)
    } finally { await rm(dir, { recursive: true, force: true }) }
  })

  it.skipIf(process.platform === 'win32')('keeps a successful tagged run successful when only its own unique tag cannot be removed', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ocean-docker-image-'))
    try {
      await writeFile(join(dir, 'docker'), FAKE_DOCKER, { mode: 0o755 })
      const run = await runSmoke(dir, ['--tag', 'ocean:fake'], { FAKE_TAG_RM_FAIL: '1' })
      expect(run.status, run.stderr).toBe(0)
      expect(run.stderr).toContain('could not remove ocean-smoke:')
      expect(run.calls).toContain(`tag ${BUILT} ocean:fake`)
    } finally { await rm(dir, { recursive: true, force: true }) }
  })

  it.skipIf(process.platform === 'win32')('refuses --tag together with --id-file before touching Docker', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ocean-docker-image-'))
    try {
      await writeFile(join(dir, 'docker'), FAKE_DOCKER, { mode: 0o755 })
      const idFile = join(dir, 'IMAGE_ID')
      const run = await runSmoke(dir, ['--tag', 'ocean:fake', '--id-file', idFile])
      expect(run.status).not.toBe(0)
      expect(run.stderr).toContain('--tag and --id-file are alternatives')
      expect(existsSync(join(dir, 'calls.log'))).toBe(false)
      expect(existsSync(idFile)).toBe(false)
    } finally { await rm(dir, { recursive: true, force: true }) }
  })

  it.skipIf(process.platform === 'win32')('never overwrites or removes an existing ID file', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ocean-docker-image-'))
    try {
      await writeFile(join(dir, 'docker'), FAKE_DOCKER, { mode: 0o755 })
      const idFile = join(dir, 'IMAGE_ID')
      await writeFile(idFile, 'stale\n')
      const run = await runSmoke(dir, ['--id-file', idFile])
      expect(run.status).not.toBe(0)
      expect(run.stderr).toContain(`--id-file ${idFile} already exists; this run does not overwrite it`)
      expect(await readFile(idFile, 'utf8')).toBe('stale\n')
      expect(run.calls.filter(call => call.startsWith('run '))).toHaveLength(1)
      expectOnlyOwnTagRemoved(run.calls)
    } finally { await rm(dir, { recursive: true, force: true }) }
  })

  it.skipIf(process.platform === 'win32')('removes its own tag when the image ID cannot be read after the build', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ocean-docker-image-'))
    try {
      await writeFile(join(dir, 'docker'), FAKE_DOCKER, { mode: 0o755 })
      const run = await runSmoke(dir, ['--id-file', join(dir, 'IMAGE_ID')], { FAKE_INSPECT_FAIL: '1' })
      expect(run.status).not.toBe(0)
      expect(run.stderr).toContain('docker image inspect')
      expect(run.calls.some(call => call.startsWith('run '))).toBe(false)
      expect(existsSync(join(dir, 'IMAGE_ID'))).toBe(false)
      expectOnlyOwnTagRemoved(run.calls)
    } finally { await rm(dir, { recursive: true, force: true }) }
  })

  it.skipIf(process.platform === 'win32')('removes its own tag after a disposable run', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ocean-docker-image-'))
    try {
      await writeFile(join(dir, 'docker'), FAKE_DOCKER, { mode: 0o755 })
      const run = await runSmoke(dir, [])
      expect(run.status, run.stderr).toBe(0)
      expectNeverTagged(run.calls)
    } finally { await rm(dir, { recursive: true, force: true }) }
  })
})

describe('CI artifact path', () => {
  it('records the tested ID and saves by it, never rebuilding or looking up a tag', () => {
    const workflow = yaml.load(readFileSync(new URL('../.github/workflows/ocean-package-linux.yml', import.meta.url), 'utf8')) as {
      jobs: Record<string, { steps: Array<{ name?: string; run?: string; env?: Record<string, string> }> }>
    }
    const steps = workflow.jobs['docker-image']!.steps
    const smoke = steps.find(step => step.name?.startsWith('Build and smoke-test'))!
    const save = steps.find(step => step.name?.startsWith('Save the tested image'))!
    expect(smoke.run).toContain('pnpm run verify-docker-image --id-file IMAGE_ID')
    expect(smoke.run).not.toContain('--tag')
    expect(Object.keys(smoke.env ?? {})).toEqual(['NPM_REGISTRY'])
    expect(save.run).toContain('id="$(cat IMAGE_ID)"')
    expect(save.run).toContain('docker save "$id"')
    expect(save.run).toContain('docker tag $id ocean:$version')
    expect(save.run).not.toMatch(/--build-arg|NPM_REGISTRY|docker image inspect/u)
    expect(JSON.stringify(steps)).not.toMatch(/secrets\./u)
  })
})
