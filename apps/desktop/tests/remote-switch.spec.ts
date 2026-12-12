/** Release switches execute real local shell scripts and synthetic Hosts in a private home. */
import { execFile, spawn, spawnSync } from 'node:child_process'
import { constants, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { gte, valid } from 'semver'
import { expect, it, onTestFinished } from 'vitest'
import { REMOTE_SWITCH } from '../src/remote-switch.ts'

const execute = promisify(execFile)
const nodeRelative = 'resources/runtime/primary-runtime/dependencies/node/bin/node'
const cliRelative = 'resources/ocean/node_modules/@ocean/ocean-desktop-host/lib/cli.js'

function fixture() {
  // Leave room for /.ocean-server/run/admin.sock under macOS per-user temporary paths.
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'osw-')))
  const root = join(home, '.ocean-server')
  const data = join(home, '.ocean')
  const bin = join(home, 'bin')
  const owners = join(home, 'children')
  for (const dir of [bin, owners, data, join(root, 'run')]) mkdirSync(dir, { recursive: true })
  writeFileSync(join(data, 'session'), 'old session')
  const executable = (path: string, body: string): void => {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, body, { mode: 0o700 })
  }
  executable(join(bin, 'flock'), '#!/usr/bin/env python3\nimport fcntl,sys\nfcntl.flock(int(sys.argv[-1]),fcntl.LOCK_EX|fcntl.LOCK_NB)\n')
  executable(join(bin, 'setsid'), '#!/usr/bin/env python3\nimport os,sys\nos.setsid();os.execvp(sys.argv[1],sys.argv[1:])\n')
  executable(join(root, 'run/tailscale-ocean'), '#!/bin/sh\ncat "$HOME/mapping.json"\n')
  const env = { PATH: [bin, dirname(process.execPath), '/usr/bin', '/bin', '/sbin'].join(':'), HOME: home }
  const read = (path: string): string => readFileSync(path, 'utf8').trim()
  onTestFinished(async () => {
    for (const id of readdirSync(owners)) {
      const command = await execute('ps', ['-p', id, '-o', 'command=']).catch(() => undefined)
      if (command?.stdout.includes(home)) process.kill(Number(id), 'SIGTERM')
    }
    rmSync(home, { recursive: true, force: true })
  })
  let sequence = 0
  const run = async (version: string, port = 443) => {
    const stage = join(root, `.prepare-${String(++sequence)}`)
    const release = join(stage, 'runtime')
    const node = join(release, nodeRelative)
    mkdirSync(dirname(node), { recursive: true })
    copyFileSync(process.execPath, node, constants.COPYFILE_FICLONE)
    executable(join(release, 'resources/runtime/cli/bin/ocean'), `#!/bin/sh
release=$(cd "$(dirname "$0")/../../../.." && pwd -P)
exec "$release/${nodeRelative}" "$release/${cliRelative}" "$@"`)
    executable(join(release, cliRelative), `
const fs = require('node:fs'), p = require('node:path'), net = require('node:net')
if (process.argv[2] === 'remote-device') process.exit(0)
const home = process.env.HOME, pid = String(process.pid)
const proc = p.join(home, 'proc', pid)
fs.mkdirSync(proc,{recursive:true})
fs.symlinkSync(process.execPath,p.join(proc,'exe'))
fs.writeFileSync(p.join(proc,'cmdline'),process.argv.join('\\x00')+'\\x00')
fs.writeFileSync(p.join(proc,'environ'),'HOME='+home+'\\x00')
const mine=p.join(home,'children',pid)
fs.writeFileSync(mine,'')
process.on('exit',()=>{fs.rmSync(mine,{force:true});fs.rmSync(proc,{recursive:true,force:true})})
process.on('SIGTERM',()=>{const addr=process.argv[process.argv.indexOf('--device-admin-socket')+1]; fs.rmSync(addr,{force:true});process.exit(0)})
if(process.argv.includes('49999')) {
 fs.writeFileSync(p.join(home,'.ocean','session'),'candidate write')
 fs.writeFileSync(p.join(home,'candidate-wrote'),'')
 const fail = setInterval(()=>{if(!fs.existsSync(p.join(home,'hold-failure'))){clearInterval(fail);process.exit(2)}},10)
 return
}
const socket = process.argv[process.argv.indexOf('--device-admin-socket') + 1]
const port = process.argv[process.argv.indexOf('--tailscale-serve-port') + 1]
const tcp = net.createServer()
const admin = net.createServer(s => s.end())
tcp.listen(0, '127.0.0.1', () => admin.listen(socket, () => {
 const local = tcp.address().port
 const authority = 'host.invalid:' + port
 const config = {Web:{[authority]:{Handlers:{'/':{Proxy:'http://127.0.0.1:' + local}}}},TCP:{[port]:{HTTPS:true}}}
 fs.writeFileSync(p.join(home,'mapping.json'),JSON.stringify(config))
 fs.mkdirSync(p.join(home,'proc','net'),{recursive:true})
 fs.mkdirSync(p.join(proc,'net'),{recursive:true})
 fs.mkdirSync(p.join(proc,'fd'),{recursive:true})
 fs.symlinkSync('socket:[101]',p.join(proc,'fd','1'))
 fs.symlinkSync('socket:[102]',p.join(proc,'fd','2'))
 fs.writeFileSync(p.join(home,'proc','net','unix'),'0: 0 0 00010000 0 0 101 '+socket+'\\n')
 fs.writeFileSync(p.join(proc,'net','tcp'),'table\\n0: 0100007F:'+local.toString(16).toUpperCase().padStart(4,'0')+' 0 0A 0 0 0 0 0 102\\n')
 const wait = setInterval(()=> {
 if (fs.existsSync(p.join(home,'gate'))) return
 clearInterval(wait)
 console.log('ocean serve: https://host.invalid/')
 },10)
}))
process.on('SIGTERM',()=>admin.close())
setInterval(()=>{},60000)
`)
    let program = REMOTE_SWITCH
    if (process.platform === 'darwin') {
      // macOS has neither Linux procfs nor pidfds. These files describe only the fixture process.
      program = program.replace(/birth\(\) \{[\s\S]*?\n\}/u, 'birth() { printf "fixture:%s" "$1"; }')
        .replace(/boot = Path[^]*?if boot \+ ":" \+ start != expected_birth:/u, 'if "fixture:" + str(pid) != expected_birth:')
        .replaceAll('/proc/', home + '/proc/')
        .replace('fd = os.pidfd_open(pid)', 'fd = pid')
        .replace('signal.pidfd_send_signal(fd, signal.SIGTERM)', 'os.kill(fd, signal.SIGTERM)')
        .replace('os.close(os.pidfd_open(os.getpid())); assert hasattr(signal, "pidfd_send_signal")', 'pass')
    }
    const eligible = ' ' + [version, ...readdirSync(root).filter(value => valid(value) !== null && gte(version, value))].join(' ') + ' '
    const options = { env: { ...env, root, stage, eligible, target: join(root, version), port: String(port), pinned: 'yes' }, timeout: 25_000 }
    try {
      return await execute('/bin/sh', ['-c', program], options)
    } catch (error) {
      if (error instanceof Error && 'stderr' in error && typeof error.stderr === 'string') throw new Error(error.stderr, { cause: error })
      throw error
    }
  }
  return { root, home, data, read, run }
}

