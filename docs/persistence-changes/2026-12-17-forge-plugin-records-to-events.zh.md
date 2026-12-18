---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-17-forge-plugin-records-to-events

[English](2026-12-17-forge-plugin-records-to-events.md) | 中文

## 概述

用必读的 Session 事件取代 forge 插件记录：`forge-session/binding` 携带一次绑定操作，`worktree/created` 携带 worktree 服务创建的检出目录，`forge-panel/worktree` 携带 forge 面板的 worktree 请求、撤回、创建与恢复。移除 `plugin:forge-session/binding`、`plugin:worktree/created` 与 `plugin:client-ui-forge/worktree` 的 `PluginRecordMap` 声明，仓库内不再有包写入插件记录。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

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
## 兼容性

已有日志仍然可读。`forgeChangeRequests`、`worktree` 与 `forgeWorktree` 投影把更早版本写下的 `plugin:` 记录与新事件同样折叠，并像以前一样校验其未知载荷；这些记录对其他读取方仍然可忽略。不含新事件的日志保持原有行为。早于此变更的读取方会拒绝包含任一新事件的日志，因为每个事件都是必读的，其类型不在该读取方的已知集合内；不改写任何日志，Session 头版本不变。

<a id="verification"></a>
## 验证

corepack pnpm exec vitest run packages/integrated/forge packages/integrated/forge-session packages/integrated/worktree packages/integrated/client-ui-forge：70 个文件、1778 个测试通过，包括 forge-session/tests/projection.spec.ts、worktree/tests/archive.spec.ts 与 client-ui-forge/tests/worktree.host.spec.ts 中的旧版记录折叠。corepack pnpm run verify-persistence-changes 与 corepack pnpm run verify-plugin-record-callers 通过。

<a id="dev-note"></a>
## 开发备注

无。
