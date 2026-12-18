---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-17-side-chat-origin

[English](2026-12-17-side-chat-origin.md) | 中文

## 概述

新增 side-chat Session origin 以及两条仅写日志的 workspace-changes 事件。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-17-side-chat-origin
baseline: false
changes:
  - root: "JsonlHeaderLine"
    previous: "2026-09-11-initial"
    after: "9c060250c71b7b1931ec0ecb7eb0043799cc58cfbfcab7e2c68552d293e7b0bd"
    decision: same-version
  - root: "SessionHeader"
    previous: "2026-09-16-session-format-v4"
    after: "903d439f2f98f9227383efe64a138f4097d7c0133b0483d9fd2670d9805f3a3a"
    decision: same-version
  - root: "event:workspace/changes"
    previous: "2026-09-14-workspace-changes-event"
    after: "2ea142855c55aae99e348689e6202a09210adace49b552bfdeb59a96ac330bbe"
    decision: same-version
  - root: "event:workspace/diff"
    previous: null
    after: "79e1a52607acc40236a6a9def3295a1bbbe184b743cb5453ecf1f7e36ad1e6cf"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

SessionHeader.origin 与 JsonlHeaderLine.origin 从 'subagent' 扩展为 'subagent' | 'side-chat'。已有记录不变；当前读取方把 'side-chat' 视为与 'subagent' 并列的关联 origin，未关联的分叉和 subagent 分类保持不变；已发布的 v0-v3 校验器未改动，v4 编解码器在已发布的 v2 header 编解码器之外单独携带新 origin。旧读取方在 header 解码阶段拒绝 side-chat header（"format v2 header origin must be \"subagent\""），早于读取任何行、执行或改写，因此不会截断或恢复任何内容；side-chat Session 在 Host 升级前保持不可读，不承诺降级。可选属性 workspace/changes.data.summary 与新事件 workspace/diff 遵循既定的同版本规则：旧读取方保留未知属性并跳过不认识的 ignorable 记录，不含它们的日志保持原有行为。

<a id="verification"></a>
## 验证

pnpm exec vitest run packages/session/session-format-v3-to-v4/tests packages/session/session-persistence-jsonl/tests packages/session/session-format-v1-to-v2/tests packages/session/session-format-v0-to-v1/tests packages/core/session/tests：2143 个测试通过，1 个跳过。pnpm exec vitest run packages/api/session-controller/tests/session-fork.host.spec.ts packages/api/session-controller/tests/archived-session-gate.host.spec.ts：32 个测试通过。pnpm exec vitest run packages/deliverables/workspace-changes/tests：69 个测试通过。

<a id="dev-note"></a>
## 开发备注

无。
