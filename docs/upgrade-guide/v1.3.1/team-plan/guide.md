---
kind: upgrade-guide
description: "Team gains the published plan: the required team/plan log event, the Lead tool team_plan_publish, and plan grouping in the task board; readers older than this release refuse logs that contain the new event."
---

# Publish a Team plan through the required team/plan event

English | [中文](guide.zh.md)

## Change

The Lead publishes the complete plan for one user request as a single `team/plan` v1 event `{ version: 1; teamId: TeamId; plan: { id, sourceMessageId, request, goal, criteria }; tasks: TeamTaskSnapshot[] }` in the Lead Session. The Host resolves `sourceMessageId` from the latest human `user/message` whose whitespace-normalized text equals `request` and validates every step and the complete dependency graph before the append, so a refused plan creates no task. The plan's tasks are ordinary shared tasks.

The `agentTeam` projection checkpoint moves from state version 20 to 21 and gains the optional `plans` list; task views gain an optional `planId`. Older checkpoints rebuild from the unchanged Session log. Logs containing `team/plan` refuse to open on older builds because the event is required and carries no `ignorable` marker. The Session format version is unchanged.

The Lead tool `team_plan_publish` exposes the operation. A repeat for the same human message returns its first plan and appends nothing; a new message with the text of an unfinished plan reports `TEAM_PLAN_REPEAT_REQUIRES_CHOICE` until the request names `repeat: 'existing'` or `repeat: 'new'`.

## Migration

1. In code that reads Session logs written by this release, handle `team/plan` as required and fold each member of `tasks` like a `team/task` v2 event before recording the plan; a skipped plan loses its tasks.
2. Treat `agentTeam` checkpoint rows with `ver: 20` as rebuild triggers; parse `ver: 21` rows with the optional `plans` field.
3. Read `planId` from task views as optional; tasks created outside a plan carry none.
4. Change Lead prompts that decompose a request with `team_task_create` to publish one plan with `team_plan_publish`, matching the user request after NFC and whitespace normalization.
5. Run `pnpm run verify-upgrade-guides` to confirm acceptance.
