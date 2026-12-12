/** Shared tool invocation policy, cancellation, and result settlement. @module */
import type { Context } from '@deepseek-ai/cordis'
import type { ScopeKey } from '@ocean/ocean-scope'
import { scopeTarget } from '@ocean/ocean-scope'
import type { ContentBlock } from '@ocean/ocean-llm'
import { HarnessError } from '@ocean/ocean-llm'
import type { UserMessage } from '@ocean/ocean-session'
import type {} from '@ocean/ocean-user-approval'
import { assertNever, deepFreeze, snapshotJsonValue, type JsonValue } from '@ocean/ocean-util-values'
import { TOOL_ABORTED, TOOL_ABORTED_BEFORE_DISPATCH, ToolNotFoundError, ToolOutputError } from './contracts.ts'
import { APPROVAL_CANCELLED, APPROVAL_ERROR_NAME, APPROVAL_REJECTED, APPROVAL_UNAVAILABLE, type ApprovalErrorCode } from './error-codes.ts'
import { validateJsonSchemaValue } from './json-schema.ts'
import type { ToolsService } from './index.ts'
import { ProgramLifetime, programLifetime, runProgramPolicy } from './program-invocation.ts'
import { EffectFrame } from './effect-frame.ts'
import { protectedEffect } from './schema.ts'
import type { ProtectedEffectDefinition } from './schema.ts'
export { EffectFrame } from './effect-frame.ts'
export { defineEffectTool, protectedEffect } from './schema.ts'
export { ProgramLifetime, programLifetime, runProgramPolicy } from './program-invocation.ts'

/** Fixed disclosure for a program whose nested-call record or begun effect cannot be confirmed by its result. */
export const PROGRAM_OUTCOME_UNKNOWN = 'Outcome unknown. Check the affected state before retrying.'

/** Result code when the Session could not record a nested call of the program. */
export const PTC_DISPATCH_LOG_FAILED = 'PTC_DISPATCH_LOG_FAILED'

/** Result code when a call cannot confirm a begun effect from its own result. */
export const TOOL_EFFECT_OUTCOME_UNKNOWN = 'TOOL_EFFECT_OUTCOME_UNKNOWN'

type ProgramTool = ToolDefinition & { readonly [programLifetime]?: ProgramLifetime }
import type { ResolvedToolSet, ToolDefinition, ToolExecutionInput, ToolExecutionMode, ToolExecution, ToolRunContext, ToolExecutionResult, ToolExecutionSuccess, ToolErrorInfo, ToolExecutionToken, PreToolDecision, PostToolDecision } from './contracts.ts'

/** State one program, protected-effect, or nested invocation retains from prepare to result publication. */
interface ProgramInvocation {
  /** Definition visible when the call was prepared; dispatch must resolve the same object again. */
  readonly definition: ToolDefinition | undefined
  /** Releases every entered owner lifetime. */
  readonly release: () => void
  /** Cancels cooperative policy continuations that a middleware stopped awaiting. */
  readonly controller: AbortController
  /** This invocation and the immediate nested calls it admits. */
  readonly frame: EffectFrame
  /** The enclosing program reported this call's mandatory journal record as failed. */
  journalFailed: boolean
  /** Enclosing program's handler for a nested program's mandatory journal failure. */
  readonly reportToParent?: () => void
  /** The body's own outcome, retained to recognize a result that another author produced later. */
  bodyResult: ToolExecutionResult | undefined
  /** The caller-facing result was not produced by the body: a wrapper returned another result or a pipeline stage failed. */
  replaced: boolean
  /** Post-execute policy or result finalization blocked, replaced, or failed the body's outcome. */
  policyOwned: boolean
  /** The body threw the exact persistence failure the effect owner recorded. */
  actionable: boolean
}

/** Executor-owned lookup and restrictions applied before extensible execution policy. */
export interface ToolExecutionSource {
  /**
   * Override registry lookup for executor-owned capabilities; omitted uses the
   * retained registry's executable lookup, which applies the call's step admission.
   */
  get?(name: string, scope?: ScopeKey, toolSet?: ResolvedToolSet): ToolDefinition | undefined
  /** Reject an otherwise visible invocation before policy; omitted permits it. */
  reject?(name: string, nested: boolean): Error | undefined
}

/** Prepared invocation; immediate results carry their post-execute requirement. */
export type ScheduledToolPreparation =
  | { kind: 'dispatch'; exec: ToolRunContext }
  | ({ exec: ToolRunContext } & ScheduledToolDispatch)

/** A `post-result` receives post-execute; a `final-result` bypasses it. */
export type ScheduledToolDispatch =
  | { kind: 'post-result'; result: ToolExecutionResult }
  | { kind: 'final-result'; result: ToolExecutionResult }

/** Registry-owned live execution object; public pipeline views stay readonly. */
type MutableToolRunContext = Omit<ToolRunContext, 'signal'> & { signal: AbortSignal }

/** Approval decision plus whether the approval channel reported cancellation. */
interface ToolAskResolution {
  readonly decision: Extract<PreToolDecision, { kind: 'allow' | 'deny' }>
  readonly approvalCancelled: boolean
}

/** Caller cancellation and dispatch state kept outside the around-wrapper view. */
interface ToolCancellationState {
  readonly callerSignal: AbortSignal
  bodyInvoked: boolean
}

/** One dispatch-scoped fused signal plus listener cleanup after the body settles. */
interface FusedToolSignal {
  readonly signal: AbortSignal
  dispose(): void
}

/**
 * Shared invocation stages for batch and program schedulers. Schedulers order
 * prepare and complete calls while dispatch may overlap. Use executeToolBatch
 * for complete calls, including a single-call batch.
 */
export class ToolExecutionPipeline {
  private readonly tools: ToolsService

  constructor(private readonly ctx: Context, private readonly source: ToolExecutionSource = {}) {
    // Accepted calls retain their event subject while the service is withdrawn during shutdown.
    this.tools = ctx.tools
  }

