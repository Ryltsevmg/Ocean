---
kind: upgrade-guide
description: "Team gains owner-submitted result drafts, Lead-assigned reviewers, preliminary reviews with blocking findings, the Lead's version decision, the coordinator's durable Team-level pause, and the required team/draft and team/pause log events; readers older than this release refuse logs that contain them."
---

# Read Team result-draft facts and the required team/draft and team/pause events

English | [中文](guide.zh.md)

## Change

Team gains the result-draft chain: the current task owner submits an immutable bounded snapshot with `team_draft_submit`, the Lead assigns the independent reviewer with `team_draft_assign_reviewer`, the assigned reviewer records a preliminary review with `team_draft_review` and may list unresolved blocking findings, the Lead records the version decision with `team_draft_accept` — `accept` requires a review without unresolved blocking findings — and `team_draft_get` reads the facts with staleness marks. Each mutation appends a required `team/draft` event to the Team Lead Session and reports `confirmed: true` only from the strict writer checkpoint of its own event; a mutation that appended but cannot confirm reports `TEAM_DRAFT_PERSISTENCE_UNCONFIRMED`. Reads never report a confirmed chain, and a recorded decision never completes its task or performs external actions. Any task or draft revision change afterwards supersedes the recorded decision.

The root also records the coordinator's Team-level pause as the required `team/pause` v1 event `{ version: 1; paused: boolean; note?: string }` through the `team_pause` tool or `setPaused`: while paused, new spawn assignments are refused; running children, task mutations, and reads continue. The pause holds while the board is off and across restart, and clearing it needs an explicit call with `paused: false`. An appended pause whose durability is unknown reports `TEAM_PAUSE_PERSISTENCE_UNCONFIRMED`. The `agentTeam` projection checkpoint moves from state version 7 through 9 to 10; older checkpoints rebuild from the unchanged Session log. Logs that contain `team/draft` or `team/pause` refuse to open on harness builds older than this release, because these events are required and carry no `ignorable` marker.

## Migration

1. In code that reads Session logs written by this release, handle a `team/draft` event as required: upgrade the reader instead of skipping the event, because a skipped draft fact would rebuild the draft chain incorrectly.
2. In the same code, handle a `team/pause` event as required: a skipped pause would admit spawn assignments on a paused Team.
3. In code that consumes `agentTeam` projection checkpoints, treat stored rows with `ver: 7` through `ver: 9` as rebuild triggers and parse `ver: 10` rows with the `drafts` field plus the pause value and note.
4. In code that starts subagent children for a Team, check `agentTeams.isPaused(agent)` at admission and refuse new assignments while it returns true; do not retry a refused assignment automatically, and issue it as a new call only after the pause clears.
5. In code that drives a result through review, read `team_task_get` or `team_draft_get` for the current revisions before each mutation, including `team_draft_accept`, and treat `TEAM_DRAFT_STALE_REVISION` as a signal to re-read, not to retry.
6. Run `pnpm run verify-upgrade-guides` and confirm it accepts this guide under the current version.
