---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-12-team-worktree

English | [中文](2026-12-12-team-worktree.zh.md)

## Summary

Record the verified Git worktree for a specific task revision and owner in the Lead session.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-12-team-worktree
baseline: false
changes:
  - root: "event:team/worktree"
    previous: null
    after: "1c0781f14605f4f6f96c848cf3a6c02fc54fcd4e40648be5523d71820ba119de"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Existing sessions need no new record. Readers rebuild the board from older journals and treat absent checkout data as unknown. Earlier readers must refuse the required team/worktree event because skipping it loses the identity of the checkout assigned to the writer. No logs are rewritten.

<a id="verification"></a>
## Verification

The agent-team and ui-agent-team suites passed 396 tests, including earlier checkpoint replay, assignment ownership checks and the checkout card.

<a id="dev-note"></a>
## Dev Note

None.