  private get(name: string, scope: ScopeKey | undefined, toolSet: ResolvedToolSet | undefined): ToolDefinition | undefined {
    return this.source.get === undefined
      ? this.tools.executable(name, scope, toolSet)
      : this.source.get(name, scope, toolSet)
  }

  private resolveExecution(
    name: string, scope: ScopeKey | undefined, nested: boolean, toolSet: ResolvedToolSet | undefined,
  ): ToolDefinition | undefined {
    const tool = this.get(name, scope, toolSet)
    return tool !== undefined && this.source.reject?.(name, nested) === undefined ? tool : undefined
  }

  /** Context deferred by a running tool body, keyed by its scheduler-owned execution. */
  private deferredContexts = new WeakMap<ToolRunContext, UserMessage[]>()

  /** Executions whose tool body declared the current turn complete. */
  private concludingExecutions = new WeakSet<ToolExecution>()

  /** Original caller cancellation, kept outside the wrapper-mutable execution object. */
  private cancellationStates = new WeakMap<ToolRunContext, ToolCancellationState>()

  /** Definition-owned final content transform snapshotted before policy begins. */
  private contentFinalizers = new WeakMap<ToolRunContext, ToolDefinition['finalizeContent']>()

  /** Execution-prepared content installed before post-execute policy. */
  private contentProjectors = new WeakMap<ToolRunContext, ToolDefinition['projectContent']>()

  private programs = new WeakMap<ToolExecution, ProgramInvocation>()

  /**
   * Classify a pending call through the caller's visible tool definition. Only
   * an exact `true` is parallel; unknown, hidden, undeclared, invalid, or
   * throwing classifiers are exclusive.
   * @param exec - call name, parsed arguments, and optional agent scope.
   * @returns the fail-closed scheduling mode.
   */
  executionMode(exec: ToolExecutionInput): ToolExecutionMode {
    const tool = this.resolveExecution(exec.name, exec.agent, exec.parent !== undefined, exec.toolSet)
    if (!tool?.isConcurrencySafe) return { kind: 'exclusive' }
    try {
      const concurrencySafe: unknown = tool.isConcurrencySafe(exec.arguments)
      return concurrencySafe === true ? { kind: 'parallel' } : { kind: 'exclusive' }
    } catch {
      return { kind: 'exclusive' }
    }
  }

  private createExecution(exec: ToolExecutionInput, visible: ToolDefinition | undefined, frame: EffectFrame | undefined, release: () => void, ownerSignals: readonly AbortSignal[], reportToParent?: () => void): ScheduledToolPreparation | { kind: 'ready'; exec: MutableToolRunContext } {
    const deferredContexts: UserMessage[] = []
    const token = createExecutionToken()
    const callId = exec.callId
    const rootCallId = exec.rootCallId ?? callId
    const name = exec.name
    const agent = exec.agent
    const parent = exec.parent
    const program: ProgramInvocation | undefined = frame === undefined ? undefined : {
      definition: visible,
      release,
      controller: new AbortController(),
      frame,
      journalFailed: false,
      bodyResult: undefined,
      replaced: false,
      policyOwned: false,
      actionable: false,
      ...reportToParent && { reportToParent },
    }
    const signal = program === undefined ? exec.signal : AbortSignal.any([...ownerSignals, program.controller.signal, exec.signal])
    // Executor refusals precede extensible policy; unknown tools retain dispatch-stage handling.
    const rejection = visible === undefined ? undefined : this.source.reject?.(name, parent !== undefined)
    const rejected = rejection !== undefined
    const concludingExecutions = this.concludingExecutions
    const base = {
      token,
      callId,
      rootCallId,
      name,
      signal,
      ...agent !== undefined ? { agent } : {},
      ...exec.toolSet !== undefined ? { toolSet: exec.toolSet } : {},
      ...parent !== undefined ? { parent } : {},
      ...exec.schema !== undefined ? { schema: exec.schema } : {},
      deferContext(context: UserMessage): void {
        deferredContexts.push(context)
      },
      concludeTurn(this: ToolExecution): void {
        concludingExecutions.add(this)
      },
    }
    // Capture callbacks before argument getters run; rejected calls retain finalization only when aborted.
    const capturedFinalizer = visible?.finalizeContent?.bind(visible)
    const capturedProjector = visible?.projectContent?.bind(visible)
    const finalizerFor = (): ToolDefinition['finalizeContent'] | undefined =>
      rejected && !signal.aborted ? undefined : capturedFinalizer
    try {
      const detached = snapshotJsonValue(exec.arguments)
      if (detached === undefined) {
        throw new TypeError('tool execution arguments must be losslessly JSON-serializable')
      }
      const execution: MutableToolRunContext = { ...base, arguments: deepFreeze(detached) }
      if (program) this.programs.set(execution, program)
      this.deferredContexts.set(execution, deferredContexts)
      this.contentFinalizers.set(execution, finalizerFor())
      if (!rejected) this.contentProjectors.set(execution, capturedProjector)
      this.cancellationStates.set(execution, {
        callerSignal: signal,
        bodyInvoked: false,
      })
      if (rejected) {
        // Cancellation takes precedence over an executor refusal.
        if (signal.aborted) {
          return { kind: 'final-result', exec: execution, result: toolAbortedBeforeDispatchResult() }
        }
        return {
          kind: 'final-result',
          exec: execution,
          result: toolErrorResult(rejection),
        }
      }
      return { kind: 'ready', exec: execution }
    } catch (error: unknown) {
      const execution: MutableToolRunContext = { ...base, arguments: undefined }
      if (program) this.programs.set(execution, program)
      this.contentFinalizers.set(execution, finalizerFor())
      return { kind: 'final-result', exec: execution, result: toolErrorResult(error) }
    }
  }

