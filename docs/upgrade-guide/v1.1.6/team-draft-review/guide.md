---
kind: upgrade-guide
description: "Team gains owner-submitted result drafts, Lead-assigned reviewers, preliminary reviews with blocking findings, the Lead's version decision, the coordinator's durable Team-level pause, the required team/draft and team/pause log events, and the browser delivery of the pause wire view and three agentTeams endpoints; readers older than this release refuse logs that contain the new events."
---

# Read Team result-draft facts and the required team/draft and team/pause events

English | [中文](guide.zh.md)

## Change

Team gains the result-draft chain: the current task owner submits an immutable bounded snapshot with `team_draft_submit`, the Lead assigns the independent reviewer with `team_draft_assign_reviewer`, the assigned reviewer records a preliminary review with `team_draft_review`, and the Lead records the version decision with `team_draft_accept` — `accept` requires a review without unresolved blocking findings; `team_draft_get` reads the facts with staleness marks. Each mutation appends a required `team/draft` event to the Team Lead Session, reports `confirmed: true` only from its own event's strict writer checkpoint, and reports `TEAM_DRAFT_PERSISTENCE_UNCONFIRMED` when it appended but cannot confirm. Reads never report a confirmed chain, a decision never completes its task or acts externally, and any later task or draft revision change supersedes it.

The root records the coordinator's Team-level pause via the `team_pause` tool or `setPaused` as the required `team/pause` v1 event `{ version: 1; paused: boolean; note?: string }`: while paused, new spawn assignments and writer-task operations are refused (`TEAM_PAUSED`); running children, reads, and ordinary task mutations continue. It holds while the board is off and across restart; clearing needs an explicit `paused: false`; unknown durability reports `TEAM_PAUSE_PERSISTENCE_UNCONFIRMED`. The `agentTeam` projection checkpoint moves from state version 7 through 9 to 10; older checkpoints rebuild from the unchanged Session log, and logs containing either event refuse to open on older builds (required, no `ignorable` marker).

Web devices gain the browser delivery: the `agentTeam` wire view repeats `paused` and `note` as a derived view — the checkpoint stays at version 10, and the fields stay absent until a pause fact applies — and `agentTeams/setPaused`, `agentTeams/updateTask`, and `agentTeams/getDraft` become Remote endpoints under the `sessions:write` and `sessions:read` device scopes. A reassign only rewrites the board owner; `getDraft` never reports a confirmed chain.

## Migration

1. In code that reads Session logs written by this release, handle a `team/draft` event as required; a skipped draft fact rebuilds the chain incorrectly.
2. In the same code, handle `team/pause` as required; a skipped pause admits spawn assignments on a paused Team.
3. Treat `agentTeam` checkpoint rows `ver: 7` through `ver: 9` as rebuild triggers; parse `ver: 10` rows with the `drafts` field plus the pause value and note.
4. Check `agentTeams.isPaused(agent)` before starting a Team child and refuse new assignments while it is true; never retry a refusal automatically.
5. Read `team_task_get` or `team_draft_get` for current revisions before each mutation; treat `TEAM_DRAFT_STALE_REVISION` as a re-read signal, not a retry.
6. Add `agentTeams/setPaused` and `agentTeams/updateTask` to `sessions:write` grants and `agentTeams/getDraft` to `sessions:read`; read `paused`/`note` as absent until a pause fact applies.
7. Run `pnpm run verify-upgrade-guides` to confirm acceptance.
