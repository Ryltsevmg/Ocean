/** Pending interaction metadata over the built, authenticated Host mux. */
import { SessionId } from '@ocean/ocean-session'
import type { PendingInteractionFrame } from '@ocean/ocean-api-session-controller'
import type {} from '@ocean/ocean-user-approval'
import { expect, it, onTestFinished } from 'vitest'
import { authenticateWebHost } from '../../desktop/src/web-document.ts'
import { launchWebScaffold, webSnapshotMode } from './scaffold.ts'
import { requireBuilt } from './support.ts'

async function bounded<T>(promise: Promise<T>, label: string, deadline: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([promise, new Promise<never>((_, reject) => {
      timer = setTimeout(() => { reject(new Error(`timed out waiting for ${label}`)) }, Math.max(0, deadline - performance.now()))
    })])
  } finally { clearTimeout(timer) }
}

it.skipIf(webSnapshotMode() !== 'replay')('streams pending interaction identities over the built authenticated mux', async () => {
  const scaffold = await launchWebScaffold()
  onTestFinished(() => scaffold.close())
  const { ctx } = scaffold
  const { agentEvents } = requireBuilt('@ocean/ocean-agent') as typeof import('@ocean/ocean-agent')
  const { openDeviceStreamSocket, RemoteStreamMuxClient } = requireBuilt('@ocean/ocean-api-gateway/device') as typeof import('@ocean/ocean-api-gateway/device')
  const cookie = await authenticateWebHost(scaffold.authenticatedUrl)
  const socketUrl = new URL('/api/remote.mux', scaffold.baseUrl)
  socketUrl.protocol = 'ws:'
  const mux = new RemoteStreamMuxClient(() => openDeviceStreamSocket(socketUrl, cookie))
  const streamAbort = new AbortController()
  const approval = new AbortController()
  const creation = new AbortController()
  const deadline = performance.now() + 180_000
  mux.start()
  const iterator = mux.open('pendingInteractions/observe', { args: {} }, streamAbort.signal) as AsyncGenerator<PendingInteractionFrame, undefined>
  let reading: ReturnType<typeof iterator.next> | undefined
  let decision: Promise<unknown> | undefined
  const creating = ctx.agents.create({ sessionId: SessionId('pending-interaction-loader'), meta: { cwd: scaffold.workspaceCwd }, signal: creation.signal })
  try {
    const baseline = await bounded(iterator.next(), 'pending interaction baseline', deadline)
    expect(baseline).toEqual({ done: false, value: { type: 'baseline', entries: [] } })
    const { agent } = await bounded(creating, 'Agent creation', deadline)
    reading = iterator.next()
    decision = agentEvents(ctx, agent).waterfall('approval/request', { toolName: 'private-fixture', signal: approval.signal }, () => Promise.resolve('unavailable'))
    const added = await bounded(reading, 'pending interaction addition', deadline)
    expect(added.done).toBe(false)
    if (added.done === true || added.value.type !== 'added') throw new Error('pending interaction addition frame missing')
    expect(added.value).toEqual({
      type: 'added',
      entry: { id: expect.any(String) as string, sessionId: agent.session.id, kind: 'approval' },
    })
    const id: string = added.value.entry.id
    reading = iterator.next()
    approval.abort(new Error('fixture approval cancelled'))
    await expect(bounded(decision, 'approval cancellation', deadline)).rejects.toThrow('fixture approval cancelled')
    expect(await bounded(reading, 'pending interaction removal', deadline)).toEqual({ done: false, value: { type: 'removed', id } })
  } finally {
    creation.abort(); approval.abort(); streamAbort.abort()
    await bounded(Promise.allSettled([creating, ...(reading === undefined ? [] : [reading]), ...(decision === undefined ? [] : [decision]), iterator.return(undefined)]), 'pending cleanup', performance.now() + 120_000)
    await mux.close()
  }
}, 480_000)