  /**
   * Snapshot input, assign its correlation token, and run ordered pre-execute
   * policy and guards. Cancellation skips a body that has not started.
   * @param input - the caller-supplied execution input.
   * @param enclosing - owner of a PTC binding; omitted for ordinary top-level calls.
   * @param reportToParent - enclosing program's handler for a nested program's mandatory journal failure.
   * @param parentFrame - enclosing program's effect frame; nested calls become its immediate children.
   * @returns the prepared execution plus the next scheduler stage.
   */
  async prepare(
    input: ToolExecutionInput, enclosing?: ProgramLifetime, reportToParent?: () => void, parentFrame?: EffectFrame,
  ): Promise<ScheduledToolPreparation> {
    const { callId, rootCallId, name, agent, parent, signal, toolSet, schema } = input
    const snapshot: ToolExecutionInput = {
      callId, name, signal,
      ...rootCallId !== undefined ? { rootCallId } : {},
      ...agent !== undefined ? { agent } : {},
      ...parent !== undefined ? { parent } : {},
      ...toolSet !== undefined ? { toolSet } : {},
      ...schema !== undefined ? { schema } : {},
      get arguments() { return input.arguments },
    }
    const visible: ProgramTool | undefined = this.get(name, agent, toolSet)
    const creator = (visible as ProtectedEffectDefinition | undefined)?.[protectedEffect]?.owner ?? visible?.[programLifetime]
    const owners = [...new Set([creator, enclosing].filter((owner): owner is ProgramLifetime => owner !== undefined))]
    const releases: (() => void)[] = []
    try {
      for (const owner of owners) {
        const release = owner.enter()
        if (release === undefined) throw new HarnessError('tool owner disposed', 'PROGRAM_TOOL_DISPOSED')
        releases.push(release)
      }
    } catch (error) {
      for (const release of releases.reverse()) release()
      throw error
    }
    const release = (): void => { for (const done of releases.reverse()) done() }
    const ownerSignals = owners.map(owner => owner.signal)
    let frame: EffectFrame | undefined
    let created: ScheduledToolPreparation | { kind: 'ready'; exec: MutableToolRunContext }
    try {
      // An effect owner or enclosing program tracks this invocation; an admitted nested call
      // cannot outlive a closing ancestor.
      frame = owners.length === 0
        ? undefined
        : parentFrame?.child([signal, ...ownerSignals]) ?? new EffectFrame(undefined, [signal, ...ownerSignals])
      created = this.createExecution(snapshot, visible, frame, release, ownerSignals, reportToParent)
    } catch (error) {
      /* v8 ignore start -- createExecution normalizes its own failures; the guard keeps release and settlement ordered should it throw */
      release(); frame?.settleToParent(false); throw error
      /* v8 ignore stop */
    }
    if (created.kind !== 'ready') return created
    const exec = created.exec
    if (this.callerCancelled(exec)) {
      return { kind: 'final-result', exec, result: toolAbortedBeforeDispatchResult() }
    }
    const program = this.programs.get(exec)
    try {
      const carrier = scopeTarget(this.tools, exec.agent)
      const allow = () => Promise.resolve<PreToolDecision>({ kind: 'allow' })
      const gate = program ? await runProgramPolicy(
        this.ctx.events.dispatch('waterfall', [carrier, 'tools/pre-execute', exec, allow]), [exec], exec.signal, allow, program.controller,
      ) : await this.ctx.waterfall(carrier, 'tools/pre-execute', exec, allow)
      const askResolution = gate.kind === 'ask'
        ? await this.serviceAsk(exec, gate)
        : { decision: gate, approvalCancelled: false }
      const { decision } = askResolution
      if (this.callerCancelled(exec) && askResolution.approvalCancelled) {
        return { kind: 'post-result', exec, result: toolAbortedBeforeDispatchResult() }
      }
      if (decision.kind === 'cancel') {
        return { kind: 'post-result', exec, result: toolAbortedBeforeDispatchResult() }
      }
      const denial = decision.kind === 'allow' ? this.tools.checkGuards(exec) : decision
      if (denial !== undefined) {
        const { reason: denialReason, info: denialInfo } = denial
        return {
          kind: 'post-result',
          exec,
          result: this.materializeFinalResult({
            content: [{ type: 'text', text: `Error: ${denialReason}` }],
            isError: true,
            error: { message: denialReason, ...denialInfo === undefined ? {} : { info: denialInfo } },
          }),
        }
      }
      if (this.callerCancelled(exec)) {
        return { kind: 'post-result', exec, result: toolAbortedBeforeDispatchResult() }
      }
      return { kind: 'dispatch', exec }
    } catch (error: unknown) {
      return { kind: 'final-result', exec, result: toolErrorResult(error) }
    }
  }

  /** Whether the original caller signal is currently aborted. */
  private callerCancelled(exec: ToolRunContext): boolean {
    const state = this.cancellationStates.get(exec)
    /* v8 ignore next -- only registry-minted executions reach the staged scheduler methods */
    if (state === undefined) throw new Error('tool registry scheduler invariant violated: missing cancellation state')
    return state.callerSignal.aborted
  }

  /** Canonical cancellation outcome selected by whether the tool body started. */
  private cancellationResult(exec: ToolRunContext, prior?: ToolExecutionResult): ToolExecutionResult {
    const state = this.cancellationStates.get(exec)
    /* v8 ignore next -- only registry-minted executions reach the staged scheduler methods */
    if (state === undefined) throw new Error('tool registry scheduler invariant violated: missing cancellation state')
    return state.bodyInvoked
      ? toolAbortedResult(prior)
      : toolAbortedBeforeDispatchResult(prior)
  }

