import SessionProjectionRegistry from '@ocean/ocean-session-projection'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry from '@ocean/ocean-agent'
import type { Agent } from '@ocean/ocean-agent'
import { unsupportedModel, unsupportedInbox } from '@ocean/ocean-agent-loop-testkit'
import SessionStore, { SessionId } from '@ocean/ocean-session'
import type { Session } from '@ocean/ocean-session'
import type {} from '@ocean/ocean-workspace'
import { describe, expect, it, vi } from 'vitest'
import { ArchivedSessionGate, SideChatArchiveAdmission } from '../src/archived-session-gate.ts'

interface Harness {
  ctx: Context
  archived: SessionId[]
}

async function harness(): Promise<Harness> {
  const ctx = new Context()
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(AgentRegistry)
  const archived: SessionId[] = []
  ctx.provide('workspaceRegistry', { get archivedSessionIds() { return archived } } as never)
  await ctx.plugin(ArchivedSessionGate)
  await ctx.plugin(SideChatArchiveAdmission)
  return { ctx, archived }
}

/** A registered idle Agent double: the gate reads only its Session header. */
async function liveAgent(ctx: Context, session: Session): Promise<Agent> {
  const agent: Agent = {
    id: session.id,
    options: {},
    session,
    model: unsupportedModel(),
    inbox: unsupportedInbox(),
    status: 'idle',
    ctx,
    send: () => {},
    followup: () => {},
    steer: () => {},
    inject: () => {},
    cancel: () => {},
    runMaintenance: task => task(new AbortController().signal),
    whenIdle: () => Promise.resolve(),
  }
  await ctx.agents.register(agent)
  return agent
}

/** Propose one model step for the Agent; the innermost decision enters. */
const proposed = (ctx: Context, agent: Agent) => ctx.waterfall(
  'agent/pre-step',
  { modelSelection: { provider: 'mock', model: 'mock' }, agent, messages: [], turn: 1, step: 1, signal: new AbortController().signal },
  () => Promise.resolve({ kind: 'enter' as const, messages: [] }),
)

/** The side-chat activity the admission owner reports for one Session. */
const activity = (ctx: Context, sessionId: SessionId) => ctx.waterfall(
  'workspace/session-activity', { sessionId }, () => Promise.resolve([]),
)

