---
kind: upgrade-guide
description: "Team gains the user relay: the browser agentTeams/sendUserMessage endpoint, the required team/user-intent log event, member-side delivery dedup by the host-minted operation id, and the coordinator's typed team-user-intent reconstruction; readers older than this release refuse logs that contain the new event."
---

# Relay user messages to Team members through the required team/user-intent event

English | [中文](guide.zh.md)

## Change

Team gains the user relay: the browser `agentTeams/sendUserMessage` endpoint under the `sessions:write` device scope sends the user's message from the Lead's team context to one continuable member. The relay's durable origin is the required `team/user-intent` v1 event `{ version: 1; teamId: TeamId; intent: { operationId, childId, childName?, text } }` in the Lead Session; its strict writer checkpoint confirms the fact before delivery starts, and an unconfirmed append reports `TEAM_USER_INTENT_PERSISTENCE_UNCONFIRMED` without delivering. Delivery is not part of the fact's transaction and returns `{ kind: 'accepted', messageId }` or `{ kind: 'refused', reason }`; a refusal keeps the fact pending, and a repeat of the same operation must repeat the exact member and text or reports `TEAM_OPERATION_MISMATCH`. The text is bounded at 16384 UTF-16 code units, and this slice relays text only.

The member receives the text as its own user input carrying the host-minted operation id and dedups deliveries by it: a repeat resolves to the message the operation already produced — pending in either inbox or consumed into the conversation, including after a cold resume — instead of a second copy. Member Sessions record consumed operations in the new `subagentPromptOperations` projection at checkpoint version 1. The delivery contract gains the `SubagentPromptOperationId` brand: the non-remote `relayPrompt` requires it, and the browser `subagents/prompt` endpoint refuses requests that carry it with `gateway/bad-request`; browser callers keep identifying themselves with `requestId`.

The Lead reconstructs each intent without a conversation marker at its next step as a `user/message` with the new `team-user-intent` message source, the loop persists it like any step input, and the fold marks the operation materialized from that event, so reconstruction happens exactly once and survives restarts. An idle Lead is not woken. The `agentTeam` projection checkpoint moves from state version 10 to 11; older checkpoints rebuild from the unchanged Session log, and logs containing `team/user-intent` refuse to open on older builds (required, no `ignorable` marker). The Session format version is unchanged, and the change is acknowledged as same-version.

## Migration

1. In code that reads Session logs written by this release, handle `team/user-intent` as required; a skipped intent loses the relayed user text's durable origin and the coordinator's reconstruction.
2. Treat `agentTeam` checkpoint rows `ver: 10` as rebuild triggers; parse `ver: 11` rows with the `intents` and `materializedIntents` fields.
3. Handle the `subagentPromptOperations` checkpoint rows `ver: 1` on member Sessions when reading relay dedup state.
4. Never send `operationId` from browser callers of `subagents/prompt`; identify with `requestId`. Host-owned relays call `relayPrompt`.
5. Add `agentTeams/sendUserMessage` to `sessions:write` device scope grants.
6. Render unknown `source.kind` values, including `team-user-intent`, by content instead of failing.
7. Run `pnpm run verify-upgrade-guides` to confirm acceptance.
