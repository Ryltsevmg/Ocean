/** Local HTTP commands over a Unix socket inside an owner-only directory. */
import { constants } from 'node:fs'
import { lstat, open, unlink } from 'node:fs/promises'
import { createConnection } from 'node:net'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { dirname, isAbsolute } from 'node:path'
import { tryLockExclusive } from '@deepseek-ai/node-addon-system/flock'
import { z } from 'zod'
import { DEVICE_SCOPES } from './device-scopes.ts'
import { pairingPassword } from './device-pairing-password.ts'
import { deviceId } from './device-tokens.ts'
import { DeviceAdministrationError } from './rpc-host.ts'

const scopes = z.array(z.enum(DEVICE_SCOPES)).min(1).max(DEVICE_SCOPES.length).optional()
const command = z.discriminatedUnion('action', [
  z.object({ action: z.literal('list') }),
  z.object({ action: z.literal('create'), label: z.string().trim().min(1).max(128), scopes }),
  z.object({ action: z.literal('pair'), label: z.string().trim().min(1).max(128), scopes, ttlSeconds: z.number().int().min(30).max(3_600).optional() }),
  z.object({ action: z.literal('password'), password: pairingPassword.nullable() }),
  z.object({ action: z.literal('revoke'), id: deviceId }),
  z.object({ action: z.literal('rotate'), id: deviceId }),
])

type DeviceAdminCommand = z.infer<typeof command>

/** A refused connection leaves an inode after its owning process dies. */
async function removeDeadSocket(path: string, uid: number): Promise<void> {
  const identity = () => lstat(path, { bigint: true }).catch((error: unknown) => {
    /* v8 ignore start -- the lock on the longer sibling path opens first, so an unreadable directory
     * or over-long name already failed; only an I/O fault remains. */
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
    /* v8 ignore stop */
  })
  const socket = await identity()
  if (!socket?.isSocket() || socket.uid !== BigInt(uid)) return
  const refused = await new Promise<boolean>((resolve, reject) => {
    const probe = createConnection(path)
    probe.setTimeout(5_000, () => { probe.destroy(new Error('device administration socket owner did not answer')) })
    probe.once('connect', () => { probe.destroy(); resolve(false) })
    probe.once('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'ECONNREFUSED' || error.code === 'ENOENT') resolve(true)
      else reject(error)
    })
  })
  if (!refused) return
  const current = await identity()
  if (current?.ino === socket.ino && current.dev === socket.dev) await unlink(path)
}

/**
 * Start a local-only administrator endpoint. A kernel lock excludes other owners through shutdown.
 * Recovery removes only a refused, unchanged socket in the private directory.
 * @param path - Absolute socket path in an existing directory accessible only to its owner.
 * @param dispatch - Host operation returning only after its work has settled.
 * @returns An idempotent disposer that stops admission and waits for accepted replies.
 */
export async function listenDeviceAdmin(
  path: string, dispatch: (value: DeviceAdminCommand) => Promise<unknown>,
): Promise<() => Promise<void>> {
  const uid = process.getuid?.()
  if (uid === undefined || !isAbsolute(path)) throw new Error('device administration requires an absolute Unix socket path')
  const parent = await lstat(dirname(path))
  if (!parent.isDirectory() || parent.uid !== uid || (parent.mode & 0o077) !== 0) {
    throw new Error('device administration requires a directory owned by this user with no group or other access')
  }
  const pending = new Set<Promise<void>>()
  let accepting = true
  const server = createServer({ requestTimeout: 5_000, headersTimeout: 5_000 }, (req, res) => {
    if (!accepting) { res.writeHead(503); res.end(); return }
    const job = serve(req, res, dispatch).catch(() => { res.destroy() })
    pending.add(job)
    void job.then(() => { pending.delete(job) })
  })
  server.on('connection', (socket) => {
    socket.setTimeout(5_000, () => { socket.destroy() })
  })
  const lock = await open(`${path}.lock`, constants.O_RDWR | constants.O_CREAT | constants.O_NOFOLLOW, 0o600)
  try {
    const record = await lock.stat()
    if (!record.isFile() || record.uid !== uid) throw new Error('device administration requires an owner-held lock file')
    await tryLockExclusive(lock.fd).catch((error: unknown) => {
      const code = (error as NodeJS.ErrnoException).code
      if (code === 'EAGAIN' || code === 'EWOULDBLOCK') {
        throw Object.assign(new Error('device administration socket already in use'), { code: 'EADDRINUSE' })
      }
      throw error
    })
    await removeDeadSocket(path, uid)
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(path, () => {
        server.removeListener('error', reject)
        resolve()
      })
    })
  } catch (error) {
    await lock.close()
    throw error
  }
  let closing: Promise<void> | undefined
  return () => {
    if (closing !== undefined) return closing
    accepting = false
    closing = (async () => {
      const closed = new Promise<void>((resolve, reject) => {
        server.close((error) => { if (error === undefined) resolve(); else reject(error) })
      })
      try {
        await Promise.all(pending)
        server.closeIdleConnections()
        await closed
      } finally {
        // The lock inode remains for the next owner.
        await lock.close()
      }
    })()
    return closing
  }
}

async function serve(req: IncomingMessage, res: ServerResponse, dispatch: (value: DeviceAdminCommand) => Promise<unknown>): Promise<void> {
  const reply = (status: number, value: unknown): void => {
    if (res.destroyed) return
    res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
    res.end(JSON.stringify(value))
  }
  if (req.method !== 'POST' || req.url !== '/' || req.headers.origin !== undefined) {
    reply(404, { error: 'unsupported request' })
    return
  }
  let input: unknown
  try {
    const chunks: Buffer[] = []
    let bytes = 0
    for await (const chunk of req) {
      /* v8 ignore next -- node:http IncomingMessage always yields Buffer chunks; no object-mode stream reaches this server. */
      if (!Buffer.isBuffer(chunk)) throw new Error('expected raw bytes')
      bytes += chunk.length
      if (bytes > 1024) {
        req.destroy()
        return
      }
      chunks.push(chunk)
    }
    input = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch (_error) {
    // Invalid or interrupted JSON is not dispatched.
    reply(400, { error: 'invalid command' })
    return
  }
  const parsed = command.safeParse(input)
  if (!parsed.success) {
    reply(400, { error: 'invalid command' })
    return
  }
  req.socket.setTimeout(0)
  try {
    reply(200, { result: await dispatch(parsed.data) })
  } catch (error) {
    // A committed write may have preceded a teardown failure.
    reply(500, { error: {
      code: 'DEVICE_ADMIN_FAILED',
      message: 'Device administration failed. Inspect the device state before retrying.',
      durableOutcome: error instanceof DeviceAdministrationError ? error.durableOutcome : 'unknown',
      liveCleanup: error instanceof DeviceAdministrationError ? error.liveCleanup : 'failed',
    } })
  }
}
