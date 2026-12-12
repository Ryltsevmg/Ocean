---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-12-team-worktree

[English](2026-12-12-team-worktree.md) | 中文

## 概述

在主会话中记录特定任务版本和执行者使用的已验证 Git 工作树。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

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
## 兼容性

已有会话无需补充记录。读取方从旧日志重建看板，缺失的工作副本信息视为未知。旧版读取方必须拒绝必读的 team/worktree 事件，因为跳过事件会丢失写入者工作副本的标识。无需改写日志。

<a id="verification"></a>
## 验证

agent-team 和 ui-agent-team 的 396 个测试已通过，包括旧检查点回放、指派归属检查和工作副本卡片。

<a id="dev-note"></a>
## 开发备注

无。
