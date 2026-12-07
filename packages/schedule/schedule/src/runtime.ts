/** Host timer over standalone tasks; target Session activation is a delivery operation. */
import { randomUUID } from 'node:crypto'
import { createUserMessage } from '@ocean/ocean-llm'
import type { MessageId } from '@ocean/ocean-llm/brand'
import type { ContextFormed, UserMessage } from '@ocean/ocean-llm'
declare module '@ocean/ocean-llm' {
  interface MessageSourceMap {
    'schedule': { kind: 'schedule' } & ContextFormed
  }
}
import { SessionId, type SessionId as SessionIdType } from '@ocean/ocean-session'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@ocean/ocean-agent'
import { SessionPersistenceNotFoundError } from '@ocean/ocean-session-persistence'
import { RemoteError } from '@ocean/ocean-typert-protocol'
import type {} from '@ocean/ocean-api-session-controller'
import type {} from '@ocean/ocean-session-title'
import type {} from '@ocean/ocean-workspace'
import {
  isRecurringScheduleRecord, MIN_EVERY_INTERVAL_SECONDS, renderRecurringReminderBatchFraming, renderReminderFraming,
  resolveRecurringOccurrence, type RecurringOccurrence,
} from './domain.ts'
import { formatScheduleLocalTime } from './domain.ts'
import { appendDelivery } from './delivery-history.ts'
import type { KvTable } from '@ocean/ocean-storage-domain'
import type { ScheduleAdmission, ScheduleTask } from './storage.ts'
import type { DeliveryRetentionBounds, ScheduleDeliveryReceipt, ScheduleId, ScheduleSessionCreateSpec } from './types.ts'

/** Largest delay Node timers represent without clamping. */
export const MAX_TIMER_DELAY_MS = 2_147_483_647

/** Fixed per-task delivery floor interval, timed or manual, of a target other than `new`; it matches the shortest recurrence spacing. */
export const MIN_DELIVERY_INTERVAL_MS = MIN_EVERY_INTERVAL_SECONDS * 1_000

/** Resolved deployment limits of one runtime. */
export interface ScheduleRuntimeLimits {
  /** Retention window and record cap applied on each delivery commit. */
  readonly retention: DeliveryRetentionBounds
  /** Delivery floor interval of one task whose every delivery creates a Session. */
  readonly newSessionIntervalMs: number
}

/** Target Session of one delivery and its live Agent. */
interface DeliveryTarget {
  readonly sessionId: SessionIdType
  readonly agent: Agent
}

/** Pending placement of a reserved Session, performed between two reads under the Schedule guard. */
class WorkspacePlacement extends Error {
  constructor(readonly sessionId: SessionIdType, readonly cwd: string) {
    super('Workspace placement requires releasing the Schedule writer lock')
  }
}

/** Message identity, acknowledgment time, and, while a delivered task holds its slot, Agent activity of one enqueued reminder. */
interface SentReminder {
  readonly deliveredAt: string
  readonly execution: Promise<void> | undefined
}

/**
 * Return the Session whose due recurring tasks share one message.
 * @param task - Due task.
 * @returns Target Session of a recurring `session` task, or undefined for a task delivered alone.
 */
function batchSessionOf(task: ScheduleTask): SessionIdType | undefined {
  const { target, record } = task
  return target.kind === 'session' && isRecurringScheduleRecord(record)
    ? target.sessionId
    : undefined
}

/** Owns at most one timer across recomputations; delivery and management share the serialized operation. */
export class ScheduleRuntime {
  private timer: ReturnType<typeof setTimeout> | undefined
  private running: Promise<void> | undefined
  private readonly operations = new Set<Promise<unknown>>()
  private readonly executing = new Set<ScheduleId>()
  private stopping = false
  private requested = false

  /**
   * @param ctx - Host services used to resume and enqueue.
   * @param tasks - Current durable tasks.
   * @param serialize - Serialize delivery against management writes.
   * @param commit - Persist one task value and publish its change; delivery commits status, target, and receipt together.
   * @param changed - Publish a change that has no task write, such as an execution reaching whole-agent idle.
   * @param limits - Resolved retention and new-Session admission limits.
   * @param admissions - Durable operations keyed by the reminder message identity.
   * @param resolveAgent - Host fallback after embedding activation handlers delegate.
   */
  constructor(
    private readonly ctx: Context,
    private readonly tasks: () => readonly ScheduleTask[],
    private readonly serialize: <T>(work: () => Promise<T>) => Promise<T>,
    private readonly commit: (task: ScheduleTask) => Promise<void>,
    private readonly changed: () => void,
    private readonly limits: ScheduleRuntimeLimits,
    private readonly admissions: Pick<KvTable<MessageId, ScheduleAdmission>, 'entries' | 'put' | 'delete'>,
    private readonly resolveAgent: (sessionId: SessionIdType) => Promise<Agent>,
  ) {}