  /**
   * Dispatch the registered body with the original caller signal fused back
   * into any around-wrapper replacement. Cancellation never abandons the body:
   * a started promise reaches quiescence before its outcome becomes `ABORTED`.
   * After cancellation, a thrown signal reason or an `Error` named
   * `AbortError` without `HarnessError` identity keeps its message and gains
   * the `ABORTED` identity, whichever operation inside the body aborted; a
   * thrown `HarnessError` and any other failure stay unchanged.
   */
  private async dispatchToolBody(exec: MutableToolRunContext, programSignal?: AbortSignal): Promise<ToolExecutionResult> {
    const state = this.cancellationStates.get(exec)
    /* v8 ignore next -- only registry-minted executions reach the staged scheduler methods */
    if (state === undefined) throw new Error('tool registry scheduler invariant violated: missing cancellation state')
    const wrapperSignal = exec.signal
    const fused = fuseToolSignals(programSignal ?? state.callerSignal, wrapperSignal)
    const signal = fused.signal
    const program = this.programs.get(exec)

    if (isAborted(signal)) {
      fused.dispose()
      return toolAbortedBeforeDispatchResult()
    }
    exec.signal = signal
    let normal = true
    try {
      const tool = this.resolveExecution(exec.name, exec.agent, exec.parent !== undefined, exec.toolSet)
      const prepared: ProgramTool | undefined = program?.definition
      const current: ProgramTool | undefined = tool
      const preparedEffect = (prepared as ProtectedEffectDefinition | undefined)?.[protectedEffect]
      const currentEffect = (current as ProtectedEffectDefinition | undefined)?.[protectedEffect]
      const lifetimePinned = prepared !== current
        && (prepared?.[programLifetime] !== undefined || current?.[programLifetime] !== undefined)
      if (!tool || lifetimePinned || preparedEffect !== currentEffect) throw new ToolNotFoundError(exec.name)
      state.bodyInvoked = true
      const unbind = program && current?.[programLifetime]?.bind(exec, () => {
        /* v8 ignore next 3 -- a repeated journal report is idempotent; the transport reports once per program */
        if (program.journalFailed) return
        program.journalFailed = true
        program.reportToParent?.()
      }, program.frame)
      let returned: unknown
      try {
        returned = currentEffect && program
          ? await currentEffect.dispatch(exec.arguments, exec, program.frame)
          : await tool.execute(exec.arguments, exec)
      } finally { unbind?.() }
      const result = this.createSuccessResult(exec, tool, returned)
      return this.recordBodyResult(program, isAborted(signal) ? toolAbortedResult(result) : result)
    } catch (error: unknown) {
      normal = false
      if (program?.frame.isUnconfirmed(error)) program.actionable = true
      return this.recordBodyResult(program, isAborted(signal) && isUnclassifiedCancellation(error, signal)
        ? toolErrorResult(error, { name: 'AbortError', code: TOOL_ABORTED })
        : toolErrorResult(error))
    } finally {
      if (program) {
        if (isAborted(signal)) program.frame.abort()
        program.frame.closeRuntime(normal)
      }
      fused.dispose()
      exec.signal = wrapperSignal
    }
  }

  /** Retain the body's own outcome so a later result authored by a wrapper is distinguishable. */
  private recordBodyResult(program: ProgramInvocation | undefined, result: ToolExecutionResult): ToolExecutionResult {
    if (program) program.bodyResult = result
    return result
  }

  /**
   * Run around-dispatch and the tool body. Tool and unknown-tool failures still
   * receive post-execute; pipeline failures are already final. Started bodies
   * drain on cancellation before a successful outcome becomes `ABORTED`.
   * @param exec - the execution returned by this pipeline's prepare stage.
   * @returns whether the result still needs post-execute.
   */
  async dispatch(exec: ToolRunContext): Promise<ScheduledToolDispatch> {
    const program = this.programs.get(exec)
    try {
      const mutableExec = exec as MutableToolRunContext
      const carrier = scopeTarget(this.tools, exec.agent)
      const state = this.cancellationStates.get(exec)
      const body = (signal?: AbortSignal) => this.dispatchToolBody(mutableExec, signal)
      if (program && this.callerCancelled(exec)) return { kind: 'post-result', result: this.cancellationResult(exec) }
      /* v8 ignore next -- dispatch only receives executions minted by this registry's prepare stage */
      if (state === undefined) throw new Error('tool registry scheduler invariant violated: missing cancellation state')
      const result = program ? await runProgramPolicy(
        this.ctx.events.dispatch('waterfall', [carrier, 'tools/execute', mutableExec, body]), [mutableExec],
        state.callerSignal, body, program.controller, (inherited) => {
          if (mutableExec.signal !== inherited) mutableExec.signal = AbortSignal.any([inherited, mutableExec.signal])
          return mutableExec.signal
        }, () => this.cancellationResult(exec),
      ) : await this.ctx.waterfall(carrier, 'tools/execute', mutableExec, () => body())
      if (program && program.bodyResult !== undefined && result !== program.bodyResult) this.markAuthored(program)
      const normalized = this.normalizeDispatchResult(exec, result)
      const deferredContexts = this.deferredContexts.get(exec)
      /* v8 ignore next -- dispatch only receives executions minted by this registry's prepare stage */
      if (deferredContexts === undefined) throw new Error('tool registry scheduler invariant violated: unprepared execution')
      const resultWithDeferredContexts: ToolExecutionResult = deferredContexts.length === 0
        ? normalized
        : this.markCanonical(exec, {
          ...normalized,
          additionalContexts: [
            ...deferredContexts,
            ...normalized.additionalContexts ?? [],
          ],
        })
      return {
        kind: 'post-result',
        result: this.callerCancelled(exec) && !resultWithDeferredContexts.isError
          ? this.cancellationResult(exec, resultWithDeferredContexts)
          : resultWithDeferredContexts,
      }
    } catch (error: unknown) {
      this.markAuthored(program)
      return { kind: 'final-result', result: toolErrorResult(error) }
    }
  }

  /** Record that the registry, not the body, produced the outcome the caller will receive. */
  private markAuthored(program: ProgramInvocation | undefined): void {
    if (program === undefined) return
    program.replaced = true
    program.frame.taint()
  }

