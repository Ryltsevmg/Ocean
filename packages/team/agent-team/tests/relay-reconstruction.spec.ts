import { describe, expect, it } from 'vitest'
import { SessionId } from '@ocean/ocean-session'
import { TeamOperationId } from '../src/types.ts'
import type { TeamUserIntentSnapshot } from '../src/types.ts'
import { buildIntentReconstruction, installIntentReconstruction } from '../src/relay.ts'
import type { TeamProjectionState } from '../src/projection.ts'

function intent(over: Partial<TeamUserIntentSnapshot> = {}): TeamUserIntentSnapshot {
  return {
    operationId: TeamOperationId('relay-op-1'),
    childId: SessionId('child-a'),
    text: 'fix the flake first',
    ...over,
  }
}

function state(over: Partial<TeamProjectionState> = {}): TeamProjectionState {
  return {
    intents: [],
    materializedIntents: [],
    ...over,
  } as TeamProjectionState
}

type PreStepListener = (input: { agent: { session: { header: { origin?: string } } } }, next: () => Promise<{
  kind: string
  messages?: unknown[]
}>) => Promise<{ kind: string; messages?: unknown[] }>

function installed(state: TeamProjectionState): PreStepListener {
  let listener: PreStepListener | undefined
  const projection = { stateOf: () => state }
  installIntentReconstruction({
    on: (_event: string, handler: unknown) => {
      listener = handler as PreStepListener
      return () => undefined
    },
  } as never, projection as never)
  expect(listener).toBeDefined()
  return listener!
}

describe('Team relay intent reconstruction', () => {
  it('names a named member and falls back to the member id when no name was captured', () => {
    const named = buildIntentReconstruction(intent({ childName: 'worker-a' }))
    expect(named.source).toMatchObject({
      kind: 'team-user-intent', form: 'notice',
      summary: 'User asked to send teammate worker-a a message',
      operationId: 'relay-op-1', childId: 'child-a',
    })
    expect(named.content).toEqual([{ type: 'text', text: 'User asked to send teammate worker-a a message: fix the flake first' }])

    const unnamed = buildIntentReconstruction(intent())
    expect(unnamed.source).toMatchObject({ summary: 'User asked to send teammate child-a a message' })
    expect(unnamed.content).toEqual([{ type: 'text', text: 'User asked to send teammate child-a a message: fix the flake first' }])
  })

  it('passes the step through untouched for non-enter decisions and subagent origins', async () => {
    const listener = installed(state({ intents: [intent()] }))
    const passthrough = { kind: 'skipped', messages: [] }
    const decision = await listener({ agent: { session: { header: {} } } }, async () => passthrough)
    expect(decision).toBe(passthrough)

    const subagent = await listener(
      { agent: { session: { header: { origin: 'subagent' } } } },
      async () => ({ kind: 'enter', messages: [] }),
    )
    expect(subagent).toEqual({ kind: 'enter', messages: [] })
  })

  it('keeps the step untouched while the projection failed or nothing is pending', async () => {
    const failed = installed(state({ failure: 'damaged team fact', intents: [intent()] }))
    const decision = await failed({ agent: { session: { header: {} } } }, async () => ({ kind: 'enter', messages: [] }))
    expect(decision).toEqual({ kind: 'enter', messages: [] })

    const materialized = installed(state({
      intents: [intent()],
      materializedIntents: [TeamOperationId('relay-op-1')],
    }))
    const unchanged = await materialized({ agent: { session: { header: {} } } }, async () => ({ kind: 'enter', messages: [] }))
    expect(unchanged).toEqual({ kind: 'enter', messages: [] })
  })

  it('reconstructs only the intents the conversation has not materialized yet', async () => {
    const listener = installed(state({
      intents: [intent(), intent({ operationId: TeamOperationId('relay-op-2'), childId: SessionId('child-b'), text: 'second' })],
      materializedIntents: [TeamOperationId('relay-op-1')],
    }))
    const decision = await listener({ agent: { session: { header: {} } } }, async () => ({ kind: 'enter', messages: [] }))
    expect(decision.kind).toBe('enter')
    expect(decision.messages).toHaveLength(1)
    expect(JSON.stringify(decision.messages?.[0])).toContain('User asked to send teammate child-b a message: second')
  })
})
