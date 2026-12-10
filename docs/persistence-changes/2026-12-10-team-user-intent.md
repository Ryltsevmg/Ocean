---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-10-team-user-intent

English | [中文](2026-12-10-team-user-intent.zh.md)

## Summary

Records the Team user relay: the required team/user-intent event carrying the host-minted operation id, the member session id and path, and the bounded user text; the merge-extensible message-source union gains the team-user-intent member; and the agentTeam projection checkpoint moves from state version 10 to 11.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-10-team-user-intent
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-11-20-skill-catalog-source"
    after: "ecb7c0af755eb42c21a1406236497927063325c52ea12ef165dc726a47d40a3e"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-11-20-skill-catalog-source"
    after: "66b3a0ffea39053e3ac814974afea61ca11153a308067b1e5a3ec5e010b197ea"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-11-20-skill-catalog-source"
    after: "7e8f37a49a6cf4df97ed409160166497dc30882dd90125bd226af05ed6c85ef9"
    decision: same-version
  - root: "event:team/user-intent"
    previous: null
    after: "8c798413fde923e7ce4c968eb2f7d03134044fa13323b10758d4c9ac4101c2eb"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-11-20-skill-catalog-source"
    after: "c42918621caf2bba0e7847e306f549d727a0632a925e54aa1130a759d0449242"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

The change adds one required event type and keeps every existing payload, the Session header version, and the event envelope unchanged. Older harness builds refuse a log containing team/user-intent because the type is required and carries no ignorable marker, so they cannot silently lose the relayed user text's durable origin; readers of this release fold the fact per team with a repeated-operation rejection and filter relay facts inside a fork's inherited prefix. The message-source union is merge-extensible, so the new team-user-intent member changes the digests of every envelope that carries typed message sources (user/message, developer/message, agent/inbox/spliced inserted entries, and session/title-llm-request messages) without renaming or removing any existing variant; readers that render unknown source kinds by content keep interpreting older logs safely, which is the same-version evidence. The agentTeam projection checkpoint moves from state version 10 to 11 because stored version-10 rows carry no relay facts; older checkpoints rebuild from the unchanged Session log without backfilling or rewriting committed generations.

<a id="verification"></a>
## Verification

tsc -b on packages/team/agent-team, packages/subagent/subagent, packages/api/gateway, and packages/extensions/tool-cordis passed after the change; gen-persistence-catalog, gen-cordis-catalog, and gen-cordis-api were regenerated and their --check gates pass; behavioral vitest execution is deferred to the coordinator's BigPC runner because Rolldown native bindings are unavailable in this checkout.

<a id="dev-note"></a>
## Dev Note

None.
