/** Pending approval invalidates Session state through the shipped Web Loader tree. */
import { SessionId } from '@ocean/ocean-session'
import type {} from '@ocean/ocean-user-approval'
import { expect, it, onTestFinished } from 'vitest'
import { launchWebScaffold, webSnapshotMode } from './scaffold.ts'
import { requireBuilt } from './support.ts'

async function bounded<T>(promise: Promise<T>, label: string, deadline: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => { reject(new Error(`timed out waiting for ${label}`)) }, Math.max(0, deadline - performance.now()))
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

// The outer budget covers scaffold boot, one lane-sized operation deadline, and bounded cancellation cleanup.
it.skipIf(webSnapshotMode() !== 'replay')('observes pending approval arrival and removal without a Session event', async () => {
  const scaffold = await launchWebScaffold()
  onTestFinished(() => scaffold.close())
  const { ctx } = scaffold
  const { agentEvents } = requireBuilt('@ocean/ocean-agent') as typeof import('@ocean/ocean-agent')
  const sessionId = SessionId('pending-state-loader')
  const deadline = performance.now() + 180_000
  const creation = new AbortController()
  const creating = ctx.agents.create({ sessionId, meta: { cwd: scaffold.workspaceCwd }, signal: creation.signal })
  const observation = new AbortController()
  const approval = new AbortController()
  const states = ctx.sessionController.observeState({ sessionId }, observation.signal)[Symbol.asyncIterator]()
  let stateRead: ReturnType<typeof states.next> | undefined
  let decision: Promise<unknown> | undefined
  try {
    const { agent } = await bounded(creating, 'Agent creation', deadline)
    stateRead = states.next()
    const initial = await bounded(stateRead, 'initial Session state', deadline)
    if (initial.done) throw new Error('Session state ended before its baseline')
    expect(initial.value.pendingInput).toEqual([])
    const events = agent.session.snapshotEvents()
    stateRead = states.next()
    decision = agentEvents(ctx, agent).waterfall(
      'approval/request', { toolName: 'fixture', signal: approval.signal },
      () => Promise.resolve('unavailable'),
    )
    const prematureDecision = decision.then(
      (outcome) => { throw new Error(`approval settled before its pending state: ${String(outcome)}`) },
      (error: unknown) => { throw new Error('approval failed before its pending state', { cause: error }) },
    )
    expect(await bounded(Promise.race([stateRead, prematureDecision]), 'pending approval state', deadline))
      .toEqual({ done: false, value: { ...initial.value, pendingInput: ['approval'] } })
    expect(agent.session.snapshotEvents()).toEqual(events)

    stateRead = states.next()
    approval.abort(new Error('fixture approval cancelled'))
    await expect(bounded(decision, 'approval cancellation', deadline)).rejects.toThrow('fixture approval cancelled')
    expect(await bounded(stateRead, 'approval removal state', deadline)).toEqual({ done: false, value: initial.value })
    expect(agent.session.snapshotEvents()).toEqual(events)
  } finally {
    creation.abort(new Error('fixture cleanup'))
    approval.abort(new Error('fixture cleanup'))
    observation.abort()
    await bounded(Promise.allSettled([
      creating,
      ...(stateRead === undefined ? [] : [stateRead]),
      ...(decision === undefined ? [] : [decision]),
      ...(states.return === undefined ? [] : [states.return()]),
    ]), 'pending-state cleanup', performance.now() + 120_000)
  }
}, 480_000)
