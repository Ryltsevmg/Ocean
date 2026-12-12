---
kind: upgrade-guide
description: "Check accepted Team results before completing a goal."
---

# Complete a Team goal

English | [中文](guide.zh.md)

## Change

Completing a goal used to ignore Team work. The service now rejects completion with `GOAL_INVALID_TRANSITION` when a result lacks current acceptance or independent results lack a combined check. Existing goal events remain unchanged.

## Migration

1. Reopen unreviewed results, submit evidence, assign an independent reviewer and accept the reviewed version before completing the task.
2. Create a final check with the independent task IDs in `blocked_by`. Review and accept its result after the latest input and objective changes.
3. Retry completion with the current goal revision. A refusal leaves the goal open.
4. If a returned draft has unchanged evidence, ask about the unresolved finding. Repeating the same snapshot on that revision now returns `TEAM_DRAFT_NO_PROGRESS`.
