---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-09-team-result-drafts

[English](2026-12-09-team-result-drafts.md) | 中文

## 概述

新增必需的 team/draft Session 事件，每个事件携带一条提交的结果快照、评审人指派或初步评审 fact，并新增 TeamDraftSnapshot、TeamDraftAssignment、TeamDraftReview、TeamDraftFact 与 TeamDraftFacts 载荷类型。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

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
## 兼容性

更早的读取器会拒绝包含 team/draft 的日志，因为该事件必需且不带 ignorable 标记，这是对更新 harness 日志一致的 fail-closed 行为；新读取器在存储检查点早于投影状态版本 8 时从未改写的日志重建 agentTeam 投影，新增的 drafts 字段保持版本 8 检查点的严格性。事件载荷可 JSON 序列化，写入操作以 16384 个 UTF-16 码元的快照与结论上限约束，被取代的事实保留在日志中，不改写已提交的代次。

<a id="verification"></a>
## 验证

变更后对 packages/team/agent-team 与 packages/team/tool-agent-team 的 tsc --noEmit 通过；gen-persistence-catalog、gen-cordis-catalog 与 gen-tool-catalog 已重新生成且其 --check 门通过；行为性 vitest 执行因本检出缺少 Rolldown 原生绑定而留给协调者在 BigPC runner 上运行。

<a id="dev-note"></a>
## 开发备注

无。
