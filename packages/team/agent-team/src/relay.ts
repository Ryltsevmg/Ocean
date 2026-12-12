/** Coordinator-side reconstruction of Team user relay intents. */

import type { Context } from '@deepseek-ai/cordis'
import type { PreStepDecision } from '@ocean/ocean-agent'
import { boundContextSummary, createUserMessage } from '@ocean/ocean-llm'
import type { ProjectionHandle } from '@ocean/ocean-session-projection'
import type { TeamProjectionState } from './projection.ts'
import type { TeamUserIntentSnapshot } from './types.ts'

/**
 * Build the coordinator-visible reconstruction of one relay intent. The text
 * is framed as an account of a relay toward the member — never as a direct
 * coordinator turn — and the typed source names the fact's operation and
 * member, so consumers separate relayed user text from input addressed to the
 * coordinator.
 * @param intent - the durable relay intent to reconstruct.
 * @returns the durable user-message representation for the coordinator's step.
 */
export function buildIntentReconstruction(intent: TeamUserIntentSnapshot): ReturnType<typeof createUserMessage> {
  const member = intent.childName ?? intent.childId
  const summary = `User asked to send teammate ${member} a message`
  return createUserMessage({
    content: [{ type: 'text', text: `${summary}: ${intent.text}` }],
    source: {
      kind: 'team-user-intent',
      form: 'notice',
      summary: boundContextSummary(summary),
      operationId: intent.operationId,
      childId: intent.childId,
    },
  })
}

/**
 * Install the coordinator pre-step reconstruction for the Team service. At
 * every root pre-step, relay intents without a conversation marker are
 * reconstructed from the projected facts and offered to the step; the loop
 * persists each reconstruction once as the step admits it, and the fold
 * records that marker from the persisted event, so restarts and replays
 * derive the same set without duplicates.
 * @param ctx - Team service context whose agent events carry root pre-steps.
 * @param projection - Team state registration owned by the Team service.
 * @returns the effect disposer.
 */
export function installIntentReconstruction(
  ctx: Context,
  projection: ProjectionHandle<TeamProjectionState>,
): () => void {
  return ctx.on('agent/pre-step', async ({ agent }, next): Promise<PreStepDecision> => {
    const decision = await next()
    if (decision.kind !== 'enter' || agent.session.header.origin === 'subagent') return decision
    const state = projection.stateOf(agent.session)
    if (state.failure !== undefined) return decision
    const pending = state.intents.filter(intent => !state.materializedIntents.includes(intent.operationId))
    if (pending.length === 0) return decision
    return { ...decision, messages: [...decision.messages, ...pending.map(buildIntentReconstruction)] }
  })
}