  /**
   * Run post-execute when required, apply definition-owned content finalization,
   * and publish the lossless, frozen result. Policy and finalization failures
   * become error results. Cancellation replaces a successful outcome before
   * final materialization; tool-owned errors remain intact.
   * @param exec - the execution returned by this pipeline's prepare stage.
   * @param outcome - the preparation or dispatch result awaiting completion.
   * @returns the same materialized result delivered to final observers.
   */
  async complete(exec: ToolRunContext, outcome: ScheduledToolDispatch): Promise<ToolExecutionResult> {
    switch (outcome.kind) {
      case 'final-result':
        return this.finish(exec, outcome.result)
      case 'post-result':
        break
      /* v8 ignore next -- closed-union exhaustiveness guard */
      default:
        return assertNever(outcome, 'scheduled tool outcome')
    }
    const { result } = outcome
    let candidate: ToolExecutionResult
    try {
      const project = this.contentProjectors.get(exec)
      this.contentProjectors.delete(exec)
      const content = project?.(exec, result)
      const projected = content === undefined
        ? result
        : this.markCanonical(exec, this.materializeFinalResult({ ...result, content }))
      const postResult = await this.postExecute(exec, projected)
      candidate = this.callerCancelled(exec) && !postResult.isError
        ? this.cancellationResult(exec, postResult)
        : postResult
    } catch (error: unknown) {
      // A failing projector or post-execute listener replaces the body's outcome with its own error.
      this.markAuthored(this.programs.get(exec))
      candidate = toolErrorResult(error)
    }
    return this.finish(exec, candidate)
  }

  /**
   * Materialize the candidate, apply definition-owned content finalization,
   * then materialize and notify the authoritative result.
   * @param exec - the prepared execution.
   * @param result - final result.
   * @returns the materialized final result.
   * @internal
   */
  private finish(exec: ToolRunContext, result: ToolExecutionResult): ToolExecutionResult {
    const program = this.programs.get(exec)
    this.programs.delete(exec)
    let failure: { error: unknown } | undefined
    try {
      return this.finishResult(exec, result, program)
    } catch (error: unknown) {
      failure = { error }
      throw error
    } finally {
      try {
        program?.release()
        // The host resolved this invocation's result; an enclosing program may continue past its call.
        program?.frame.settleToParent(true)
      } catch (error: unknown) {
        if (failure !== undefined) throw new AggregateError([failure.error, error], 'tool completion and release failed')
        throw error
      }
    }
  }

  private finishResult(exec: ToolRunContext, result: ToolExecutionResult, program: ProgramInvocation | undefined): ToolExecutionResult {
    let materializedResult: ToolExecutionResult
    try {
      materializedResult = this.materializeFinalResult(result)
    } catch (error: unknown) {
      materializedResult = this.materializeFinalResult(toolErrorResult(error))
    }
    let finalResult: ToolExecutionResult
    try {
      finalResult = this.materializeFinalResult(this.applyFinalContent(exec, materializedResult))
    } catch (error: unknown) {
      finalResult = this.materializeFinalResult(toolErrorResult(error))
    }
    if (program?.journalFailed) {
      finalResult = this.outcomeUnknownResult(PTC_DISPATCH_LOG_FAILED)
    } else if (program && this.effectOutcomeUnknown(program, finalResult)) {
      finalResult = this.outcomeUnknownResult(TOOL_EFFECT_OUTCOME_UNKNOWN)
    }
    this.notifyResult(exec, finalResult)
    return finalResult
  }

  /**
   * Whether a begun effect cannot be confirmed by this invocation's own result. A result another
   * author produced, a failure after the mark, or an unsettled descendant leaves the caller unable
   * to tell what was applied. Only the unchanged persistence failure the effect owner recorded stays actionable.
   * @param program - the invocation's retained state.
   * @param result - the materialized candidate result.
   * @returns whether the fixed disclosure must replace the result.
   */
  private effectOutcomeUnknown(program: ProgramInvocation, result: ToolExecutionResult): boolean {
    if (!program.frame.hasMarkedEffect) return false
    if (program.replaced || program.policyOwned) return true
    const recorded = program.frame.recordedFailure
    if (program.actionable && recorded !== undefined && carriesFailure(result, recorded)) return false
    return result.isError || program.frame.outcomeUnknown
  }

  /** Build the frozen result that carries only the fixed disclosure.
   * @param code - identity of the failure that left the effects unconfirmed.
   * @returns the disclosure result.
   */
  private outcomeUnknownResult(code: typeof PTC_DISPATCH_LOG_FAILED | typeof TOOL_EFFECT_OUTCOME_UNKNOWN): ToolExecutionResult {
    return this.materializeFinalResult({
      isError: true,
      content: [{ type: 'text', text: PROGRAM_OUTCOME_UNKNOWN }],
      error: { message: PROGRAM_OUTCOME_UNKNOWN, info: { name: 'HarnessError', code } },
    })
  }

  /**
   * Release a prepared invocation after its scheduler drains without publishing its result.
   * The effect frame closes undelivered, so an enclosing program cannot report a confirmed outcome.
   * @param exec - the prepared invocation with no remaining policy or body work.
   */
  abandon(exec: ToolRunContext): void {
    const program = this.programs.get(exec)
    if (program === undefined) return
    this.programs.delete(exec)
    program.release()
    program.frame.abort()
    program.frame.closeRuntime(false)
    program.frame.settleToParent(false)
  }

  /** Apply the snapshotted tool-owned content transform without exposing other result fields. */
  private applyFinalContent(exec: ToolRunContext, result: ToolExecutionResult): ToolExecutionResult {
    const finalizeContent = this.contentFinalizers.get(exec)
    if (finalizeContent === undefined) return result
    const content = finalizeContent(exec, result)
    return content === undefined ? result : { ...result, content }
  }

