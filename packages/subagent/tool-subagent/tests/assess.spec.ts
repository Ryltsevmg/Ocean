/** Independent coordinator assessments: validation, fan-out, cancellation, and cleanup. */
import { expect, it, vi } from 'vitest'
import type { Agent, AgentOptions } from '@ocean/ocean-agent'
import { SessionId } from '@ocean/ocean-session'
import type { SubagentActivation, SubagentActivationSpec } from '@ocean/ocean-subagent'
import { ToolArgsError, ToolContextUnavailableError, type ToolDefinition } from '@ocean/ocean-tools'
import { assessmentTool } from '../src/assess.ts'

const PARENT = SessionId('parent')
const SIGNAL = new AbortController().signal

interface HarnessOptions {
  readonly workspace?: { readonly maxParallel?: number; readonly roles?: readonly object[] }
  readonly maxDepth?: number | 'provider-managed'
  readonly agentOptions?: AgentOptions
  readonly choices?: readonly string[]
  readonly route?: (parent: Agent, request: unknown, signal: AbortSignal) => Promise<AgentOptions | undefined>
  readonly activation?: (request: SubagentActivationSpec, index: number) => Promise<SubagentActivation>
  readonly childState?: { inheritedEventCount: number; schemas: readonly unknown[] }
}

function activationFor(
  index: number, output = [{ type: 'text', text: `answer-${index}` }], stopReason = 'completed',
  disposers?: Array<ReturnType<typeof vi.fn>>,
) {
  const dispose = vi.fn(() => Promise.resolve())
  disposers?.push(dispose)
  return {
    name: `child-${index}`,
    childId: SessionId(`child-${index}`),
    result: Promise.resolve({ output, stopReason }),
    dispose,
  } as SubagentActivation
}

function harness(options: HarnessOptions = {}) {
  const workspace = options.workspace
  const beforeInput: Array<(root: unknown, path: readonly SessionId[]) => unknown> = []
  const stopInput = vi.fn()
  const parent = {
    id: PARENT,
    ctx: {
      on: vi.fn((name: string, callback: (root: unknown, path: readonly SessionId[]) => unknown) => {
        if (name === 'subagent/before-input') beforeInput.push(callback)
        return stopInput
      }),
    },
  } as never as Agent
  const childState = options.childState ?? { inheritedEventCount: 0, schemas: [] }
  const restrict = vi.fn()
  const guard = vi.fn((_check: () => string) => _check())
  const child = {
    session: { get inheritedEventCount() { return childState.inheritedEventCount } },
    ctx: { tools: { restrict, guard, schemas: vi.fn(() => childState.schemas) } },
  }
  let delegation: ToolDefinition = { name: 'subagent' } as ToolDefinition
  const disposers: Array<ReturnType<typeof vi.fn>> = []
  const startActivation = vi.fn(async (request: SubagentActivationSpec) => {
    const index = startActivation.mock.calls.length
    const check = await request.prepareInitialPrompt?.(child as never, SIGNAL)
    check?.()
    const activation = options.activation !== undefined
      ? await options.activation(request, index)
      : activationFor(index, undefined, undefined, disposers)
    return activation
  })
  const route = vi.fn(options.route ?? (async () => options.agentOptions))
  const ctx = {
    root: {},
    get: (name: string) => name === 'workspaceRegistry'
      ? {
        list: () => workspace === undefined ? [] : [{ id: 'workspace', sessionIds: [PARENT] }],
        getTeamSettings: () => workspace === undefined ? undefined : {
          revision: 'rev', maxParallel: workspace.maxParallel ?? 2, roles: workspace.roles ?? [],
        },
      }
      : undefined,
    agentTeams: { isEnabled: vi.fn(() => true) },
    subagents: {
      resolveMaxDepth: vi.fn((value: unknown) => value === 'provider-managed' ? undefined : value ?? 2),
      rootOf: vi.fn((agent: Agent) => agent),
      startActivation,
    },
    tools: { get: vi.fn((_name: string) => delegation) },
  }
  const definition = assessmentTool(ctx as never, {
    delegation,
    provider: 'spawn',
    maxDepth: options.maxDepth,
    choices: [...options.choices ?? ['qa', 'reviewer']],
    route,
  })
  return {
    ctx, parent, definition, startActivation, route, beforeInput, stopInput, childState,
    child, restrict, guard, disposers,
    setDelegation: (next: ToolDefinition) => { delegation = next },
  }
}

const ARGS = { first: 'qa', second: 'reviewer', prompt: 'Assess this change.' }

function exec(agent: Agent | undefined, signal: AbortSignal = SIGNAL, toolSet: unknown = {}) {
  return { agent, toolSet, signal } as never
}