  /**
   * Recompute the nearest obligation after startup or a durable change.
   * Dispatch failures are logged; refused admission does not retry automatically.
   */
  requestDrive(): void {
    if (this.stopping) return
    this.requested = true
    this.clearTimer()
    if (this.running !== undefined) return
    let run: Promise<void>
    try {
      run = this.ctx.agents.withoutInitiator(async () => {
        while (this.requested && !this.stopping) {
          this.requested = false
          await this.transact(placed => this.drive(placed))
        }
      })
    } catch (error: unknown) {
      // Ancestor unloading closes initiator admission before runtime cleanup runs.
      this.requested = false
      this.ctx.logger.warn(`schedule: dispatch stopped: ${String(error)}`)
      return
    }
    this.running = run
    void run.catch((error: unknown) => {
      this.ctx.logger.warn(`schedule: dispatch stopped: ${String(error)}`)
    }).finally(() => {
      this.running = undefined
      /* v8 ignore next -- a request can arrive in the microtask gap between the drive loop and this finalizer. */
      if (this.requested && !this.stopping) this.requestDrive()
    })
  }

  /** Stop the timer and drain an accepted delivery before storage closes. */
  async dispose(): Promise<void> {
    this.stopping = true
    this.clearTimer()
    // requestDrive reports execution failures; teardown only waits for quiescence.
    await this.running?.catch(() => undefined)
    await Promise.allSettled(this.operations)
  }

  /**
   * Queue one manual execution without consuming or moving its scheduled occurrence.
   * @param id - Canonical task identity resolved again inside the shared transaction.
   * @param signal - Cancellation checked after entering the transaction and before delivery.
   * @returns Admission and task state after durable Session inbox acknowledgement, or undefined when deleted first.
   */
  async runNow(id: ScheduleId, signal?: AbortSignal): Promise<
    { readonly task: ScheduleTask; readonly admitted: boolean } | undefined
  > {
    return this.ctx.agents.withoutInitiator(() => this.transact(async (placed) => {
      signal?.throwIfAborted()
      const blocked = await this.recoverAdmissions(placed, id)
      const task = this.tasks().find(candidate => candidate.record.id === id)
      if (task === undefined) return
      if (blocked.has(id) || this.executing.has(id)
        || this.nextAdmissionAt(task) > Date.now()
        || await this.recoverOutstandingExecution(task)) {
        return { task, admitted: false }
      }
      signal?.throwIfAborted()
      const target = await this.resolveTarget(task, placed)
      // Restoration can outlive cancellation; admission starts only after this check.
      signal?.throwIfAborted()
      if (this.stopping) throw new Error('Schedule runtime is stopping')
      // Sample the occurrence after Session restoration, which can take longer than one recurrence interval.
      const occurrenceAt = new Date(Date.now()).toISOString()
      const text = renderReminderFraming({ ...task.record, scheduledAt: occurrenceAt })
      await this.admit(target, text, [{ task, occurrence: { occurrenceAt } }], true)
      const delivered = this.tasks().find(candidate => candidate.record.id === id)
      return delivered === undefined ? undefined : { task: delivered, admitted: true }
    }))
  }

  /**
   * Whether a queued or running execution holds this task's slot.
   * @param id - Task identity.
   * @returns Whether a delivery to the task's reused target Session has not yet reached whole-agent idle; a `new` target holds no slot.
   */
  isExecutionActive(id: ScheduleId): boolean {
    return this.executing.has(id)
  }

  /**
   * End of this task's current minimum delivery interval.
   * @param task - Current durable task state.
   * @returns Epoch milliseconds while the interval remains in the future.
   */
  deliveryFloorEnd(task: ScheduleTask): number | undefined {
    const end = this.nextAdmissionAt(task)
    return end > Date.now() ? end : undefined
  }

  private clearTimer(): void {
    if (this.timer !== undefined) clearTimeout(this.timer)
    this.timer = undefined
  }

