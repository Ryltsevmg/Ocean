---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-17-side-chat-origin

English | [中文](2026-12-17-side-chat-origin.zh.md)

## Summary

Adds the side-chat Session origin and two log-only workspace-changes events.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-17-side-chat-origin
baseline: false
changes:
  - root: "JsonlHeaderLine"
    previous: "2026-09-11-initial"
    after: "9c060250c71b7b1931ec0ecb7eb0043799cc58cfbfcab7e2c68552d293e7b0bd"
    decision: same-version
  - root: "SessionHeader"
    previous: "2026-09-16-session-format-v4"
    after: "903d439f2f98f9227383efe64a138f4097d7c0133b0483d9fd2670d9805f3a3a"
    decision: same-version
  - root: "event:workspace/changes"
    previous: "2026-09-14-workspace-changes-event"
    after: "2ea142855c55aae99e348689e6202a09210adace49b552bfdeb59a96ac330bbe"
    decision: same-version
  - root: "event:workspace/diff"
    previous: null
    after: "79e1a52607acc40236a6a9def3295a1bbbe184b743cb5453ecf1f7e36ad1e6cf"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

SessionHeader.origin and JsonlHeaderLine.origin widen from 'subagent' to 'subagent' | 'side-chat'. Existing records are unchanged and every current reader treats 'side-chat' as a linked origin beside 'subagent' while leaving unlinked forks and subagent classification intact; the released v0-v3 validators are untouched and the v4 codec holds the new origin beside the released v2 header codec. An older reader refuses a side-chat header at header decode ('format v2 header origin must be "subagent"') before any row is read, executed, or rewritten, so nothing is truncated or recovered; a side-chat Session therefore stays unreadable until the Host is upgraded, and downgrade is not promised. The optional workspace/changes.data.summary property and the new workspace/diff event follow the established same-version rules: older readers keep the unknown property and skip the ignorable record they do not recognize, and a log without them keeps the earlier behavior.

<a id="verification"></a>
## Verification

pnpm exec vitest run packages/session/session-format-v3-to-v4/tests packages/session/session-persistence-jsonl/tests packages/session/session-format-v1-to-v2/tests packages/session/session-format-v0-to-v1/tests packages/core/session/tests: 2143 tests passed, 1 skipped. pnpm exec vitest run packages/api/session-controller/tests/session-fork.host.spec.ts packages/api/session-controller/tests/archived-session-gate.host.spec.ts: 32 tests passed. pnpm exec vitest run packages/deliverables/workspace-changes/tests: 69 tests passed.

<a id="dev-note"></a>
## Dev Note

None.