it('runs two independent assessments in parallel and renders their results', async () => {
  const h = harness({
    maxDepth: 3,
    agentOptions: { provider: 'alpha', model: 'child' },
  })
  const result = await h.definition.execute(ARGS, exec(h.parent))
  expect(JSON.parse(result as string)).toEqual([
    { preset: 'qa', name: 'child-1', text: 'answer-1' },
    { preset: 'reviewer', name: 'child-2', text: 'answer-2' },
  ])
  expect(h.startActivation).toHaveBeenCalledTimes(2)
  const request = h.startActivation.mock.calls[0]![0]
  expect(request).toMatchObject({
    provider: 'spawn',
    parent: h.parent,
    agentPreset: 'qa',
    delivery: 'caller',
    label: 'qa',
    agentOptions: { provider: 'alpha', model: 'child' },
    maxDepth: 3,
    prompt: [{ type: 'text', text: ARGS.prompt }],
  })
  expect(h.restrict).toHaveBeenCalledWith({ allow: [] })
  expect(h.guard).toHaveBeenCalledTimes(2)
  expect(h.child.ctx.tools.schemas).toHaveBeenCalledWith(h.child)
  expect(h.stopInput).toHaveBeenCalledTimes(2)
  expect(h.disposers).toHaveLength(2)
  expect(h.disposers.every(dispose => dispose.mock.calls.length > 0)).toBe(true)
  expect(h.beforeInput).toHaveLength(2)
  expect(h.beforeInput[0]!(h.parent, [SessionId('child-1')])).toMatchObject({ code: 'INPUT_CLOSED' })
  expect(h.beforeInput[0]!(h.parent, [SessionId('other')])).toBeUndefined()
  expect(h.route).toHaveBeenCalledWith(h.parent, {}, SIGNAL)
  expect(h.definition.output.render(ARGS, 'assessment text')).toEqual([
    { type: 'text', text: 'assessment text' },
  ])
  expect(h.definition.isConcurrencySafe?.(ARGS)).toBe(false)
})

it('omits optional depth and agent options when they are not configured', async () => {
  const h = harness()
  h.ctx.subagents.resolveMaxDepth.mockReturnValue(undefined)
  const result = await h.definition.execute(ARGS, exec(h.parent))
  expect(JSON.parse(result as string)).toHaveLength(2)
  const request = h.startActivation.mock.calls[0]![0]
  expect(request).not.toHaveProperty('agentOptions')
  expect(request).not.toHaveProperty('maxDepth')
})

it('rejects invalid coordinator contexts and arguments before acquiring specialists', async () => {
  const missingParent = harness()
  await expect(missingParent.definition.execute(ARGS, exec(undefined)))
    .rejects.toBeInstanceOf(ToolContextUnavailableError)

  const mismatch = harness()
  mismatch.setDelegation({ name: 'other' } as ToolDefinition)
  await expect(mismatch.definition.execute(ARGS, exec(mismatch.parent)))
    .rejects.toBeInstanceOf(ToolContextUnavailableError)

  const disabled = harness()
  disabled.ctx.agentTeams.isEnabled.mockReturnValue(false)
  await expect(disabled.definition.execute(ARGS, exec(disabled.parent)))
    .rejects.toBeInstanceOf(ToolContextUnavailableError)

  const nonRoot = harness()
  nonRoot.ctx.subagents.rootOf.mockReturnValue({ id: SessionId('other-root') } as Agent)
  await expect(nonRoot.definition.execute(ARGS, exec(nonRoot.parent)))
    .rejects.toBeInstanceOf(ToolContextUnavailableError)

  const blank = harness()
  await expect(blank.definition.execute({ ...ARGS, prompt: '   ' }, exec(blank.parent)))
    .rejects.toBeInstanceOf(ToolArgsError)

  const unknownRole = harness({ choices: ['qa'] })
  await expect(unknownRole.definition.execute(ARGS, exec(unknownRole.parent)))
    .rejects.toBeInstanceOf(ToolArgsError)
  for (const h of [missingParent, mismatch, disabled, nonRoot, blank, unknownRole]) {
    expect(h.startActivation).not.toHaveBeenCalled()
  }
})

it.each([
  { name: 'inherited history', inheritedEventCount: 1, schemas: [] },
  { name: 'visible tools', inheritedEventCount: 0, schemas: [{ name: 'bash' }] },
])('refuses a specialist rejected at admission: $name', async ({ inheritedEventCount, schemas }) => {
  const h = harness({ childState: { inheritedEventCount, schemas } })
  await expect(h.definition.execute(ARGS, exec(h.parent)))
    .rejects.toBeInstanceOf(ToolContextUnavailableError)
  expect(h.stopInput).not.toHaveBeenCalled()
})

it('runs project assessments sequentially when the project allows one parallel slot', async () => {
  const h = harness({
    workspace: {
      maxParallel: 1,
      roles: [
        { preset: 'qa', primary: { provider: 'alpha', model: 'one', reasoningEffort: 'high' } },
        { preset: 'reviewer' },
      ],
    },
  })
  const result = await h.definition.execute(ARGS, exec(h.parent))
  const entries = JSON.parse(result as string) as Array<{ preset: string }>
  expect(entries.map(entry => entry.preset)).toEqual(['qa', 'reviewer'])
  expect(h.startActivation).toHaveBeenCalledTimes(2)
  expect(h.route.mock.calls.map(call => call[1])).toEqual([
    { provider: 'alpha', model: 'one', reasoning_effort: 'high' },
    {},
  ])
})

