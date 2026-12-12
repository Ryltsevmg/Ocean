/** Provisioning a remote Host: what each step asks the machine, and how failures are classified. */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { macHostScripts } from '../src/remote-macos.ts'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import {
  archiveName, chooseServePort, parseSshTarget, provisionRemoteHost, releaseUrls, remoteSsh, RemoteSshError,
  servePortsInUse, type RemoteSshRun,
} from '../src/remote-ssh.ts'

const original = remoteSsh.run
let calls: { command: string; args: readonly string[] }[] = []
let scripts: string[] = []

afterEach(() => {
  remoteSsh.run = original
  calls = []
  scripts = []
})

/** Answer each invocation with the next reply; the last reply repeats. */
function script(...replies: Partial<RemoteSshRun>[]): void {
  calls = []
  scripts = []
  remoteSsh.run = async (command, args, _signal, input) => {
    calls.push({ command, args })
    scripts.push(input ?? '')
    const reply = replies[Math.min(calls.length - 1, replies.length - 1)] ?? {}
    return { status: 0, stdout: '', stderr: '', ...reply }
  }
}

const READY = { status: 0, stdout: 'ocean serve: https://bigpc.tail71ee4f.ts.net/\n', stderr: '' }
const CAPS = { status: 0, stdout: 'Usage: ocean serve [options]\n  --tailscale-serve\n', stderr: '' }
const PAIRED = { status: 0, stdout: '{"link":"ocean://pair?host=https%3A%2F%2Fbigpc.tail71ee4f.ts.net%2F&label=desktop#g","expiresAt":"2026-11-24T00:00:00.000Z"}\n', stderr: '' }
const LINUX = { status: 0, stdout: 'Linux\nx86_64\n/usr/bin/curl\n/usr/bin/tar\n/usr/bin/sha256sum\n', stderr: '' }

it('refuses a destination OpenSSH could read as another option or command', () => {
  expect(parseSshTarget('  bigpc  ')).toBe('bigpc')
  expect(parseSshTarget('user@host.example')).toBe('user@host.example')
  for (const bad of ['', '   ', '-oProxyCommand=sh', 'host;rm -rf /', 'host name', 'a'.repeat(256)]) {
    expect(() => parseSshTarget(bad)).toThrow(RemoteSshError)
  }
  expect(() => parseSshTarget('host name')).toThrow('not a valid OpenSSH host')
})

it('names the archive and its checksum manifest for one version and architecture', () => {
  expect(archiveName('1.0.0', 'x64')).toBe('ocean-1.0.0-linux-x64-unsigned.tar.gz')
  expect(archiveName('1.0.0', 'arm64')).toBe('ocean-1.0.0-linux-arm64-unsigned.tar.gz')
  expect(releaseUrls('1.0.0', 'x64')).toEqual({
    archive: 'https://github.com/Ryltsevmg/Ocean/releases/download/v1.0.0/ocean-1.0.0-linux-x64-unsigned.tar.gz',
    sums: 'https://github.com/Ryltsevmg/Ocean/releases/download/v1.0.0/SHA256SUMS',
  })
})

it('uses the published version tag and matching checksum manifest for each release generation', () => {
  expect(releaseUrls('1.1.5', 'arm64').archive).toMatch(/ocean-v1[.]1[.]5\/ocean-1[.]1[.]5-linux-arm64-unsigned.tar.gz$/u)
  expect(releaseUrls('1.1.8', 'x64')).toEqual({
    archive: 'https://github.com/Ryltsevmg/Ocean/releases/download/ocean-v1.1.8/ocean-1.1.8-linux-x64.tar.gz',
    sums: 'https://github.com/Ryltsevmg/Ocean/releases/download/ocean-v1.1.8/SHA256SUMS',
  })
})

it('uses the default Windows WSL2 distribution for every Linux stage including cleanup', async () => {
  script({ status: 1 }, LINUX, {}, {}, {}, CAPS, {}, {}, READY, PAIRED)
  const result = await provisionRemoteHost({ host: 'workstation', version: '1.1.8' })
  expect(result.address).toBe('https://bigpc.tail71ee4f.ts.net/')
  expect(calls[0]!.args.at(-1)).toBe('/bin/sh -s')
  expect(calls.slice(1).map(call => call.args.at(-1))).toEqual(Array(10).fill('wsl.exe --exec /bin/sh -s'))
  for (const body of scripts.slice(1)) {
    expect(body).toContain('microsoft-standard-WSL2')
    expect(body).toContain('id -u')
  }
})