describe('Archived-session gate', () => {
  it('rejects a proposed step for an archived session and lets others through', async () => {
    const { ctx, archived } = await harness()
    const hidden = await liveAgent(ctx, ctx.sessions.create(SessionId('hidden')))
    const visible = await liveAgent(ctx, ctx.sessions.create(SessionId('visible')))
    archived.push(hidden.id)
    expect(await proposed(ctx, hidden)).toEqual({ kind: 'reject' })
    expect(await proposed(ctx, visible)).toEqual({ kind: 'enter', messages: [] })
    archived.length = 0
    expect(await proposed(ctx, hidden)).toEqual({ kind: 'enter', messages: [] })
  })

  it('rejects steps of subagent descendants of an archived session, at any depth, but not of its forks', async () => {
    const { ctx, archived } = await harness()
    const root = await liveAgent(ctx, ctx.sessions.create(SessionId('archived-root')))
    const child = await liveAgent(ctx, ctx.sessions.create(SessionId('woken-child'), {
      meta: { parentSession: root.id, origin: 'subagent' },
    }))
    // A settlement from its own child wakes this continuable child after the
    // root was archived; the gate must see the archived root above it.
    const grandchild = await liveAgent(ctx, ctx.sessions.create(SessionId('woken-grandchild'), {
      meta: { parentSession: child.id, origin: 'subagent' },
    }))
    const fork = await liveAgent(ctx, ctx.sessions.create(SessionId('fork-of-archived'), {
      meta: { parentSession: root.id },
    }))
    // A child whose parent Session is not resident is judged by the parent id alone.
    const orphan = await liveAgent(ctx, ctx.sessions.create(SessionId('orphan-child'), {
      meta: { parentSession: SessionId('gone-parent'), origin: 'subagent' },
    }))
    archived.push(root.id, SessionId('gone-parent'))

    expect(await proposed(ctx, child)).toEqual({ kind: 'reject' })
    expect(await proposed(ctx, grandchild)).toEqual({ kind: 'reject' })
    expect(await proposed(ctx, orphan)).toEqual({ kind: 'reject' })
    expect(await proposed(ctx, fork)).toEqual({ kind: 'enter', messages: [] })
    archived.length = 0
    expect(await proposed(ctx, grandchild)).toEqual({ kind: 'enter', messages: [] })
  })

  it('rejects steps of side chats beneath an archived source, at any side-chat depth, and lifts them when restored', async () => {
    const { ctx, archived } = await harness()
    const source = await liveAgent(ctx, ctx.sessions.create(SessionId('archived-source')))
    const sideChat = await liveAgent(ctx, ctx.sessions.create(SessionId('side-chat'), {
      meta: { parentSession: source.id, origin: 'side-chat' },
    }))
    const nested = await liveAgent(ctx, ctx.sessions.create(SessionId('nested-side-chat'), {
      meta: { parentSession: sideChat.id, origin: 'side-chat' },
    }))
    archived.push(source.id)
    expect(await proposed(ctx, sideChat)).toEqual({ kind: 'reject' })
    expect(await proposed(ctx, nested)).toEqual({ kind: 'reject' })
    archived.length = 0
    expect(await proposed(ctx, nested)).toEqual({ kind: 'enter', messages: [] })
  })

  it('reports a running side chat as side-chat activity with its title and cancels it on stop', async () => {
    const { ctx } = await harness()
    ctx.provide('sessionTitle', { get: () => ({ title: 'Pricing question' }) } as never)
    const source = await liveAgent(ctx, ctx.sessions.create(SessionId('busy-source')))
    const cancel = vi.fn()
    const running = await liveAgent(ctx, ctx.sessions.create(SessionId('running-side-chat'), {
      meta: { parentSession: source.id, origin: 'side-chat' },
    }))
    Object.assign(running, { status: 'running', cancel })
    const idle = await liveAgent(ctx, ctx.sessions.create(SessionId('idle-side-chat'), {
      meta: { parentSession: source.id, origin: 'side-chat' },
    }))
    expect(await activity(ctx, source.id)).toEqual([{ kind: 'side-chat', items: [{ id: running.id, label: 'Pricing question' }] }])
    expect(await activity(ctx, idle.id)).toEqual([])
    await ctx.parallel('workspace/session-stop', { sessionId: source.id })
    expect(cancel).toHaveBeenCalledExactlyOnceWith({ kind: 'parent' })
  })

  it('reports a running side chat without a title, follows its ancestry only through live Sessions, and survives a refused cancel', async () => {
    const { ctx } = await harness()
    const source = await liveAgent(ctx, ctx.sessions.create(SessionId('titled-source')))
    const gone = SessionId('released-source')
    const noTitle = await liveAgent(ctx, ctx.sessions.create(SessionId('untitled-side-chat'), {
      meta: { parentSession: source.id, origin: 'side-chat' },
    }))
    // The released source is not resident, so its own side-chat ancestry cannot be followed further.
    const orphan = await liveAgent(ctx, ctx.sessions.create(SessionId('orphan-side-chat'), {
      meta: { parentSession: gone, origin: 'side-chat' },
    }))
    const cancel = vi.fn(() => { throw new Error('cancel refused') })
    Object.assign(noTitle, { status: 'running' })
    Object.assign(orphan, { status: 'running', cancel })
    expect(await activity(ctx, source.id)).toEqual([{ kind: 'side-chat', items: [{ id: noTitle.id }] }])
    expect(await activity(ctx, gone)).toEqual([{ kind: 'side-chat', items: [{ id: orphan.id }] }])
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => undefined)
    await ctx.parallel('workspace/session-stop', { sessionId: gone })
    expect(cancel).toHaveBeenCalledExactlyOnceWith({ kind: 'parent' })
    expect(warn.mock.calls.map(call => String(call[0])).filter(message => message.includes('orphan-side-chat'))).toHaveLength(1)
    expect(warn.mock.calls[0]![0]).toContain('cancel refused')
  })

  it('terminates on a damaged lineage that loops', async () => {
    const { ctx, archived } = await harness()
    const first = ctx.sessions.create(SessionId('gate-loop-a'), { meta: { parentSession: SessionId('gate-loop-b'), origin: 'subagent' } })
    const second = ctx.sessions.create(SessionId('gate-loop-b'), { meta: { parentSession: first.id, origin: 'subagent' } })
    const agent = await liveAgent(ctx, first)
    await liveAgent(ctx, second)
    expect(await proposed(ctx, agent)).toEqual({ kind: 'enter', messages: [] })
    archived.push(second.id)
    expect(await proposed(ctx, agent)).toEqual({ kind: 'reject' })
  })
})

describe('Archived-session gate: lifetime', () => {
  it('stops rejecting once the plugin fiber is disposed', async () => {
    const ctx = new Context()
    await ctx.plugin(SessionStore)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(AgentRegistry)
    const archived: SessionId[] = []
    ctx.provide('workspaceRegistry', { get archivedSessionIds() { return archived } } as never)
    const agent = await liveAgent(ctx, ctx.sessions.create(SessionId('watched')))
    archived.push(agent.id)
    const fiber = await ctx.plugin(ArchivedSessionGate)
    expect(await proposed(ctx, agent)).toEqual({ kind: 'reject' })
    await fiber.dispose()
    expect(await proposed(ctx, agent)).toEqual({ kind: 'enter', messages: [] })
  })
})