  /** Notify observers without exposing a mutation or error channel into the outcome. */
  private notifyResult(exec: ToolExecution, result: ToolExecutionResult): void {
    // Freeze the registry's live object before observers receive its readonly
    // WeakMap-keyable view.
    Object.freeze(exec)
    const { name: toolName, callId } = exec
    const reportFailure = (error: unknown): void => {
      try {
        this.ctx.logger.warn(`tool "${toolName}" (${callId}): tools/result observer failed: ${toolErrorMessage(error)}`)
      } catch (_reportError: unknown) {
        try {
          console.error('tools/result observer failure could not be logged')
        } catch (_fallbackError: unknown) {
          // Both reporting channels failed; observer errors must remain contained.
        }
      }
    }
    const callbacks = this.ctx.events.dispatch('emit', [
      scopeTarget(this.tools, exec.agent), 'tools/result', exec, result,
    ])
    for (const callback of callbacks) {
      try {
        const returned: unknown = callback(exec, result)
        void Promise.resolve(returned).catch(reportFailure)
      } catch (error: unknown) {
        reportFailure(error)
      }
    }
  }

  /**
   * Resolve an `ask` decision to allow/deny through the approval seam. The
   * seam is consumed opportunistically with `ctx.get('approval')` — a
   * deployment that composes no ApprovalService keeps the historical degrade
   * to deny, and an unmount mid-session degrades the same way on the next ask.
   * An agent-less execution also degrades: without an agent there is no
   * session to audit to and no UI to route to. Otherwise the outcome maps
   * one-to-one — `allowed-once` proceeds; the three non-grants deny with
   * distinct reasons so the model can tell a human "no" from a `'never'`
   * session policy, which rejects before any answerer is consulted, and both
   * from an absent approval channel. The decision itself names that branch, so
   * this method never re-reads the session policy. Every denial carries `ApprovalError` with
   * `APPROVAL_REJECTED`, `APPROVAL_CANCELLED`, or `APPROVAL_UNAVAILABLE`.
   */
  private async serviceAsk(
    exec: ToolExecution,
    ask: Extract<PreToolDecision, { kind: 'ask' }>,
  ): Promise<ToolAskResolution> {
    const approval = this.ctx.get('approval')
    if (approval === undefined) {
      return {
        decision: approvalDenial(ask.reason ?? `tool "${exec.name}" requires approval (not yet supported)`, APPROVAL_UNAVAILABLE),
        approvalCancelled: false,
      }
    }
    if (exec.agent === undefined) {
      return {
        decision: approvalDenial(`tool "${exec.name}" requires approval, but the call has no agent to route it through`, APPROVAL_UNAVAILABLE),
        approvalCancelled: false,
      }
    }
    const decision = await approval.request({
      agent: exec.agent,
      toolName: exec.name,
      callId: exec.callId,
      ...ask.reason !== undefined ? { reason: ask.reason } : {},
      ...ask.displayReason !== undefined ? { displayReason: ask.displayReason } : {},
      signal: exec.signal,
    })
    switch (decision.outcome) {
      case 'allowed-once': return { decision: { kind: 'allow' }, approvalCancelled: false }
      case 'rejected': {
        // The service names the branch: a 'never' policy decides before any
        // answerer is consulted, so its denial is not a human refusal.
        const policyDenied = decision.deniedBy === 'policy'
        return {
          decision: approvalDenial(
            policyDenied
              ? `approval for tool "${exec.name}" was denied: approval prompts are disabled in this session, so no one was asked`
              : `the user rejected tool "${exec.name}"`,
            policyDenied ? APPROVAL_UNAVAILABLE : APPROVAL_REJECTED,
          ),
          approvalCancelled: false,
        }
      }
      case 'cancelled': return {
        decision: approvalDenial(`approval for tool "${exec.name}" was cancelled`, APPROVAL_CANCELLED),
        approvalCancelled: true,
      }
      case 'unavailable': return {
        decision: approvalDenial(`tool "${exec.name}" requires approval, but no approval channel is available`, APPROVAL_UNAVAILABLE),
        approvalCancelled: false,
      }
      default: return assertNever(decision, 'ApprovalDecision')
    }
  }

  /**
   * Run the `tools/post-execute` waterfall over a dispatched `result` and apply
   * its {@link PostToolDecision}: `accept` keeps the call successful (replacing
   * `content` when given), `block` turns it into an `isError` whose content is
   * the corrective `feedback`. Either decision may attach `additionalContexts`,
   * which are ferried on the returned result for the loop's active-batch FIFO.
   * Context deferred by the tool body survives an accepted result but is
   * discarded when the outer call is blocked; a block exposes only context the
   * blocking decision explicitly supplied.
   * Runs inside `execute`'s outer try/catch (a throwing listener → isError).
   */
  private async postExecute(exec: ToolExecution, result: ToolExecutionResult): Promise<ToolExecutionResult> {
    const carrier = scopeTarget(this.tools, exec.agent)
    const accept = () => Promise.resolve<PostToolDecision>({ kind: 'accept' })
    const program = this.programs.get(exec)
    const decision = program ? await runProgramPolicy(
      this.ctx.events.dispatch('waterfall', [carrier, 'tools/post-execute', exec, result, accept]), [exec, result], exec.signal, accept, program.controller,
    ) : await this.ctx.waterfall(carrier, 'tools/post-execute', exec, result, accept)
    if (program && (decision.kind === 'block' || decision.value !== undefined
      || (decision.content !== undefined && decision.content !== result.content))) {
      program.policyOwned = true
      program.frame.taint()
    }
    const decisionContexts = decision.additionalContexts ?? []
    if (decision.kind === 'block') {
      const message = failureMessageFromContent(decision.feedback)
      return this.markCanonical(exec, {
        content: decision.feedback,
        isError: true,
        error: { message, ...decision.info === undefined ? {} : { info: decision.info } },
        ...decisionContexts.length > 0 ? { additionalContexts: decisionContexts } : {},
      })
    }
    if (Object.hasOwn(decision, 'content') && Object.hasOwn(decision, 'value')) {
      throw new TypeError('tools/post-execute accept decision cannot replace both value and content')
    }
    const additionalContexts = [
      ...result.additionalContexts ?? [],
      ...decisionContexts,
    ]
    if (Object.hasOwn(decision, 'value')) {
      if (result.isError) {
        throw new TypeError('tools/post-execute cannot replace the value of a failed result')
      }
      const tool = this.resolveExecution(exec.name, exec.agent, exec.parent !== undefined, exec.toolSet)
      if (tool === undefined) throw new ToolNotFoundError(exec.name)
      const replaced = this.createSuccessResult(exec, tool, decision.value)
      return this.markCanonical(exec, {
        ...replaced,
        ...additionalContexts.length > 0 ? { additionalContexts } : {},
      })
    }
    return this.markCanonical(exec, {
      ...result,
      ...decision.content !== undefined ? { content: decision.content } : {},
      ...additionalContexts.length > 0 ? { additionalContexts } : {},
    })
  }

