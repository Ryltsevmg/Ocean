---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-09-team-result-drafts

English | [中文](2026-12-09-team-result-drafts.zh.md)

## Summary

Adds the required team/draft Session event with one submitted result snapshot, reviewer assignment, or preliminary review fact per event, plus the TeamDraftSnapshot, TeamDraftAssignment, TeamDraftReview, TeamDraftFact, and TeamDraftFacts payload types.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-09-team-result-drafts
baseline: false
changes:
  - root: "event:team/draft"
    previous: null
    after: "5d0cf3fd4e637d166c0c0a39d6c9d065adf8c5d1d1b262c445c1ec5944935b00"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Older readers refuse a log containing team/draft because the event is required and carries no ignorable marker, which is the agreed fail-closed behavior for a newer harness's log; newer readers rebuild the agentTeam projection from the log when a stored checkpoint predates projection state version 8, and the added drafts field keeps version-8 checkpoints strict. Event payloads are JSON-serializable, bounded by the 16384 UTF-16 code unit snapshot and verdict limits at the writing operation, and superseded facts stay in the journal without rewriting committed generations.

<a id="verification"></a>
## Verification

tsc --noEmit on packages/team/agent-team and packages/team/tool-agent-team passed after the change; gen-persistence-catalog, gen-cordis-catalog, and gen-tool-catalog were regenerated and their --check gates pass; behavioral vitest execution is deferred to the coordinator's BigPC runner because Rolldown native bindings are unavailable in this checkout.

<a id="dev-note"></a>
## Dev Note

None.
