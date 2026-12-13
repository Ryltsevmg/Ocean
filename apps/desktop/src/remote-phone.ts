/** Local-only phone invitations issued by the running Ocean device administrator. */
import { lstat } from 'node:fs/promises'
import { request } from 'node:http'
import { dirname, isAbsolute } from 'node:path'
import { parsePairing } from '@ocean/ocean-client-connection/device'
import { encode } from 'uqr'
import { z } from 'zod'

const reply = z.object({ result: z.object({
  address: z.string().max(2048), grant: z.string(), expiresAt: z.number().int(),
}) })

/**
 * Request a two-minute session invitation over an owner-only socket. No renderer chooses the socket or rights.
 * @param socketPath - Local administrator endpoint of the server sharing its HTTPS address.
 * @param shareProjects - Include workspace and file reads for a shared Desktop.
 * @returns QR modules, public URL and expiry, or undefined when no usable invitation was issued.
 */
export async function phoneCode(socketPath: string, shareProjects = false): Promise<{
  rows: boolean[][]
  address: string
  expiresAt: number
} | undefined> {
  const uid = process.getuid?.()
  if (uid === undefined || !isAbsolute(socketPath)) return undefined
  try {
    const [dir, socket] = await Promise.all([lstat(dirname(socketPath)), lstat(socketPath)])
    if (!dir.isDirectory() || dir.uid !== uid || (dir.mode & 0o077) !== 0 || !socket.isSocket() || socket.uid !== uid) return undefined
    const response = await new Promise<import('node:http').IncomingMessage>((resolve, reject) => {
      const req = request({ method: 'POST', socketPath, path: '/', agent: false, signal: AbortSignal.timeout(5000),
        headers: { 'content-type': 'application/json' } }, resolve)
      req.once('error', reject)
      req.end(JSON.stringify({ action: 'pair', label: 'Ocean Mobile', ttlSeconds: 120, scopes: ['sessions:read', 'sessions:write', ...shareProjects ? ['files:read'] : []] }))
    })
    if (response.statusCode !== 200) { response.destroy(); return undefined }
    let body = ''
    response.setEncoding('utf8')
    const chunks: AsyncIterable<string> = response
    for await (const chunk of chunks) {
      body += chunk
      if (body.length > 8192) return undefined
    }
    const { result } = reply.parse(JSON.parse(body))
    const link = parsePairing(`${result.address}#pair=${result.grant}`)
    if (!link || result.expiresAt <= Date.now()) return undefined
    return { address: link.address, expiresAt: result.expiresAt,
      rows: encode(`${link.address}#pair=${link.secret}`, { border: 4, ecc: 'L' }).data }
  } catch (_error) {
    // Administrator errors and malformed replies may contain the grant. The dialog offers recovery without diagnostics.
    return undefined
  }
}
