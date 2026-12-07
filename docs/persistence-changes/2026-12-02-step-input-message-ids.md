---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-02-step-input-message-ids

English | [中文](2026-12-02-step-input-message-ids.zh.md)

## Summary

Adds optional original human input IDs to the step opening record for recovery after pre-step admission.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-02-step-input-message-ids
baseline: false
changes:
  - root: "event:step/start"
    previous: "2026-09-11-initial"
    after: "3bb0fbe78ac7953d9f92db5c1d5750d808ae97ba77eb28314975bb6b40f4a22c"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Current readers accept earlier step openings without this evidence and preserve historical behavior. Older readers retain the optional JSON field and interpret the same turn and step coordinates. The field does not affect model history, turn structure, tool recovery, or the interpretation of any other event.

<a id="verification"></a>
## Verification

All 25 tests in packages/core/agent-loop/tests/interception.spec.ts pass. The focused cases verify that the step opening already identifies retained and omitted input during request preparation, before any user message is recorded.

<a id="dev-note"></a>
## Dev Note

None.