it('does not retry a rejected SSH connection through another shell', async () => {
  script({ status: 255 })
  await expect(provisionRemoteHost({ host: 'workstation', version: '1.1.8' })).rejects.toMatchObject({ code: 'DESKTOP_SSH_UNREACHABLE' })
  expect(calls).toHaveLength(1)
})

it.skipIf(process.platform === 'win32')('pipes a long script without including shell text on the command line', async () => {
  const result = await original('/bin/sh', ['-s'], undefined, '# '.repeat(150_000) + '\necho complete\n')
  expect(result).toEqual({ status: 0, stdout: 'complete\n', stderr: '' })
})

const MAC = { stdout: 'Darwin\narm64\n' }
it('installs the exact Apple Silicon ZIP with SHA-256 and bundle checks before starting the user job', async () => {
  script(MAC, { stdout: 'download' }, {}, {}, {}, {}, { stdout: '{"Web":{"other.example":{}}}' }, READY, PAIRED)
  const result = await provisionRemoteHost({ host: 'mac', version: '1.1.8' })
  expect(result.directory).toBe('.ocean-server/macos/1.1.8')
  expect(scripts[2]).toContain('/ocean-v1.1.8/ocean-1.1.8-mac-arm64.zip')
  expect(scripts[3]).toContain('shasum -a 256 Ocean.zip')
  expect(scripts[4]).toContain('codesign --verify --deep --strict')
  expect(scripts[7]).toContain('--tailscale-serve-port 8443')
  expect(scripts[7]).toContain('launchctl bootstrap')
  expect(scripts[8]).toContain('pair desktop --ttl 600')
  expect(scripts[5]).toContain('rm -rf "$stage"')
})

it('reuses a matching Mac bundle without downloading another one or replacing the user job', async () => {
  script(MAC, { stdout: 'installed' }, { stdout: '{}' }, READY, PAIRED)
  const result = await provisionRemoteHost({ host: 'mac', version: '1.1.8' })
  expect(result.link).toMatch(/^ocean:\/\/pair/u)
  expect(scripts.join('')).not.toContain('curl -')
  expect(scripts.join('')).not.toContain('bootout')
})

it('stops before unpacking a Mac bundle with a failed checksum', async () => {
  script(MAC, { stdout: 'download' }, {}, { status: 1 })
  await expect(provisionRemoteHost({ host: 'mac', version: '1.1.8' })).rejects.toMatchObject({ code: 'DESKTOP_SSH_CHECKSUM_FAILED' })
  expect(scripts.join('')).not.toContain('ditto -x')
})

it('pairs with a running Linux release without downloading or restarting it', async () => {
  script({ stdout: 'Linux\nx86_64\nactive-release\nmissing:curl\nmissing:wget\n' }, READY, PAIRED)
  const result = await provisionRemoteHost({ host: 'dev', version: '1.1.8' })
  expect(result.address).toBe('https://bigpc.tail71ee4f.ts.net/')
  expect(scripts).toHaveLength(3)
  expect(scripts.join('')).not.toContain('download.tar.gz')
  expect(scripts.join('')).not.toContain('setsid nohup')
  expect(scripts[2]).toContain('owns_socket "$pid"')
  expect(scripts[2]).toContain('pair desktop --ttl 600')
})

it('refuses to pair when the running release changes after discovery', async () => {
  script({ stdout: 'Linux\nx86_64\nactive-release\n' }, { status: 41 })
  await expect(provisionRemoteHost({ host: 'dev', version: '1.1.8' })).rejects.toMatchObject({ code: 'DESKTOP_SSH_SWITCH_MANUAL' })
  expect(scripts).toHaveLength(2)
})

