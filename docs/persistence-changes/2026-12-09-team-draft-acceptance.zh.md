---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-09-team-draft-acceptance

[English](2026-12-09-team-draft-acceptance.md) | 中文

## 概述

在同一版本 1 内扩展 team/draft Session 事件载荷：fact 联合类型新增 Lead 的版本决定（kind accept，decision 为 accept 或 rework，绑定 task、draft 与 assignment revision，记录决定的 Lead 与受限 summary），review fact 新增可选的未解决阻塞发现列表。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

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
## 兼容性

该变更是对必需 team/draft 事件的同版本载荷扩展。更早的 harness 构建会拒绝包含 team/draft 的日志，因此不存在静默误读新增变体的更早读取器；本版本的读取器直接解析扩展后的联合类型。在 blocking 字段存在之前记录的评审缺少该字段，读取器把缺失的列表视为没有未解决的阻塞发现，因此更早日志按原样回放。由于已存储的状态版本 8 检查点行不携带 acceptance 事实，agentTeam 投影检查点从状态版本 8 升到 9；更早的检查点从未改写的 Session 日志重建，不改写已提交的世代。评审阻塞发现按既有度量（每条不超过 16384 个 UTF-16 码元）在写入操作处受限，决定 summary 使用同一度量。

<a id="verification"></a>
## 验证

变更后 packages/team/agent-team 与 packages/team/tool-agent-team 的 tsc --noEmit 通过；gen-persistence-catalog、gen-cordis-catalog 与 gen-tool-catalog 已重新生成且其 --check 门通过；行为性 vitest 执行推迟到协调者的 BigPC 运行器，因为本检出缺少 Rolldown 原生绑定。

<a id="dev-note"></a>
## 开发备注

无。
