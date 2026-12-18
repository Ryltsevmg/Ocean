---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-17-forge-plugin-records-to-events

English | [中文](2026-12-17-forge-plugin-records-to-events.zh.md)

## Summary

Replaces the forge plugin records with required Session events: `forge-session/binding` carries a binding action, `worktree/created` a checkout the worktree service created, and `forge-panel/worktree` the forge panel's worktree request, withdrawal, creation, and restoration. The `PluginRecordMap` declarations of `plugin:forge-session/binding`, `plugin:worktree/created`, and `plugin:client-ui-forge/worktree` are removed, so no repository package writes a plugin record.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-17-forge-plugin-records-to-events
baseline: false
changes:
  - root: "event:forge-panel/worktree"
    previous: null
    after: "9b0df5d414b5d04568d798cfc45084c10ae1c6aa2822ef27161cfc6275fa2cfe"
    decision: same-version
  - root: "event:forge-session/binding"
    previous: null
    after: "02c7371ea24accfe51b6e9c01e7bc277b78d434fa9556e28cb01118275e83243"
    decision: same-version
  - root: "event:worktree/created"
    previous: null
    after: "28bc5781dd576bc2e70e1294a4b76b74eac1e6525df93422f9b263317b68ad6d"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Existing logs stay readable. The `forgeChangeRequests`, `worktree`, and `forgeWorktree` projections fold the stored `plugin:` records of earlier builds exactly like the new events, validating their unknown payload as before, and the records stay ignorable for every other reader. A log without the new events keeps its earlier behavior. A reader older than this change refuses a log that contains one of the new events, because each is required and its type is outside that reader's known set; no log is rewritten, and the Session header version is unchanged.

<a id="verification"></a>
## Verification

corepack pnpm exec vitest run packages/integrated/forge packages/integrated/forge-session packages/integrated/worktree packages/integrated/client-ui-forge: 70 files, 1778 tests passed, including the legacy record folds of forge-session/tests/projection.spec.ts, worktree/tests/archive.spec.ts, and client-ui-forge/tests/worktree.host.spec.ts. corepack pnpm run verify-persistence-changes and corepack pnpm run verify-plugin-record-callers pass.

<a id="dev-note"></a>
## Dev Note

None.