it('prepares and starts a Host, reporting every step and returning the advertised address', async () => {
  script(LINUX, {}, {}, {}, CAPS, {}, {}, READY, PAIRED)
  const steps: string[] = []
  const result = await provisionRemoteHost({
    host: 'bigpc', version: '1.0.0', onProgress: (progress) => { steps.push(`${progress.step}:${String(progress.done)}`) },
  })
  expect(result).toEqual({
    address: 'https://bigpc.tail71ee4f.ts.net/',
    directory: '.ocean-server/1.0.0',
    link: 'ocean://pair?host=https%3A%2F%2Fbigpc.tail71ee4f.ts.net%2F&label=desktop#g',
    expiresAt: '2026-11-24T00:00:00.000Z',
  })
  expect(steps).toEqual([
    'inspect:false', 'inspect:true', 'download:false', 'download:true', 'verify:false', 'verify:true',
    'extract:false', 'extract:true', 'serve:false', 'serve:true', 'pair:false', 'pair:true',
  ])
  // Every invocation is non-interactive and pinned to this destination, and the remote side runs one sh script.
  for (const call of calls) {
    expect(call.command).toBe('ssh')
    expect(call.args).toEqual(['-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-T', '--', 'bigpc', '/bin/sh -s'])
  }
  expect(scripts[0]).toContain('uname -s')
  expect(scripts[1]).toContain('curl -fsSL -o "$archive"')
  expect(scripts[2]).toContain('sha256sum download.tar.gz')
  expect(scripts[3]).toContain('--strip-components=1')
  expect(scripts[4]).toContain('serve --help')
  expect(scripts[7]).toContain('--tailscale-serve')
  expect(scripts[7]).toContain('port=443\n')
  // The mapping runs through a wrapper that falls back to passwordless sudo, and the socket directory is private.
  expect(scripts[5]).toContain('chmod 700 "$root" "$root/run"')
  expect(scripts[5]).toContain('sudo -n /usr/bin/tailscale')
  expect(scripts[7]).toContain('--tailscale-command "$wrapper"')
  expect(scripts[7]).toContain('--device-admin-socket')
  // The new device is minted on the Host itself, because no token exists yet.
  expect(scripts[8]).toContain('pair desktop --ttl 600')
})

it('uses wget when the machine has no curl', async () => {
  script({ ...LINUX, stdout: 'Linux\nx86_64\nmissing:curl\n/usr/bin/tar\n/usr/bin/sha256sum\n' }, {}, {}, {}, CAPS, {}, {}, READY, PAIRED)
  await provisionRemoteHost({ host: 'bigpc', version: '1.0.0' })
  expect(scripts[1]).toContain('wget -q -O "$archive"')
  expect(scripts[1]).toContain('wget -q -O "$sums"')
  expect(scripts[1]).not.toContain('curl')
})

it('accepts arm64 and the vendor spellings of both architectures', async () => {
  for (const [reported, arch] of [['aarch64', 'arm64'], ['arm64', 'arm64'], ['amd64', 'x64']] as const) {
    script({ ...LINUX, stdout: `Linux\n${reported}\n/usr/bin/curl\n/usr/bin/tar\n/usr/bin/sha256sum\n` }, {}, {}, {}, CAPS, {}, {}, READY, PAIRED)
    await provisionRemoteHost({ host: 'bigpc', version: '1.0.0' })
    expect(scripts[1]).toContain(`linux-${arch}-unsigned`)
  }
})

it('refuses an unsupported platform or architecture', async () => {
  script({ stdout: 'Darwin\nx86_64\n/usr/bin/curl\n/usr/bin/tar\n/usr/bin/sha256sum\n' })
  await expect(provisionRemoteHost({ host: 'mac', version: '1.0.0' })).rejects.toMatchObject({
    code: 'DESKTOP_SSH_UNSUPPORTED', step: 'inspect',
  })
  script({ stdout: 'Linux\nriscv64\n/usr/bin/curl\n/usr/bin/tar\n/usr/bin/sha256sum\n' })
  await expect(provisionRemoteHost({ host: 'odd', version: '1.0.0' })).rejects.toMatchObject({ code: 'DESKTOP_SSH_UNSUPPORTED' })
  // A silent machine is unsupported rather than unreachable: the probe itself succeeded.
  script({ stdout: '' })
  await expect(provisionRemoteHost({ host: 'quiet', version: '1.0.0' })).rejects.toMatchObject({ code: 'DESKTOP_SSH_UNSUPPORTED' })
  // A kernel line without an architecture line names the missing architecture, not a crash.
  script({ stdout: 'Linux' })
  await expect(provisionRemoteHost({ host: 'bare', version: '1.0.0' })).rejects.toMatchObject({ code: 'DESKTOP_SSH_UNSUPPORTED' })
})

