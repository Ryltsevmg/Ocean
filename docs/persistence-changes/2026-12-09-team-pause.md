---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-09-team-pause

English | [中文](2026-12-09-team-pause.zh.md)

## Summary

Records the coordinator's Team-level pause with the required team/pause event: version 1 carries the paused selection and an optional bounded intention note, and the agentTeam projection stores the latest pause value and note with checkpoint state version 10.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-09-team-pause
baseline: false
changes:
  - root: "event:team/pause"
    previous: null
    after: "80a42a04a5dc93ffc776a4787213c767b7a6b1a4717cf8ad879fc11c8e2ddf47"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

The change adds one required event type and keeps every existing payload, the Session header version, and the event envelope unchanged. Older harness builds refuse a log containing team/pause because the type is required and carries no ignorable marker, so they cannot silently admit spawn assignments on a paused Team; readers of this release fold the fact with latest-wins semantics for the value and its note, and a fork drops pause facts inside the inherited prefix so it starts unpaused. The agentTeam projection checkpoint moves from state version 9 to 10 because stored version-9 rows carry no pause value; older checkpoints rebuild from the unchanged Session log without backfilling or rewriting committed generations. The note is bounded at the writing operation by the existing 16384 UTF-16 code unit measure, and a repeat of the exact stored value writes no duplicate event.

<a id="verification"></a>
## Verification

tsc --noEmit on packages/team/agent-team and packages/team/tool-agent-team passed after the change; gen-persistence-catalog, gen-cordis-catalog, and gen-tool-catalog were regenerated and their --check gates pass; behavioral vitest execution is deferred to the coordinator's BigPC runner because Rolldown native bindings are unavailable in this checkout.

<a id="dev-note"></a>
## Dev Note

None.