it.skipIf(process.platform === 'win32')('reuses the live Host and restores its exact executable and port after a failed same-release switch', async () => {
  const f = fixture()
  await f.run('1.0.0')
  const pid = f.read(join(f.root, 'serve.pid'))
  await f.run('1.0.0')
  expect(f.read(join(f.root, 'serve.pid'))).toBe(pid)
  await expect(f.run('1.0.0', 49999)).rejects.toThrow('Host did not reach readiness')
  expect(f.read(join(f.data, 'session'))).toBe('candidate write')
  expect(f.read(join(f.root, 'serve.log'))).toContain('https://host.invalid/')
  expect(f.read(join(f.root, 'serve.pid'))).not.toBe(pid)
  expect(existsSync(join(f.root, 'run/pending-switch'))).toBe(false)
}, 35_000)

it.skipIf(process.platform === 'win32')('preserves a concurrent Session and device revocation after a candidate writes and fails', async () => {
  const f = fixture()
  await f.run('1.0.0')
  writeFileSync(join(f.data, 'device'), 'active')
  writeFileSync(join(f.home, 'hold-failure'), '')
  const attempted = f.run('2.0.0', 49999).then(() => undefined, (error: unknown) => error)
  await expect.poll(() => existsSync(join(f.home, 'candidate-wrote')), { timeout: 10_000 }).toBe(true)
  const sibling = spawnSync(process.execPath, ['-e', 'const fs=require("node:fs");fs.writeFileSync("device", "revoked");fs.writeFileSync("other-session", "saved")'],
    { cwd: f.data, env: { HOME: f.home } })
  expect(sibling.status).toBe(0)
  rmSync(join(f.home, 'hold-failure'))
  const failure = await attempted
  expect(failure instanceof Error ? failure.message : '').toContain('Current data preserved')
  expect(f.read(join(f.data, 'session'))).toBe('candidate write')
  expect(f.read(join(f.data, 'other-session'))).toBe('saved')
  expect(f.read(join(f.data, 'device'))).toBe('revoked')
  expect(existsSync(join(f.root, 'serve.pid'))).toBe(false)
  expect(existsSync(join(f.root, '1.0.0', cliRelative))).toBe(true)
  const [, , previous, backup] = f.read(join(f.root, 'run/pending-switch')).split('\n')
  expect(previous).toBe(join(f.root, '1.0.0'))
  expect(f.read(join(backup!, 'original/session'))).toBe('old session')
  expect(f.read(join(backup!, 'original/device'))).toBe('active')
  await expect(f.run('2.0.0')).rejects.toThrow('interrupted switch needs recovery')
}, 35_000)