it.each([
  { description: 'tar', probe: 'Linux\nx86_64\n/usr/bin/curl\nmissing:tar\n/usr/bin/sha256sum\n' },
  { description: 'both downloaders', probe: 'Linux\nx86_64\nmissing:curl\nmissing:wget\n/usr/bin/tar\n/usr/bin/sha256sum\n' },
])('refuses a machine without $description', async ({ probe }) => {
  script({ stdout: probe })
  await expect(provisionRemoteHost({ host: 'bigpc', version: '1.0.0' })).rejects.toMatchObject({
    code: 'DESKTOP_SSH_TOOLS_MISSING', step: 'inspect',
  })
})

it('reports an unreachable machine apart from a refused one', async () => {
  script({ status: null, error: new Error('ssh: connect to host bigpc port 22: No route to host') })
  await expect(provisionRemoteHost({ host: 'bigpc', version: '1.0.0' })).rejects.toMatchObject({
    code: 'DESKTOP_SSH_UNREACHABLE', step: 'inspect',
  })
  script({ status: 255, stderr: 'Permission denied (publickey)' })
  await expect(provisionRemoteHost({ host: 'bigpc', version: '1.0.0' })).rejects.toMatchObject({ code: 'DESKTOP_SSH_UNREACHABLE' })
})

it('separates a version that was never published from a failed download', async () => {
  script(LINUX, { status: 22, stderr: 'curl: (22) The requested URL returned error: 404' })
  await expect(provisionRemoteHost({ host: 'bigpc', version: '1.0.1' })).rejects.toMatchObject({
    code: 'DESKTOP_SSH_RELEASE_MISSING', step: 'download',
  })
  script(LINUX, { status: 6, stderr: 'curl: (6) Could not resolve host' })
  await expect(provisionRemoteHost({ host: 'bigpc', version: '1.0.0' })).rejects.toMatchObject({ code: 'DESKTOP_SSH_DOWNLOAD_FAILED' })
  script(LINUX, { status: null, error: new Error('spawn failed') })
  await expect(provisionRemoteHost({ host: 'bigpc', version: '1.0.0' })).rejects.toMatchObject({ code: 'DESKTOP_SSH_DOWNLOAD_FAILED' })
})

it('refuses an archive whose checksum does not match the published manifest', async () => {
  script(LINUX, {}, { status: 1 })
  await expect(provisionRemoteHost({ host: 'bigpc', version: '1.0.0' })).rejects.toMatchObject({
    code: 'DESKTOP_SSH_CHECKSUM_FAILED', step: 'verify',
  })
})

it.skipIf(process.platform === 'win32')('a corrupt verified archive leaves the installed release intact and removes only this setup directory', async () => {
  const home = mkdtempSync(join(tmpdir(), 'ocean-extract-'))
  onTestFinished(() => { rmSync(home, { recursive: true, force: true }) })
  const root = join(home, '.ocean-server')
  const release = join(root, '1.0.0')
  mkdirSync(release, { recursive: true })
  writeFileSync(join(release, 'previous'), 'intact')
  remoteSsh.run = async (_command, _args, _signal, input) => {
    let body = input!
    if (body.includes('uname -s')) return LINUX
    if (body.includes('expected=$(grep')) return { status: 0, stdout: '', stderr: '' }
    // The preceding checksum has passed; exercise the emitted tar failure and cleanup with local files.
    body = body.replaceAll(/^curl .*$/gmu, 'printf invalid > "$archive"').replaceAll('flock -n 8', 'true')
    return original('/usr/bin/env', ['-i', 'HOME=' + home, 'PATH=/usr/bin:/bin', '/bin/sh', '-c', body])
  }
  await expect(provisionRemoteHost({ host: 'fixture', version: '1.0.0' })).rejects.toMatchObject({ code: 'DESKTOP_SSH_EXTRACT_FAILED' })
  expect(readFileSync(join(release, 'previous'), 'utf8')).toBe('intact')
  expect(readdirSync(root)).toEqual(['1.0.0'])
})

it('shows startup while preparing the Tailscale command even when preparation fails', async () => {
  script(LINUX, {}, {}, {}, CAPS, { status: 1 })
  const onProgress = vi.fn()
  await expect(provisionRemoteHost({ host: 'dev', version: '1.0.0', onProgress })).rejects.toMatchObject({
    code: 'DESKTOP_SSH_SERVE_FAILED',
  })
  expect(onProgress).toHaveBeenLastCalledWith({ step: 'serve', done: false })
})