  /** Workspace archive may call Schedule under its own guard. Release Schedule for placement, then recheck the task. */
  private transact<T>(work: (placed: ReadonlyMap<SessionIdType, string>) => Promise<T>): Promise<T> {
    const operation = this.withPlacement(work)
    this.operations.add(operation)
    const finish = () => { this.operations.delete(operation) }
    void operation.then(finish, finish)
    return operation
  }

  private async withPlacement<T>(work: (placed: ReadonlyMap<SessionIdType, string>) => Promise<T>): Promise<T> {
    const placed = new Map<SessionIdType, string>()
    while (true) {
      try {
        return await this.serialize(() => work(placed))
      } catch (placement) {
        if (!(placement instanceof WorkspacePlacement)) throw placement
        await this.joinWorkspace(placement.sessionId, placement.cwd)
        if (this.stopping) throw new Error('Schedule runtime is stopping')
        placed.set(placement.sessionId, placement.cwd)
      }
    }
  }

  private async drive(placed: ReadonlyMap<SessionIdType, string>): Promise<void> {
    this.clearTimer()
    const failed = await this.recoverAdmissions(placed)
    const handled = new Set<ScheduleId>()
    const scanNow = Date.now()
    const due = this.tasks().filter(task => task.status === 'active' && !failed.has(task.record.id)
      && !this.executing.has(task.record.id)
      && Date.parse(task.record.scheduledAt) <= scanNow)
    for (const task of due) {
      if (this.stopping) return
      if (handled.has(task.record.id)) continue
      const session = batchSessionOf(task)
      const group = session === undefined ? [task] : due.filter(candidate => batchSessionOf(candidate) === session)
      for (const member of group) handled.add(member.record.id)
      for (const id of await this.deliverDue(group, session !== undefined, placed)) failed.add(id)
    }
    if (this.stopping) return
    const next = this.tasks().filter(task => task.status === 'active'
      && !failed.has(task.record.id)
      && !this.executing.has(task.record.id))
      .reduce<number | undefined>((at, task) => {
        const target = Math.max(Date.parse(task.record.scheduledAt), this.nextAdmissionAt(task))
        return at === undefined ? target : Math.min(at, target)
      }, undefined)
    if (next !== undefined) {
      this.timer = setTimeout(() => { this.timer = undefined; this.requestDrive() },
        Math.max(0, Math.min(next - Date.now(), MAX_TIMER_DELAY_MS)))
      this.timer.unref()
    }
  }

  /**
   * Deliver one due group in one message and advance each committed member.
   * @param group - One task, or the due recurring tasks of one target Session.
   * @param batch - Whether the message uses the batch framing.
   * @returns Members that remain due after a failure; the timer skips them until the next drive request.
   */
  private async deliverDue(
    group: readonly ScheduleTask[], batch: boolean, placed: ReadonlyMap<SessionIdType, string>,
  ): Promise<readonly ScheduleId[]> {
    let admitted = group
    const committed = new Set<ScheduleId>()
    try {
      const candidates: ScheduleTask[] = []
      for (const member of group) {
        if (this.nextAdmissionAt(member) > Date.now() || await this.recoverOutstandingExecution(member)) continue
        candidates.push(member)
      }
      // The check precedes target resolution, so a target made future by clock rollback creates no Session.
      const checkedAt = Date.now()
      admitted = candidates.filter(member => Date.parse(member.record.scheduledAt) <= checkedAt)
      const first = admitted[0]
      if (first === undefined) return []
      const target = await this.resolveTarget(first, placed)
      if (this.stopping) return []
      const now = Date.now()
      // Session restoration can span a wall-clock rollback; future members keep their timer obligation.
      admitted = admitted.filter(member => Date.parse(member.record.scheduledAt) <= now)
      const deliveries = admitted.map(task => ({
        task, occurrence: isRecurringScheduleRecord(task.record)
          ? resolveRecurringOccurrence(task.record, now) : { occurrenceAt: task.record.scheduledAt },
      }))
      const single = deliveries[0]
      if (single === undefined) return []
      const text = batch
        ? renderRecurringReminderBatchFraming(deliveries.map(({ task, occurrence }) => ({
          record: task.record, occurrenceAt: occurrence.occurrenceAt,
        })))
        : renderReminderFraming({ ...single.task.record, scheduledAt: single.occurrence.occurrenceAt })
      await this.admit(target, text, deliveries, false, committed)
      return []
    } catch (error: unknown) {
      if (error instanceof WorkspacePlacement) throw error
      // Successful commits and targets made future by clock rollback keep their timer obligation.
      const pending = admitted.filter(member => !committed.has(member.record.id))
      const failedAt = Date.now()
      const ids = pending.map(member => member.record.id)
      this.ctx.logger.warn(`schedule: reminders ${JSON.stringify(ids)} were not acknowledged: ${String(error)}`)
      return pending.filter(member => Date.parse(member.record.scheduledAt) <= failedAt).map(member => member.record.id)
    }
  }

