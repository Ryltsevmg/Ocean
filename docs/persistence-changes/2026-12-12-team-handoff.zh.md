---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-12-team-handoff

[English](2026-12-12-team-handoff.md) | 中文

## 概述

team/handoff 记录写入权限的永久撤销和停止确认。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-12-team-handoff
baseline: false
changes:
  - root: "event:team/handoff"
    previous: null
    after: "ab5893b49e73fa655536b7977fad55a83d6b1836de94fc74920f0a57d233c215"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

早期日志不含撤销记录，仍然可读。投影版本 16 会重建旧检查点。旧读取器遇到未知必读事件会拒绝恢复。仅在确认停止后，下一次任务修订才会移交原工作树。

<a id="verification"></a>
## 验证

JSONL 的团队持久化测试通过，重启后拒绝向原写入者发送消息。Web 修复场景保留原工作树中的未提交修改。

<a id="dev-note"></a>
## 开发备注

无。