it('reports a failed extraction and a Host that never became ready', async () => {
  script(LINUX, {}, {}, { status: 2, stderr: 'tar: not a gzip file' })
  await expect(provisionRemoteHost({ host: 'bigpc', version: '1.0.0' })).rejects.toMatchObject({
    code: 'DESKTOP_SSH_EXTRACT_FAILED', step: 'extract',
  })
  script(LINUX, {}, {}, {}, CAPS, {}, {}, { status: 1, stderr: 'TailscaleServeError: could not publish\n' })
  const refused = await provisionRemoteHost({ host: 'bigpc', version: '1.0.0' }).catch((error: unknown) => error)
  // The Host's own last line explains the refusal, so the dialog can name it.
  expect(refused).toMatchObject({ code: 'DESKTOP_SSH_SERVE_FAILED', step: 'serve' })
  expect((refused as Error).message).toContain('could not publish')
  script(LINUX, {}, {}, {}, CAPS, {}, {}, { status: null, error: new Error('connection closed') })
  await expect(provisionRemoteHost({ host: 'bigpc', version: '1.0.0' })).rejects.toMatchObject({ code: 'DESKTOP_SSH_SERVE_FAILED' })
})

it.each([
  [40, 'DESKTOP_SSH_SWITCH_BUSY'], [41, 'DESKTOP_SSH_SWITCH_MANUAL'], [42, 'DESKTOP_SSH_SWITCH_RECOVERY'], [43, 'DESKTOP_SSH_SWITCH_VERSION'],
])('classifies remote switch status %s without rendering its output', async (status, code) => {
  script(LINUX, {}, {}, {}, CAPS, {}, {}, { status, stderr: 'fixture diagnostic' })
  await expect(provisionRemoteHost({ host: 'fixture', version: '1.0.0' })).rejects.toMatchObject({ code, step: 'serve' })
})

it('refuses a ready line that is not an HTTPS address', async () => {
  script(LINUX, {}, {}, {}, CAPS, { stdout: 'ocean serve: http://127.0.0.1:3080/\n' })
  await expect(provisionRemoteHost({ host: 'bigpc', version: '1.0.0' })).rejects.toMatchObject({ code: 'DESKTOP_SSH_SERVE_FAILED' })
  script(LINUX, {}, {}, {}, CAPS, { stdout: 'something else entirely\n' })
  await expect(provisionRemoteHost({ host: 'bigpc', version: '1.0.0' })).rejects.toMatchObject({ code: 'DESKTOP_SSH_SERVE_FAILED' })
  script(LINUX, {}, {}, {}, CAPS, { stdout: '' })
  await expect(provisionRemoteHost({ host: 'bigpc', version: '1.0.0' })).rejects.toMatchObject({ code: 'DESKTOP_SSH_SERVE_FAILED' })
  // Trailing blank lines do not hide the ready line.
  script(LINUX, {}, {}, {}, CAPS, {}, {}, { stdout: 'ocean serve: https://bigpc.tail71ee4f.ts.net/\n\n' }, PAIRED)
  await expect(provisionRemoteHost({ host: 'bigpc', version: '1.0.0' })).resolves.toMatchObject({ address: 'https://bigpc.tail71ee4f.ts.net/' })
})

it('stops at the next step boundary when the caller cancels', async () => {
  script(LINUX, {}, {}, {}, CAPS, {}, {}, READY, PAIRED)
  const cancel = new AbortController()
  cancel.abort(new Error('cancelled by caller'))
  await expect(provisionRemoteHost({ host: 'bigpc', version: '1.0.0', signal: cancel.signal }))
    .rejects.toThrow('cancelled by caller')
  expect(calls).toHaveLength(0)
})

it('stops after a step finishes when cancellation arrives mid-run', async () => {
  const cancel = new AbortController()
  let finished = 0
  remoteSsh.run = async () => {
    finished += 1
    if (finished === 2) cancel.abort(new Error('cancelled after inspect'))
    return { status: 0, stdout: finished === 1 ? LINUX.stdout : '', stderr: '' }
  }
  await expect(provisionRemoteHost({ host: 'bigpc', version: '1.0.0', signal: cancel.signal }))
    .rejects.toThrow('cancelled after inspect')
  expect(finished).toBe(3) // The last call only cleans this invocation's staging directory.
})

