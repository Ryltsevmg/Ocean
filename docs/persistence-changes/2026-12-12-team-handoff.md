---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-12-team-handoff

English | [中文](2026-12-12-team-handoff.zh.md)

## Summary

Record permanent writer revocation and confirmed shutdown in team/handoff.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-12-team-handoff
baseline: false
changes:
  - root: "event:team/handoff"
    previous: null
    after: "ab5893b49e73fa655536b7977fad55a83d6b1836de94fc74920f0a57d233c215"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Earlier logs contain no revocations and remain readable. Projection version 16 rebuilds older checkpoints. Older readers reject the unknown required event before resuming the retired owner. The next task revision transfers the existing checkout only after shutdown.

<a id="verification"></a>
## Verification

The Agent Teams persistence tests passed for JSONL, including rejected input to a retired owner after restart. The Web teamwork fix scenario passed with pending edits in the original checkout.

<a id="dev-note"></a>
## Dev Note

None.