  /** Registry-normalized results and the exact dispatch that validated each value. */
  private readonly canonicalResults = new WeakMap<object, ToolExecutionToken>()

  /** Mark one registry-normalized result as canonical only for its owning dispatch. */
  private markCanonical<T extends ToolExecutionResult>(exec: ToolExecution, result: T): T {
    this.canonicalResults.set(result, exec.token)
    return result
  }

  /** Snapshot, validate, render, and optionally project one successful body value. */
  private createSuccessResult(exec: ToolExecution, tool: ToolDefinition, candidate: unknown): ToolExecutionSuccess {
    const detached = snapshotToolValue(tool.name, candidate)
    const violations = validateJsonSchemaValue(tool.output.schema, detached, 'value')
    if (violations.length > 0) throw new ToolOutputError(tool.name, violations)
    const value = deepFreeze(detached)
    let rendered: ContentBlock[]
    try {
      rendered = tool.output.render(exec.arguments, value)
    } catch (error: unknown) {
      throw projectionError(tool.name, 'render', error)
    }
    const content = snapshotProjection(tool.name, 'render', rendered)
    let meta: JsonValue | undefined
    if (tool.output.presentationMeta !== undefined) {
      let projected: JsonValue
      try {
        projected = tool.output.presentationMeta(exec.arguments, value)
      } catch (error: unknown) {
        throw projectionError(tool.name, 'presentationMeta', error)
      }
      meta = snapshotProjection(tool.name, 'presentationMeta', projected)
    }
    const concludesTurn = this.concludingExecutions.has(exec)
    return this.markCanonical(exec, this.materializeFinalResult({
      isError: false,
      value,
      content,
      ...meta !== undefined ? { meta } : {},
      ...concludesTurn ? { concludesTurn: true as const } : {},
    }) as ToolExecutionSuccess)
  }

  /** Normalize an around-dispatch wrapper's authored result through the owning output contract. */
  private normalizeDispatchResult(exec: ToolExecution, result: ToolExecutionResult): ToolExecutionResult {
    if (this.canonicalResults.get(result) === exec.token) return result
    if (result.isError) {
      return this.markCanonical(exec, {
        isError: true,
        error: result.error,
        content: result.content,
        ...result.meta !== undefined ? { meta: result.meta } : {},
        ...result.additionalContexts !== undefined ? { additionalContexts: result.additionalContexts } : {},
      })
    }
    const tool = this.resolveExecution(exec.name, exec.agent, exec.parent !== undefined, exec.toolSet)
    if (tool === undefined) throw new ToolNotFoundError(exec.name)
    const normalized = this.createSuccessResult(exec, tool, result.value)
    return this.markCanonical(exec, {
      ...normalized,
      ...result.additionalContexts !== undefined ? { additionalContexts: result.additionalContexts } : {},
    })
  }

  /** Materialize the authoritative commit outcome once, immediately before `tools/result`. */
  private materializeFinalResult(result: ToolExecutionResult): ToolExecutionResult {
    const presentation = {
      content: result.content,
      ...result.meta !== undefined ? { meta: result.meta } : {},
      ...result.additionalContexts !== undefined ? { additionalContexts: result.additionalContexts } : {},
    }
    if (result.isError) {
      return materializePresentation({ isError: true as const, error: result.error, ...presentation })
    }
    const detached = materializePresentation({
      isError: false as const,
      ...presentation,
      ...result.concludesTurn === true ? { concludesTurn: true as const } : {},
    })
    return deepFreeze({ ...detached, value: result.value })
  }
}

/** Convert one projector exception into the canonical invalid-output failure. */
function projectionError(toolName: string, projector: 'render' | 'presentationMeta', error: unknown): ToolOutputError {
  return new ToolOutputError(toolName, [`output.${projector} failed: ${toolErrorMessage(error)}`])
}

/** Snapshot one projector result before later durable-result materialization. */
function snapshotProjection<T>(toolName: string, projector: 'render' | 'presentationMeta', candidate: T): T {
  try {
    const detached = snapshotJsonValue(candidate)
    if (detached === undefined) {
      throw new ToolOutputError(toolName, [`output.${projector} returned non-lossless JSON`])
    }
    return detached
  } catch (error: unknown) {
    if (error instanceof ToolOutputError) throw error
    throw projectionError(toolName, projector, error)
  }
}

/** Snapshot one body or policy value into the canonical invalid-output failure class. */
function snapshotToolValue(toolName: string, candidate: unknown): JsonValue {
  try {
    const detached = snapshotJsonValue(candidate)
    if (detached === undefined) throw new ToolOutputError(toolName, ['value is not lossless JSON'])
    return detached as JsonValue
  } catch (error: unknown) {
    if (error instanceof ToolOutputError) throw error
    throw new ToolOutputError(toolName, [`value snapshot failed: ${toolErrorMessage(error)}`])
  }
}

