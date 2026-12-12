---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-12-team-intake

[English](2026-12-12-team-intake.md) | 中文

## 概述

团队任务快照可保存提交标识和优先级。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-12-team-intake
baseline: false
changes:
  - root: "event:team/task"
    previous: "2026-11-02-team-task-owner-names"
    after: "605b271b5e341a1e5f45014730fe6fc6304b4a6f3ee45c698bfaed1a434061a3"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

旧任务没有提交标识，按普通优先级处理。第 18 版从原日志重建旧投影。旧版严格读取器拒绝新增字段。历史任务不会被改写。

<a id="verification"></a>
## 验证

JSONL 恢复测试在修改优先级与验收标准后重试原提交，保留最新修订且不产生重复任务。测试还覆盖过期编辑与阻塞任务。

<a id="dev-note"></a>
## 开发备注

无。
