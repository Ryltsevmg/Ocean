---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-02-step-input-message-ids

[English](2026-12-02-step-input-message-ids.md) | 中文

## 概述

为步骤开始记录添加可选的原始用户输入 ID，以便在预先接纳后恢复。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-02-step-input-message-ids
baseline: false
changes:
  - root: "event:step/start"
    previous: "2026-09-11-initial"
    after: "3bb0fbe78ac7953d9f92db5c1d5750d808ae97ba77eb28314975bb6b40f4a22c"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

当前读取器接受不含该字段的旧步骤开始记录，并保留其原有行为。旧读取器保留此可选 JSON 字段，并按原样理解轮次和步骤编号。该字段不影响模型历史、轮次结构、工具恢复或其他事件的解释。

<a id="verification"></a>
## 验证

packages/core/agent-loop/tests/interception.spec.ts 中的 25 项测试全部通过。针对性用例验证请求准备期间的步骤开始记录已能区分保留和省略的输入，此时尚无用户消息写入记录。

<a id="dev-note"></a>
## 开发备注

无。
