---
kind: upgrade-guide
description: "Computer Use offers the computer-use skill by default, adds a first-use notice, and expires approval prompts after 30 seconds unless configured otherwise."
---

# Computer Use skill, first-use notice, and approval timeout

English | [中文](guide.zh.md)

## Change

The Computer Use provider accepts `offerSkill` (default `true`) and `approvalTimeoutMs` (default `30000`). With a skill registry mounted, the provider now registers the `computer-use` runtime skill; its summary enters the model-visible skill catalog and its full body loads when selected. Project, custom, and user skills keep precedence over the runtime entry.

Before the first `getApp` selection in a local profile with no stored applications, CUA shows a one-time introduction notice through User Questions. Acknowledgement stores the optional `firstUseDismissed` field in the existing profile permission state without changing its domain version; records without the field remain valid and show the notice once. Subagents, compositions without an answerer, and profiles that already store applications skip the notice without saving.

Application access, physical pointer approval, and the first-use notice now observe `approvalTimeoutMs`: an unanswered prompt rejects with `ASK_TIMED_OUT`, which maps to `APP_ACCESS_TIMED_OUT` or `MOUSE_APPROVAL_TIMED_OUT` without storing a refusal. Approval cards count down and hold the deadline after pointer, focus, or keyboard interaction. A first-use notice dismissed in the same call leaves the following application approval without a timeout.

User Questions adds an opt-in `timeoutMs` field to blocking `ask()` requests plus `watchTimeout` and `holdTimeout` Remote methods for observing and holding that deadline. Existing indefinite waits, timed `askTimed()` calls, and the Session format are unchanged.

## Migration

1. Set `offerSkill: false` on the CUA provider row to keep the previous prompt and skill catalog unchanged while retaining Computer Use.
2. Set `approvalTimeoutMs: false` to restore indefinite approval and first-use waits in profiles that want them.
3. Custom user-question answerers that render blocking requests can ignore the optional timeout handle; their prompts still expire on the Host after the configured deadline.
4. Review custom automation that drives `getApp`; the initial selection now waits for the first-use notice in an interactive profile, while scripts without an answerer continue to skip it.
5. Existing permission-store records need no migration; the new field is optional and older readers ignore it when absent.