  private async admit(
    target: DeliveryTarget, text: string, group: readonly { task: ScheduleTask; occurrence: RecurringOccurrence }[],
    manual: boolean, committed = new Set<ScheduleId>(),
  ): Promise<void> {
    const message = createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'schedule' } })
    const admission: ScheduleAdmission = {
      targetSessionId: target.sessionId, fromSeq: target.agent.session.seq, text, manual,
      members: group.map(({ task, occurrence }) => ({
        id: task.record.id, prompt: task.record.prompt, revision: task.updatedAt ?? null, timingKind: task.record.kind, ...occurrence,
        ...task.lastDelivery === undefined ? {} : { previousMessageId: task.lastDelivery.messageId },
      })),
    }
    await this.admissions.put(message.id, admission)
    await this.deliverAdmission(target.agent, message, admission, committed)
  }

  private async deliverAdmission(
    agent: Agent, message: UserMessage, admission: ScheduleAdmission, committed: Set<ScheduleId>,
  ): Promise<void> {
    const held = this.tasks().filter(task => task.target.kind !== 'new'
      && admission.members.some(member => member.id === task.record.id)).map(task => task.record.id)
    const sent = await this.send(agent, message, held)
    try {
      await this.finishAdmission(message.id, admission, sent.deliveredAt, committed)
    } finally {
      this.settle(held, committed, sent.execution)
    }
  }

  private async finishAdmission(
    messageId: MessageId, admission: ScheduleAdmission, deliveredAt: string, committed: Set<ScheduleId>,
  ): Promise<void> {
    for (const member of admission.members) {
      const task = this.tasks().find(candidate => candidate.record.id === member.id)
      if (task === undefined || task.lastDelivery?.messageId !== member.previousMessageId) continue
      const receipt = { messageId, deliveredAt, scheduledAt: member.occurrenceAt, targetSessionId: admission.targetSessionId }
      const target = task.target.kind === 'new' ? task.pendingDelivery?.targetSessionId : task.target.sessionId
      const unchanged = (task.updatedAt ?? null) === member.revision
      const sameTarget = target === admission.targetSessionId
      const delivered = this.delivered(task, receipt, member.prompt)
      let next = unchanged || sameTarget ? delivered
        : { ...task, updatedAt: delivered.updatedAt, lastDelivery: receipt, deliveryHistory: delivered.deliveryHistory }
      if (!admission.manual && (unchanged || sameTarget && task.status === 'active'
        && task.record.scheduledAt <= member.occurrenceAt && this.matchesOccurrence(task.record, member))) {
        next = {
          ...next, record: { ...task.record, scheduledAt: member.nextScheduledAt ?? member.occurrenceAt },
          status: member.nextScheduledAt === undefined ? 'ended' : 'active',
        }
      }
      await this.commit(next)
      committed.add(member.id)
    }
    await this.admissions.delete(messageId)
  }

  /** Settle durable admissions before considering another message for any overlapping task. */
  private async recoverAdmissions(placed: ReadonlyMap<SessionIdType, string>, id?: ScheduleId): Promise<Set<ScheduleId>> {
    const blocked = new Set<ScheduleId>()
    for (const [messageId, admission] of this.admissions.entries()) {
      if (id !== undefined && !admission.members.some(member => member.id === id)) continue
      try {
        const pending = admission.members.filter((member) => {
          const task = this.tasks().find(candidate => candidate.record.id === member.id)
          return task !== undefined && task.lastDelivery?.messageId === member.previousMessageId
        })
        if (pending.length === 0) {
          await this.admissions.delete(messageId)
          continue
        }
        const savedReceipt = this.tasks().find(task => task.lastDelivery?.messageId === messageId)?.lastDelivery
        if (savedReceipt !== undefined) {
          await this.finishAdmission(messageId, admission, savedReceipt.deliveredAt, new Set())
          if (id !== undefined) blocked.add(id)
          continue
        }
        const live = this.ctx.sessions.get(admission.targetSessionId)
        if (live !== undefined && !await this.ctx.sessions.flush(live)) {
          throw new Error('Session persistence did not acknowledge the pending reminder')
        }
        let accepted = false
        try {
          await using handle = await this.ctx.sessionPersistence.open(admission.targetSessionId, 'read')
          const { events } = await handle.read(Math.max(handle.inheritedEventCount, admission.fromSeq))
          accepted = events.some(event => event.type === 'agent/inbox/spliced'
            && event.data.inserted.some(message => message.id === messageId && message.source.kind === 'schedule'))
        } catch (error: unknown) {
          if (!(error instanceof SessionPersistenceNotFoundError)) throw error
        }
        if (accepted) {
          await this.finishAdmission(messageId, admission, new Date(Date.now()).toISOString(), new Set())
        } else {
          const current = this.tasks()
          const first = current.find(task => task.record.id === admission.members[0]?.id)
          if (first === undefined || admission.members.some((member) => {
            const task = current.find(candidate => candidate.record.id === member.id)
            return task === undefined || (task.updatedAt ?? null) !== member.revision
          })) {
            await this.admissions.delete(messageId)
            continue
          }
          const target = await this.resolveTarget(first, placed)
          if (target.sessionId !== admission.targetSessionId) throw new Error('Pending reminder target changed')
          await this.deliverAdmission(target.agent, {
            role: 'user', id: messageId, source: { kind: 'schedule' }, content: [{ type: 'text', text: admission.text }],
          }, admission, new Set())
        }
        if (id !== undefined) blocked.add(id)
      } catch (error: unknown) {
        if (error instanceof WorkspacePlacement) throw error
        for (const member of admission.members) {
          const task = this.tasks().find(candidate => candidate.record.id === member.id)
          if (task !== undefined && task.lastDelivery?.messageId === member.previousMessageId) blocked.add(member.id)
        }
        this.ctx.logger.warn(`schedule: could not settle reminder "${messageId}": ${String(error)}`)
      }
    }
    return blocked
  }

  /** Earliest wall-clock instant at which this task may admit another delivery. */
  private nextAdmissionAt(task: ScheduleTask): number {
    const receipt = task.lastDelivery
    if (receipt === undefined) return Number.NEGATIVE_INFINITY
    const interval = task.target.kind === 'new' ? this.limits.newSessionIntervalMs : MIN_DELIVERY_INTERVAL_MS
    const occurrence = Date.parse(receipt.scheduledAt)
    // An occurrence whose successor already keeps the interval anchors the floor, so acknowledgment latency neither
    // accumulates across occurrences nor carries a deferral forward.
    const anchor = Date.parse(task.record.scheduledAt) - occurrence >= interval ? occurrence : Date.parse(receipt.deliveredAt)
    return anchor + interval
  }

  /** Whether the Workspace registry lists this Session as archived; without a registry, no Session is archived. */
  private archived(sessionId: SessionIdType): boolean {
    return this.ctx.get('workspaceRegistry')?.archivedSessionIds.includes(sessionId) ?? false
  }

  /**
   * Reconstruct a still-queued last delivery after a Host restart without storing model completion state.
   * @param task - Task whose last delivered message may still wait in its target inbox.
   * @returns Whether the task holds its slot for that delivery; a woken reminder of a `new` target holds none.
   */
  private async recoverOutstandingExecution(task: ScheduleTask): Promise<boolean> {
    if (this.executing.has(task.record.id)) return true
    const receipt = task.lastDelivery
    // The archived-Session gate blocks the turn that a requeued reminder would wake.
    if (receipt === undefined || this.archived(receipt.targetSessionId)) return false
    let agent: Agent
    try {
      agent = await this.activate(receipt.targetSessionId)
    } catch (error: unknown) {
      this.ctx.logger.warn(`schedule: could not restore the last delivery's Session for task "${task.record.id}": ${String(error)}`)
      return false
    }
    const message = [...agent.inbox.nextTurn, ...agent.inbox.nextStep].find(candidate => candidate.id === receipt.messageId)
    if (message === undefined) return false
    const held = this.tasks().filter(candidate => candidate.target.kind !== 'new'
      && candidate.lastDelivery?.messageId === receipt.messageId
      && candidate.lastDelivery.targetSessionId === receipt.targetSessionId).map(candidate => candidate.record.id)
    for (const id of held) this.executing.add(id)
    try {
      if (agent.status === 'idle') {
        // A restored inbox does not wake an idle Agent by itself. Requeue the
        // same identity at the next-turn tail so followup opens its driver
        // without creating a second logical delivery or Session.
        agent.inbox.remove(message.id)
        agent.followup(message)
        const execution = held.length > 0 ? agent.whenIdle() : undefined
        const flushed = await this.ctx.sessions.flush(agent.session)
        if (!flushed) throw new Error('Session persistence did not acknowledge the recovered reminder')
        if (execution !== undefined) this.watchExecution(held, execution)
      } else if (held.length > 0) {
        this.watchExecution(held, agent.whenIdle())
      }
      return held.includes(task.record.id)
    } catch (error: unknown) {
      for (const id of held) this.executing.delete(id)
      throw error
    }
  }

  /**
   * Enqueue one reminder and wait for Session persistence to acknowledge it.
   * The held tasks hold their slots from the enqueue; a failure releases them.
   */
  private async send(agent: Agent, message: UserMessage, held: readonly ScheduleId[]): Promise<SentReminder> {
    for (const id of held) this.executing.add(id)
    try {
      agent.followup(message)
      // Capture the activity immediately after wakeup. Waiting for durable flush
      // can miss the whole lifecycle of a fast target Agent.
      const execution = held.length > 0 ? agent.whenIdle() : undefined
      const flushed = await this.ctx.sessions.flush(agent.session)
      if (!flushed) throw new Error('Session persistence did not acknowledge the reminder')
      return { deliveredAt: new Date(Date.now()).toISOString(), execution }
    } catch (error: unknown) {
      for (const id of held) this.executing.delete(id)
      throw error
    }
  }

  /** Release each uncommitted held slot now and each committed one at the target Agent's whole-agent idle boundary. */
  private settle(held: readonly ScheduleId[], committed: ReadonlySet<ScheduleId>, execution: Promise<void> | undefined): void {
    for (const id of held) {
      if (!committed.has(id)) this.executing.delete(id)
    }
    const watched = held.filter(id => committed.has(id))
    if (watched.length > 0 && execution !== undefined) this.watchExecution(watched, execution)
  }

  /** Release admitted executions at the target Agent's whole-agent idle boundary, then recompute the timer. */
  private watchExecution(ids: readonly ScheduleId[], execution: Promise<void>): void {
    const finish = (): void => {
      for (const id of ids) this.executing.delete(id)
      if (this.stopping) return
      this.changed()
      this.requestDrive()
    }
    void execution.then(finish, finish)
  }

  /** Apply one receipt to the target, involved Sessions, and history while keeping the scheduled occurrence. */
  private delivered(task: ScheduleTask, receipt: ScheduleDeliveryReceipt, prompt: string): ScheduleTask {
    return {
      ...task,
      target: task.target.kind === 'new_once' ? { kind: 'session', sessionId: receipt.targetSessionId } : task.target,
      // Each delivery of a `new` target creates a Session; recording them all would grow the task without bound.
      involvedSessionIds: task.target.kind === 'new'
        ? task.involvedSessionIds
        : [...new Set([...task.involvedSessionIds, receipt.targetSessionId])],
      updatedAt: new Date(Math.max(
        Date.parse(receipt.deliveredAt),
        task.updatedAt === undefined ? Date.parse(receipt.deliveredAt) : Date.parse(task.updatedAt) + 1,
      )).toISOString(),
      pendingDelivery: undefined,
      ...appendDelivery({ ...task, record: { ...task.record, prompt } }, receipt, this.limits.retention),
    }
  }

  /** Compare the reserved occurrence and its successor with the rule currently awaiting delivery. */
  private matchesOccurrence(record: ScheduleTask['record'], member: ScheduleAdmission['members'][number]): boolean {
    if (member.timingKind !== record.kind) return false
    if (!isRecurringScheduleRecord(record)) return record.scheduledAt === member.occurrenceAt && member.nextScheduledAt === undefined
    const current = resolveRecurringOccurrence(record, Date.parse(member.occurrenceAt))
    return current.occurrenceAt === member.occurrenceAt && current.nextScheduledAt === member.nextScheduledAt
  }

  /**
   * Resolve the delivery target and its live Agent.
   * A `new` target reserves its Session identity in the task before creation, so a failed delivery retries the same
   * Session instead of creating another. A stored reserved identity is resolved first and created only when no Session
   * has it, because the Session controller creates a Session with a different id when the named Session has already
   * started a turn. A created Session joins the Workspace registered at `create.cwd` and takes the task title; a `new`
   * target's title adds its launch time in the task's time zone. Neither step blocks delivery.
   */
  private async resolveTarget(task: ScheduleTask, placed: ReadonlyMap<SessionIdType, string>): Promise<DeliveryTarget> {
    const { target } = task
    const reserved = target.kind === 'new' ? task.pendingDelivery?.targetSessionId : target.sessionId
    // An archived Session cannot run the reminder, including a retry in an already-created reserved Session.
    if (reserved !== undefined && this.archived(reserved)) {
      throw new RemoteError('schedule/target-archived', `Session ${reserved} is archived`, { sessionId: reserved })
    }
    if (target.kind === 'session') {
      return { sessionId: target.sessionId, agent: await this.activate(target.sessionId) }
    }
    let sessionId: SessionIdType
    let agent: Agent | undefined
    if (target.kind === 'new_once') {
      sessionId = target.sessionId
      agent = await this.reservedAgent(sessionId)
    } else if (task.pendingDelivery === undefined) {
      sessionId = SessionId(`session-${randomUUID()}`)
      await this.commit({ ...task, pendingDelivery: { targetSessionId: sessionId } })
    } else {
      sessionId = task.pendingDelivery.targetSessionId
      agent = await this.reservedAgent(sessionId)
    }
    agent ??= await this.createAgent(sessionId, target.create)
    const cwd = target.create.cwd
    if (cwd !== undefined && this.ctx.get('workspaceRegistry') !== undefined && placed.get(sessionId) !== cwd) {
      throw new WorkspacePlacement(sessionId, cwd)
    }
    this.nameSession(agent, task)
    return { sessionId, agent }
  }

  /** Resolve the live Agent of a reserved Session; `undefined` means that no Session has its id yet. */
  private async reservedAgent(sessionId: SessionIdType): Promise<Agent | undefined> {
    try {
      return await this.activate(sessionId)
    } catch (error: unknown) {
      if (error instanceof SessionPersistenceNotFoundError
        || (error instanceof RemoteError && error.code === 'session/not-found')) return undefined
      throw error
    }
  }

  /** Resolve through the embedding's activation owner, with the injected Web controller as fallback. */
  private activate(sessionId: SessionIdType): Promise<Agent> {
    return this.ctx.waterfall('schedule/resolve-agent', sessionId, () => this.resolveAgent(sessionId))
  }

  /** Create a reserved Session with the target's working directory and Agent preset, then resolve its live Agent. */
  private async createAgent(sessionId: SessionIdType, create: ScheduleSessionCreateSpec): Promise<Agent> {
    const controller = this.ctx.get('sessionController')
    if (controller === undefined) throw new Error('schedule: no Session creation provider')
    await controller.create({
      sessionId,
      ...(create.cwd === undefined ? {} : { cwd: create.cwd }),
      ...(create.agentPreset === undefined ? {} : { agentPreset: create.agentPreset }),
    })
    return this.activate(sessionId)
  }

  /** Attach a created Session to the Workspace registered at its directory; a failure is logged and does not stop delivery. */
  private async joinWorkspace(sessionId: SessionIdType, cwd: string): Promise<void> {
    const registry = this.ctx.get('workspaceRegistry')
    if (registry === undefined) return
    try {
      await (await registry.resolveByPath(cwd))?.attachSession(sessionId)
    } catch (error: unknown) {
      this.ctx.logger.warn(`schedule: Session ${sessionId} did not join the Workspace at ${cwd}: ${String(error)}`)
    }
  }

  /** Name a created Session that has no title yet; a failure is logged and does not stop delivery. */
  private nameSession(agent: Agent, task: ScheduleTask): void {
    const titles = this.ctx.get('sessionTitle')
    if (titles === undefined || titles.get(agent.session) !== undefined) return
    const { title } = task.record
    try {
      titles.rename(agent.session, task.target.kind === 'new' ? `${title} · ${formatScheduleLocalTime(task.record, new Date().toISOString()).slice(0, 16).replace('T', ' ')}` : title)
    } catch (error: unknown) {
      this.ctx.logger.warn(`schedule: Session ${agent.id} was not named: ${String(error)}`)
    }
  }
}
