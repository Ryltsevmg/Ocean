---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-12-team-review

English | [中文](2026-12-12-team-review.zh.md)

## Summary

Record the proposed commit before moving a writer branch and bind each detached reader Session to the task and full commit it inspected.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-12-team-review
baseline: false
changes:
  - root: "event:team/review-checkout"
    previous: null
    after: "82dbcf3c6ea2c9cbbaf99b9eb3c8b1ada171fa0f394b53945586252027a1572a"
    decision: same-version
  - root: "event:team/worktree"
    previous: "2026-12-12-team-worktree"
    after: "d60accef5312ac85a2d0ae79e1e65c9da4a9c0ffb5af0efde1dcc19570e9e3e8"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Projection version 14 rebuilds earlier checkpoints from the existing log. Older tasks without a checkout keep their review workflow. A checkout needs a verified reader binding for acceptance. A missing binding cannot authorize a merge. Older readers must reject the required team/review-checkout event. No existing log is rewritten.

<a id="verification"></a>
## Verification

Projection tests replay checkpoints from versions 7 through 13 and reject mismatched reader bindings. Writer tests cover lost ref-update replies and block duplicate commits. Draft tests reject reviews from the wrong Session or commit.

<a id="dev-note"></a>
## Dev Note

None.
