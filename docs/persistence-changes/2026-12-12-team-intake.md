---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-12-team-intake

English | [中文](2026-12-12-team-intake.zh.md)

## Summary

Store the optional owner intake id and priority in Team task snapshots.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-12-team-intake
baseline: false
changes:
  - root: "event:team/task"
    previous: "2026-11-02-team-task-owner-names"
    after: "605b271b5e341a1e5f45014730fe6fc6304b4a6f3ee45c698bfaed1a434061a3"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Earlier tasks have normal priority and no intake id. Version 18 rebuilds earlier projections from the unchanged log. Older strict task readers reject the new fields. No historical task is rewritten.

<a id="verification"></a>
## Verification

The JSONL recovery test retries the original submission after a priority and criterion edit. The latest revision survives and the retry creates no duplicate. Tests also cover stale edits and blocked work.

<a id="dev-note"></a>
## Dev Note

None.
