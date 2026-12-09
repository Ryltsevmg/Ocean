---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-09-team-pause

[English](2026-12-09-team-pause.md) | 中文

## 概述

记录协调者的 Team 级暂停：必需事件 team/pause 的版本 1 携带暂停选择和可选的有界意图备注，agentTeam 投影以 latest-wins 保存最新暂停值与备注，检查点状态版本升至 10。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-09-team-pause
baseline: false
changes:
  - root: "event:team/pause"
    previous: null
    after: "80a42a04a5dc93ffc776a4787213c767b7a6b1a4717cf8ad879fc11c8e2ddf47"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

此更改只新增一个必需事件类型，所有既有 payload、Session 头版本和事件信封保持不变。更旧的构建遇到包含 team/pause 的日志会拒绝读取：该类型是必需的且没有 ignorable 标记，因此不会在暂停的 Team 上静默放行 spawn 指派；本版本的读取方按 latest-wins 折叠该事实及其备注，分支（fork）会丢弃继承前缀中的暂停事实，从而以未暂停状态启动。agentTeam 投影检查点从状态版本 9 升到 10，因为已存储的版本 9 行不含暂停值；更旧的检查点从不变的 Session 日志重建，不回填、不改写已提交的世代。备注在写入操作处以既有的 16384 个 UTF-16 代码单元为上限，重复写入完全相同的已存值不会产生重复事件。

<a id="verification"></a>
## 验证

更改后 packages/team/agent-team 与 packages/team/tool-agent-team 的 tsc --noEmit 通过；gen-persistence-catalog、gen-cordis-catalog、gen-tool-catalog 已重新生成且 --check 门禁通过；行为层面的 vitest 执行推迟到协调者的 BigPC 运行器，因为本检出环境缺少 Rolldown 原生绑定。

<a id="dev-note"></a>
## 开发备注

无。