it('aborts sibling assessments when one start fails', async () => {
  const h = harness({
    activation: async (_request, index) => {
      if (index === 2) throw new Error('second start failed')
      return activationFor(index)
    },
  })
  await expect(h.definition.execute(ARGS, exec(h.parent))).rejects.toThrow('second start failed')
  expect(h.startActivation).toHaveBeenCalledTimes(2)
})

it('rejects incomplete, empty, and non-text-only assessments', async () => {
  const empty = harness({
    activation: async () => activationFor(1, [], 'completed'),
  })
  await expect(empty.definition.execute(ARGS, exec(empty.parent)))
    .rejects.toThrow('No complete assessment from qa')

  const failed = harness({
    activation: async () => activationFor(1, [{ type: 'text', text: 'partial' }], 'error'),
  })
  await expect(failed.definition.execute(ARGS, exec(failed.parent)))
    .rejects.toBeInstanceOf(ToolContextUnavailableError)

  const mixed = harness({
    activation: async (_request, index) => activationFor(index, [
      { type: 'text', text: '  usable  ' },
      { type: 'image' } as never,
    ]),
  })
  const result = await mixed.definition.execute(ARGS, exec(mixed.parent))
  expect(JSON.parse(result as string)).toEqual([
    { preset: 'qa', name: 'child-1', text: 'usable' },
    { preset: 'reviewer', name: 'child-2', text: 'usable' },
  ])
})

it('cancels both runs when the caller aborts during collection', async () => {
  const controller = new AbortController()
  const pending = Promise.withResolvers<{ output: never[]; stopReason: 'aborted' }>()
  const disposers: Array<ReturnType<typeof vi.fn>> = []
  const h = harness({
    activation: async (_request, index) => {
      const dispose = vi.fn(async () => {
        pending.resolve({ output: [], stopReason: 'aborted' })
      })
      disposers.push(dispose)
      return {
        name: `child-${index}`,
        childId: SessionId(`child-${index}`),
        result: pending.promise,
        dispose,
      }
    },
  })
  const running = h.definition.execute(ARGS, exec(h.parent, controller.signal))
  await vi.waitFor(() => { expect(h.startActivation).toHaveBeenCalledTimes(2) })
  const reason = new Error('caller stopped')
  controller.abort(reason)
  await expect(running).rejects.toBe(reason)
  expect(disposers.every(dispose => dispose.mock.calls.length > 0)).toBe(true)
  expect(h.stopInput).toHaveBeenCalledTimes(2)
})

it('contains a failing disposal while aborting an assessment', async () => {
  const controller = new AbortController()
  const pending = Promise.withResolvers<{ output: never[]; stopReason: 'aborted' }>()
  const h = harness({
    activation: async (_request, index) => ({
      name: `child-${index}`,
      childId: SessionId(`child-${index}`),
      result: pending.promise,
      dispose: async () => {
        pending.resolve({ output: [], stopReason: 'aborted' })
        throw new Error('disposal failed')
      },
    }),
  })
  const running = h.definition.execute(ARGS, exec(h.parent, controller.signal))
  await vi.waitFor(() => { expect(h.startActivation).toHaveBeenCalledTimes(2) })
  controller.abort(new Error('caller stopped'))
  await expect(running).rejects.toThrow('disposal failed')
  expect(h.stopInput).toHaveBeenCalledTimes(2)
})

it('disposes an activation when cancellation races its publication', async () => {
  const controller = new AbortController()
  const pending = Promise.withResolvers<{ output: never[]; stopReason: 'aborted' }>()
  const disposers: Array<ReturnType<typeof vi.fn>> = []
  const h = harness({
    activation: async (_request, index) => {
      controller.abort(new Error('raced cancellation'))
      const dispose = vi.fn(async () => { pending.resolve({ output: [], stopReason: 'aborted' }) })
      disposers.push(dispose)
      return {
        name: `child-${index}`,
        childId: SessionId(`child-${index}`),
        result: pending.promise,
        dispose,
      }
    },
  })
  await expect(h.definition.execute(ARGS, exec(h.parent, controller.signal))).rejects.toThrow('raced cancellation')
  expect(disposers).toHaveLength(2)
  expect(disposers.every(dispose => dispose.mock.calls.length > 0)).toBe(true)
})

it('rejects a pre-aborted assessment before starting either specialist', async () => {
  const h = harness()
  await expect(h.definition.execute(ARGS, exec(h.parent, AbortSignal.abort()))).rejects.toMatchObject({
    name: 'AbortError',
  })
  expect(h.startActivation).not.toHaveBeenCalled()
})
