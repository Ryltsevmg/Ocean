/** Session admission and provider replay assertions shared by Web tests and packaged Desktop qualification. */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SessionEventsPage, SessionState, SessionWaitValue } from '@ocean/ocean-api-session-controller'
import { finishModelResponse, hostRpc, RestartableServer, type HostCarrier, type HostRpc } from './restart-host.ts'

/** Crash points relative to externally observable acknowledgements. */
export const promptRecoveryCuts = ['first-ack', 'duplicate-ack', 'provider-received', 'stop-before-resume'] as const

/**
 * Kill the selected Host at a confirmed milestone and verify its journal, queue and provider calls after cold restart.
 * @param cut - Observable milestone immediately preceding forced termination.
 * @param carrier - Assembled Desktop executable and CLI entry, or the source checkout's built CLI when omitted.
 */
export async function verifyPromptRecovery(cut: typeof promptRecoveryCuts[number], carrier?: HostCarrier): Promise<void> {
  const world = await mkdtemp(join(tmpdir(), 'ocean-prompt-restart-'))
  const firstPost = Promise.withResolvers<undefined>()
  const expectedPosts = cut === 'provider-received' ? 2 : 3
  const lastPost = Promise.withResolvers<undefined>()
  const requests: string[] = []
  let restarted = false
  const model = createServer((request, response) => {
    let raw = ''
    request.setEncoding('utf8').on('data', (chunk: string) => { raw += chunk })
    request.once('end', () => {
      const body = JSON.parse(raw) as { tools?: readonly object[] }
      if ((body.tools?.length ?? 0) > 0) {
        requests.push(raw)
        firstPost.resolve(undefined)
        if (requests.length === expectedPosts) lastPost.resolve(undefined)
        if (!restarted) return
      }
      finishModelResponse(response)
    })
  })
  let server: RestartableServer | undefined
  try {
    const port = await new Promise<number>((resolve, reject) => {
      model.once('error', reject)
      model.listen(0, '127.0.0.1', () => {
        const address = model.address()
        if (address === null || typeof address === 'string') reject(new Error('Model fixture did not listen'))
        else resolve(address.port)
      })
    })
    server = new RestartableServer(world, 'http://127.0.0.1:' + String(port), carrier)
    const before = await hostRpc(await server.start(0))
    const { sessionId } = await before<{ sessionId: string }>('session/create', { request: { cwd: world, agentPreset: 'minimal' } })
    const prompt = (text: string) => ({
      sessionId, requestId: randomUUID(), mode: 'queue', content: [{ type: 'text', text }],
    })
    const input = (rpc: HostRpc, request: ReturnType<typeof prompt>) =>
      rpc<{ accepted: boolean }>('session/prompt', { request })
    const active = prompt('first prompt before restart')
    const head = prompt('queued alpha before restart')
    const queued = prompt('queued beta before restart')
    assert.deepEqual(await input(before, active), { accepted: true })
    await waitForPost(firstPost.promise, cut)
    if (cut !== 'provider-received') {
      assert.deepEqual(await input(before, head), { accepted: true })
      assert.deepEqual(await input(before, queued), { accepted: true })
      if (cut === 'duplicate-ack') assert.deepEqual(await input(before, queued), { accepted: true })
    }
    if (cut === 'stop-before-resume') {
      assert.deepEqual(await before('session/cancel', { request: { sessionId } }), { accepted: true })
      assert.equal((await before<SessionWaitValue>('session/wait', { request: { sessionId } })).reason, 'idle')
      assert.equal(requests.length, 1)
      assert.deepEqual(await input(before, queued), { accepted: true })
    }
    await server.stop('SIGKILL')
    restarted = true
    const after = await hostRpc(await server.start(0))
    const events = () => after<SessionEventsPage>('session/events', { request: { address: { kind: 'session', sessionId } } })
    const cold = await events()
    const next = prompt('new prompt after restart')
    if (cut === 'provider-received') {
      await assert.rejects(input(after, active), { code: 'session/prompt-outcome-unknown' })
      assert.equal(requests.length, 1)
      assert.deepEqual(await input(after, next), { accepted: true })
    } else {
      assert.equal(insertionCount(cold, head.requestId), 1)
      assert.equal(insertionCount(cold, queued.requestId), 1)
      assert.deepEqual(await input(after, queued), { accepted: true })
      const state = await after<SessionState>('session/state', { request: { sessionId } })
      assert.equal(state.running, false)
      assert.ok(state.queue)
      assert.deepEqual(state.queue.map(item => item.rpcId), [head.requestId, queued.requestId])
      assert.equal(requests.length, 1)
      assert.deepEqual(await after('session/updateQueue', {
        request: { sessionId, itemId: state.queue[1]?.id, action: { kind: 'resume' } },
      }), { accepted: true })
    }
    await waitForPost(lastPost.promise, cut)
    assert.equal((await after<SessionWaitValue>('session/wait', { request: { sessionId } })).reason, 'idle')
    assert.equal(requests.length, expectedPosts)
    const completed = await events()
    if (cut === 'provider-received') {
      assert.ok(requests.at(-1)?.includes(next.content[0]!.text))
      assert.equal(insertionCount(completed, next.requestId), 1)
    } else {
      assert.ok(requests[1]?.includes(head.content[0]!.text))
      assert.ok(!requests[1]?.includes(queued.content[0]!.text))
      assert.ok(requests[2]?.includes(queued.content[0]!.text))
      assert.equal(insertionCount(completed, head.requestId), 1)
      assert.equal(insertionCount(completed, queued.requestId), 1)
    }
  } finally {
    try { await server?.stop() }
    finally {
      try {
        await new Promise<void>((resolve) => {
          model.close(() => { resolve() })
          model.closeAllConnections()
        })
      } finally { await rm(world, { recursive: true, force: true }) }
    }
  }
}

async function waitForPost(post: Promise<void>, cut: string): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => { reject(new Error('No model POST at ' + cut)) }, 30_000)
  })
  try { await Promise.race([post, timeout]) }
  finally { clearTimeout(timer) }
}

function insertionCount(page: SessionEventsPage, requestId: string): number {
  let count = 0
  for (const { event } of page.records) {
    if (event.type !== 'agent/inbox/spliced') continue
    const data = event.data
    assert.ok(data !== null && typeof data === 'object' && 'inserted' in data && Array.isArray(data.inserted))
    for (const message of data.inserted) {
      assert.ok(message !== null && typeof message === 'object' && 'source' in message)
      const source = message.source
      if (source !== null && typeof source === 'object' && 'rpcId' in source && source.rpcId === requestId) count++
    }
  }
  return count
}
