---
kind: upgrade-guide
description: "Team task tools report an unknown outcome instead of an abort or policy feedback once a change was appended, and no longer run outside the registry executor."
---

# Handle unknown Team task outcomes

English | [中文](guide.zh.md)

## Change

`team_task_create` and `team_task_update` are protected effect tools. Their definitions no longer run through `execute` directly: a call outside the registry executor fails with `TOOL_PROTECTED_EXECUTOR_REQUIRED`. Inside a Session, a call that appended its change no longer reports `ABORTED` after a later cancellation, the feedback of a post-execute policy that blocked or replaced its result, or a result that a `tools/execute` wrapper authored. Each of these, and a program that hides such a nested result or returns while the call is still pending, ends in the fixed result `Outcome unknown. Check the affected state before retrying.` with the code `TOOL_EFFECT_OUTCOME_UNKNOWN`. The same disclosure replaces the result of a program that fails or is cancelled after a marked nested call. `PTC_DISPATCH_LOG_FAILED` still wins when the Session could not record a nested call. Unchanged: a call whose change was appended and then reported an unconfirmed flush keeps `TEAM_TASK_PERSISTENCE_UNCONFIRMED` with its actionable message, and a call that never reached its change keeps its previous error.

## Migration

1. In code that calls `execute` on the definition returned by `ctx.tools.executable()` for one of these two tools, dispatch the call through `ctx.tools.execute` or the agent loop instead; confirm the call no longer fails with `TOOL_PROTECTED_EXECUTOR_REQUIRED`.
2. In code that inspects Team task results, treat `TOOL_EFFECT_OUTCOME_UNKNOWN` as a change that may be committed: read the board with `team_task_get` or `team_task_list` before repeating the mutation. Remove any automatic retry that follows an `ABORTED` result or a policy block for these two tools.
3. In tests that cancel one of these tools after its change was appended or block its result with a `tools/post-execute` listener, expect `TOOL_EFFECT_OUTCOME_UNKNOWN`; a test that needs the previous `ABORTED` result must cancel before the change is appended.
4. Run `pnpm run verify-upgrade-guides` and confirm it accepts this guide under the current version.
