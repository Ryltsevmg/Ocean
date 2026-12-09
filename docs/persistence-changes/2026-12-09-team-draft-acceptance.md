---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-09-team-draft-acceptance

English | [中文](2026-12-09-team-draft-acceptance.zh.md)

## Summary

Extends the team/draft Session event payload within version 1: the fact union gains the Lead's version decision (kind accept with decision accept or rework, the bound task, draft, and assignment revisions, the accepting Lead, and the bounded summary), and the review fact gains the optional unresolved blocking findings list.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-09-team-draft-acceptance
baseline: false
changes:
  - root: "event:team/draft"
    previous: "2026-12-09-team-result-drafts"
    after: "66a75d1b65dc6f8020c00cdfd55ac6c88f09118467881f08a09bd84e13c92fb9"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

The change is a same-version payload extension of the required team/draft event. Older harness builds refuse a log containing team/draft, so no older reader silently misreads the added variants; readers of this release parse the extended union directly. Reviews recorded before the blocking field existed lack it, and readers treat an absent list as no unresolved blocking findings, so earlier journals replay unchanged. The agentTeam projection checkpoint moves from state version 8 to 9 because stored version-8 rows do not carry acceptance facts; older checkpoints rebuild from the unchanged Session log without rewriting committed generations. Review blocking findings are bounded at the writing operation by the existing 16384 UTF-16 code unit measure per finding, and the decision summary uses the same measure.

<a id="verification"></a>
## Verification

tsc --noEmit on packages/team/agent-team and packages/team/tool-agent-team passed after the change; gen-persistence-catalog, gen-cordis-catalog, and gen-tool-catalog were regenerated and their --check gates pass; behavioral vitest execution is deferred to the coordinator's BigPC runner because Rolldown native bindings are unavailable in this checkout.

<a id="dev-note"></a>
## Dev Note

None.