it.skipIf(process.platform === 'win32')('cancels a running local command and its child before the remote step can finish', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ocean-cancel-'))
  onTestFinished(() => { rmSync(dir, { recursive: true, force: true }) })
  const ready = join(dir, 'ready')
  const cancel = new AbortController()
  const result = original('/bin/sh', ['-c', 'sleep 20 & echo started > "$1"; wait', 'sh', ready], cancel.signal)
  await expect.poll(() => existsSync(ready)).toBe(true)
  const start = performance.now()
  cancel.abort()
  expect((await result).status).toBe(null)
  expect(performance.now() - start).toBeLessThan(1_000)
})

it('runs the real ssh binary through the production hook and reports a missing one', async () => {
  const result = await original('/nonexistent/ssh', ['-V'])
  expect(result.error).toBeInstanceOf(Error)
  expect(result.status).toBeNull()
})

it('runs a real executable through the production hook', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'ocean-ssh-'))
  try {
    const executable = join(directory, 'fake-ssh')
    writeFileSync(executable, '#!/bin/sh\necho "out:$1"\necho "err" >&2\nexit 4\n', { mode: 0o755 })
    expect(await original(executable, ['first'])).toEqual({ status: 4, stdout: 'out:first\n', stderr: 'err\n' })
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

it('keeps the destination out of the remote script, so a host name cannot alter it', async () => {
  script(LINUX, {}, {}, {}, CAPS, {}, {}, READY, PAIRED)
  await provisionRemoteHost({ host: 'bigpc', version: '1.0.0' })
  for (const script of scripts) expect(script).not.toContain('bigpc')
  expect(vi.isMockFunction(remoteSsh.run)).toBe(false)
})

it('reports a Host that cannot mint a pairing link', async () => {
  script(LINUX, {}, {}, {}, CAPS, {}, {}, READY, { status: 1, stderr: 'admin socket refused' })
  await expect(provisionRemoteHost({ host: 'bigpc', version: '1.0.0' })).rejects.toMatchObject({
    code: 'DESKTOP_SSH_PAIR_FAILED', step: 'pair',
  })
  script(LINUX, {}, {}, {}, CAPS, {}, {}, READY, { stdout: 'not json' })
  await expect(provisionRemoteHost({ host: 'bigpc', version: '1.0.0' })).rejects.toMatchObject({ code: 'DESKTOP_SSH_PAIR_FAILED' })
  script(LINUX, {}, {}, {}, CAPS, {}, {}, READY, { stdout: '{"expiresAt":"soon"}' })
  await expect(provisionRemoteHost({ host: 'bigpc', version: '1.0.0' })).rejects.toMatchObject({ code: 'DESKTOP_SSH_PAIR_FAILED' })
})

it('reads the HTTPS ports a machine already serves from the Host\'s own status shape', () => {
  const json = JSON.stringify({
    Web: {
      'bigpc.tail71ee4f.ts.net': { Handlers: { '/': { Proxy: 'http://100.72.163.58:49374' } } },
      'bigpc.tail71ee4f.ts.net:8443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:3080' } } },
      'other.tail71ee4f.ts.net:10443': { Handlers: {} },
    },
    TCP: { '2222': { TCPForward: '127.0.0.1:22' }, '9443': { HTTPS: true } },
  })
  // An HTTPS entry is this Host's own publication, not another site's claim on the port.
  expect([...servePortsInUse(json)].sort((left, right) => left - right)).toEqual([443, 2222, 8443, 10443])
  // Unreadable or empty output says nothing about occupied ports.
  expect(servePortsInUse('not json').size).toBe(0)
  expect(servePortsInUse('').size).toBe(0)
  expect(servePortsInUse('null').size).toBe(0)
})

it('chooses a free port, keeping 443 when the machine serves nothing there', () => {
  expect(chooseServePort(undefined, new Set())).toBe(443)
  expect(chooseServePort(undefined, new Set([443]))).toBe(8443)
  expect(chooseServePort(undefined, new Set([443, 8443, 9443]))).toBe(10443)
  // A pinned port is honoured even when it is taken: the Host reports the refusal.
  expect(chooseServePort(9443, new Set([9443]))).toBe(9443)
})

it('publishes on a free port when another site already holds 443', async () => {
  const status = { status: 0, stdout: JSON.stringify({ Web: { 'bigpc.tail71ee4f.ts.net': { Handlers: {} } } }), stderr: '' }
  script(LINUX, {}, {}, {}, CAPS, {}, status, { ...READY, stdout: 'ocean serve: https://bigpc.tail71ee4f.ts.net:8443/\n' }, PAIRED)
  const result = await provisionRemoteHost({ host: 'bigpc', version: '1.0.0' })
  expect(scripts[7]).toContain('port=8443\n')
  expect(result.address).toBe('https://bigpc.tail71ee4f.ts.net:8443/')
})