/**
 * Best-effort human-readable message from an arbitrary thrown value: Error
 * instances use `.message`; non-Error objects with a string `message`
 * property (e.g. `throw { message: 'denied' }`) use it too; everything else
 * is stringified.
 * @param error - thrown value from a tool or policy callback.
 * @returns a printable failure message, including for hostile thrown values.
 */
export function toolErrorMessage(error: unknown): string {
  try {
    if (error instanceof Error) return error.message
    if (typeof error === 'object' && error !== null
      && 'message' in error && typeof error.message === 'string') {
      return error.message
    }
    return String(error)
  } catch {
    // A hostile thrown value can trap `instanceof`, property access, or string
    // coercion. Error normalization is the outermost safety boundary, so its
    // fallback must itself be total.
    return '<unprintable thrown value>'
  }
}

/** Derive one failure message from policy feedback without changing its rendered blocks. */
function failureMessageFromContent(content: ContentBlock[]): string {
  const text = content
    .map(block => block.type === 'text' ? block.text : `[${block.type} content]`)
    .join('\n')
  return text.length > 0 ? text : 'tool result blocked by post-execute policy'
}

/** Snapshot and freeze one durable tool-result projection or reject lossy data. */
function materializePresentation<T>(candidate: T): T {
  const detached = snapshotJsonValue(candidate)
  if (detached === undefined) {
    throw new TypeError('tool result must be losslessly JSON-serializable')
  }
  return deepFreeze(detached)
}

/** Whether a result still reports the exact failure the effect owner recorded, with its original identity. */
function carriesFailure(result: ToolExecutionResult, failure: Error): boolean {
  const info = errorInfo(failure)
  const reported = result.error
  return reported?.message === failure.message && reported.info?.name === info?.name && reported.info?.code === info?.code
}

/** Structured `{ name, code }` for a thrown HarnessError, else undefined. */
function errorInfo(error: unknown): ToolErrorInfo | undefined {
  try {
    return error instanceof HarnessError ? { name: error.name, code: error.code } : undefined
  } catch {
    return undefined
  }
}

/** Materialize a non-granting approval outcome as a denial with routable `ApprovalError` identity. */
function approvalDenial(reason: string, code: ApprovalErrorCode): Extract<PreToolDecision, { kind: 'deny' }> {
  return { kind: 'deny', reason, info: { name: APPROVAL_ERROR_NAME, code } }
}

/** Whether a value thrown after cancellation is that cancellation and carries no identity of its own. */
function isUnclassifiedCancellation(error: unknown, signal: AbortSignal): boolean {
  if (errorInfo(error) !== undefined) return false
  try {
    return error === signal.reason || (error instanceof Error && error.name === 'AbortError')
  } catch {
    // A value whose prototype or `name` cannot be read is not a recognizable cancellation.
    return false
  }
}

/** Mint a same-process correlation token whose identity is its value. */
function createExecutionToken(): ToolExecutionToken {
  return Symbol('ocean.tool.execution') as ToolExecutionToken
}

function toolErrorResult(error: unknown, info = errorInfo(error)): ToolExecutionResult {
  const message = toolErrorMessage(error)
  return {
    content: [{ type: 'text', text: `Error: ${message}` }],
    isError: true,
    error: { message, ...info ? { info } : {} },
  }
}

/** Read live abort state across an await without treating it as synchronously immutable. */
function isAborted(signal: AbortSignal): boolean {
  return signal.aborted
}

/**
 * Fuse caller and wrapper cancellation without nesting `AbortSignal.any`.
 * Keeping the relay dispatch-scoped also removes listeners when work settles.
 */
function fuseToolSignals(caller: AbortSignal, wrapper: AbortSignal): FusedToolSignal {
  if (caller === wrapper) return { signal: caller, dispose() {} }

  const controller = new AbortController()
  let listening = false
  const dispose = (): void => {
    if (!listening) return
    listening = false
    caller.removeEventListener('abort', abortFromCaller)
    wrapper.removeEventListener('abort', abortFromWrapper)
  }
  const abortFrom = (source: AbortSignal): void => {
    const reason: unknown = source.reason
    controller.abort(reason)
    dispose()
  }
  const abortFromCaller = (): void => { abortFrom(caller) }
  const abortFromWrapper = (): void => { abortFrom(wrapper) }

  if (wrapper.aborted) abortFromWrapper()
  else if (caller.aborted) abortFromCaller()
  else {
    listening = true
    caller.addEventListener('abort', abortFromCaller, { once: true })
    wrapper.addEventListener('abort', abortFromWrapper, { once: true })
  }
  return { signal: controller.signal, dispose }
}

/** Canonical result when cancellation supersedes success after body invocation. */
function toolAbortedResult(prior?: ToolExecutionResult): ToolExecutionResult {
  const additionalContexts = prior?.additionalContexts ?? []
  return {
    content: [{ type: 'text', text: 'Error: tool call aborted' }],
    isError: true,
    error: {
      message: 'tool call aborted',
      info: { name: 'AbortError', code: TOOL_ABORTED },
    },
    ...additionalContexts.length > 0 ? { additionalContexts } : {},
  }
}

/** Canonical result when cancellation prevents tool body invocation. */
function toolAbortedBeforeDispatchResult(prior?: ToolExecutionResult): ToolExecutionResult {
  const additionalContexts = prior?.additionalContexts ?? []
  return {
    content: [{ type: 'text', text: 'Error: tool call aborted before dispatch' }],
    isError: true,
    error: {
      message: 'tool call aborted before dispatch',
      info: { name: 'AbortError', code: TOOL_ABORTED_BEFORE_DISPATCH },
    },
    ...additionalContexts.length > 0 ? { additionalContexts } : {},
  }
}

export { executeToolBatch } from './batch.ts'
