---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-12-team-goal-report

English | [中文](2026-12-12-team-goal-report.zh.md)

## Summary

Add optional limitations and userDecisions notes to Team draft acceptance.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-12-team-goal-report
baseline: false
changes:
  - root: "event:team/draft"
    previous: "2026-12-09-team-draft-acceptance"
    after: "4573ebcf924179b1993d76a9a675931064f0dcacec46ae7df0e8e0b55e466cf2"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Existing decisions without notes replay unchanged. The Lead reports both fields. Missing text conveys no approval or absence of risk. Older strict Team projections reject records containing new fields and report a read failure. No rollback or history rewrite is required for current readers.

<a id="verification"></a>
## Verification

843 focused tests passed across Team service, tools, gateway and client. The goal test replays the journal and restores the checkpoint after a task reopens. The Web panel displays the accepted version on a narrow screen.

<a id="dev-note"></a>
## Dev Note

None.