it('stops waiting as soon as the Host process dies, instead of the whole two minutes', async () => {
  const dead = {
    status: 1,
    stderr: 'TailscaleServeError: --tailscale-serve found port 443 already used\n',
  }
  script(LINUX, {}, {}, {}, CAPS, {}, {}, dead)
  const refused = await provisionRemoteHost({ host: 'bigpc', version: '1.0.0' }).catch((error: unknown) => error)
  expect(refused).toMatchObject({ code: 'DESKTOP_SSH_SERVE_FAILED', step: 'serve' })
  // The start script no longer sleeps the full budget when the process is gone.
  expect(scripts[7]).toContain('while alive "$candidate"')
})

it('publishes on the Tailscale port it was given, so an occupied 443 is not replaced', async () => {
  script(LINUX, {}, {}, {}, CAPS, {}, {}, READY, PAIRED)
  await provisionRemoteHost({ host: 'bigpc', version: '1.0.0', servePort: 8444 })
  expect(scripts[7]).toContain('port=8444\n')
})

it('refuses an archive older than this app, instead of reporting an unknown option', async () => {
  script(LINUX, {}, {}, { stdout: 'Usage: ocean serve [options]\n  --public-url <url>\n' })
  await expect(provisionRemoteHost({ host: 'bigpc', version: '1.0.0' })).rejects.toMatchObject({
    code: 'DESKTOP_SSH_ARCHIVE_OLD', step: 'extract',
  })
  script(LINUX, {}, {}, { status: 1, stderr: 'Cannot find module' })
  await expect(provisionRemoteHost({ host: 'bigpc', version: '1.0.0' })).rejects.toMatchObject({
    code: 'DESKTOP_SSH_EXTRACT_FAILED', step: 'extract',
  })
})

it.skipIf(process.platform !== 'darwin')('builds a private macOS job and refuses to replace a different version', async () => {
  const home = mkdtempSync(join(tmpdir(), 'ocean-mac-'))
  onTestFinished(() => { rmSync(home, { recursive: true, force: true }) })
  const scripts = macHostScripts('1.1.8', 'https://example.com')
  const contents = join(home, scripts.directory, 'Ocean.app/Contents')
  const bin = join(contents, 'Resources/runtime/cli/bin')
  mkdirSync(join(home, '.ocean-server/macos'), { recursive: true, mode: 0o700 })
  mkdirSync(bin, { recursive: true })
  writeFileSync(join(contents, 'Info.plist'), JSON.stringify({ CFBundleShortVersionString: '1.1.8', CFBundleIdentifier: 'app.ocean.chat' }))
  writeFileSync(join(bin, 'ocean'), '#!/bin/sh\nexit 1\n', { mode: 0o700 })
  writeFileSync(join(bin, 'tailscale'), '#!/bin/sh\nexit 1\n', { mode: 0o700 })
  const env = ['-i', 'HOME=' + home, 'PATH=/usr/bin:/bin', '/bin/sh', '-s']
  const setup = scripts.start(9443).replaceAll('export PATH=', 'export PATH="' + bin + '":')
    .replaceAll('launchctl print', 'false').replaceAll('launchctl bootstrap', 'exit 17 #')
  expect(setup).not.toContain('launchctl bootstrap')
  expect((await original('/usr/bin/env', env, undefined, setup + '\n')).status).toBe(17)
  const root = join(home, '.ocean-server/macos')
  const plist = join(root, 'host.plist')
  const args = await original('/usr/bin/plutil', ['-extract', 'ProgramArguments', 'json', '-o', '-', plist])
  expect(JSON.parse(args.stdout)).toEqual([
    join(bin, 'ocean'), 'serve', '--tailscale-serve', '--tailscale-serve-port', '9443', '--tailscale-command', join(bin, 'tailscale'),
    '--port', '0', '--device-admin-socket', join(root, 'admin.sock'),
  ])
  writeFileSync(join(root, 'version'), '1.2.0')
  expect((await original('/usr/bin/env', env, undefined, setup + '\n')).status).toBe(41)
  expect(readFileSync(join(root, 'version'), 'utf8')).toBe('1.2.0')
})