it.skipIf(process.platform === 'win32')('a competing switch leaves the first owner alone and a reused PID leaves the unrelated child running', async () => {
  const f = fixture()
  writeFileSync(join(f.home, 'gate'), '')
  const starting = f.run('1.0.0')
  await expect.poll(() => existsSync(join(f.root, 'serve.pid')), { timeout: 10_000 }).toBe(true)
  await expect(f.run('2.0.0')).rejects.toThrow('Another Host setup is active')
  rmSync(join(f.home, 'gate'))
  await starting
  const actualPid = f.read(join(f.root, 'serve.pid'))
  const receipt = f.read(join(f.root, 'run/owner'))
  writeFileSync(join(f.root, 'run/owner'), `${actualPid} different-birth 443\n`)
  await expect(f.run('2.0.0')).rejects.toThrow('recorded Host process has been replaced')
  writeFileSync(join(f.root, 'run/owner'), receipt)
  const other = spawn('/bin/sleep', ['30'])
  onTestFinished(() => { other.kill() })
  writeFileSync(join(f.root, 'serve.pid'), String(other.pid))
  await expect(f.run('2.0.0')).rejects.toThrow('Cannot verify the previous Host owner')
  expect(other.exitCode).toBeNull()
  expect(other.signalCode).toBeNull()
}, 35_000)

it.skipIf(process.platform === 'win32')('upgrades a stopped managed release and retains the pre-upgrade Session', async () => {
  const f = fixture()
  await f.run('1.0.0')
  const pid = f.read(join(f.root, 'serve.pid'))
  process.kill(Number(pid), 'SIGTERM')
  await expect.poll(() => existsSync(join(f.home, 'children', pid)), { timeout: 10_000 }).toBe(false)
  await f.run('2.0.0')
  expect(f.read(join(f.root, 'run/active-release'))).toBe(join(f.root, '2.0.0'))
  expect(f.read(join(f.data, 'session'))).toBe('old session')
  const backup = readdirSync(f.home).find(name => name.startsWith('.ocean.rollback.'))
  expect(f.read(join(f.home, backup!, 'original/session'))).toBe('old session')
  expect(existsSync(join(f.root, '1.0.0', cliRelative))).toBe(true)
  const upgradedPid = f.read(join(f.root, 'serve.pid'))
  await expect(f.run('1.0.0')).rejects.toThrow('restore a compatible stopped backup before downgrading')
  expect(f.read(join(f.root, 'serve.pid'))).toBe(upgradedPid)
  await f.run('2.1.0')
  expect(f.read(join(f.root, 'run/active-release'))).toBe(join(f.root, '2.1.0'))
  expect(f.read(join(f.data, 'session'))).toBe('old session')
}, 35_000)

it.skipIf(process.platform === 'win32')('preserves the Host and a competing public mapping before attempting to signal its owner', async () => {
  const f = fixture()
  await f.run('1.0.0')
  const pid = f.read(join(f.root, 'serve.pid'))
  const mapping = JSON.stringify({ Web: { 'host.invalid:443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:1' } } } }, TCP: { 443: { HTTPS: true } } })
  writeFileSync(join(f.home, 'mapping.json'), mapping)
  await expect(f.run('2.0.0')).rejects.toThrow()
  expect(f.read(join(f.root, 'serve.pid'))).toBe(pid)
  expect(existsSync(join(f.home, 'children', pid))).toBe(true)
  expect(f.read(join(f.home, 'mapping.json'))).toBe(mapping)
  expect(existsSync(join(f.root, '2.0.0'))).toBe(false)
  expect(existsSync(join(f.root, 'run/pending-switch'))).toBe(false)
}, 35_000)
