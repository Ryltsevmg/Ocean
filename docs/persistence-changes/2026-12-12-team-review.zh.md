---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-12-team-review

[English](2026-12-12-team-review.md) | 中文

## 概述

移动写入分支前记录候选提交，并绑定独立评审会话、任务和受检的完整提交标识。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-12-team-review
baseline: false
changes:
  - root: "event:team/review-checkout"
    previous: null
    after: "82dbcf3c6ea2c9cbbaf99b9eb3c8b1ada171fa0f394b53945586252027a1572a"
    decision: same-version
  - root: "event:team/worktree"
    previous: "2026-12-12-team-worktree"
    after: "d60accef5312ac85a2d0ae79e1e65c9da4a9c0ffb5af0efde1dcc19570e9e3e8"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

投影版本 14 从原日志重建早期检查点。没有工作副本的旧任务沿用原评审流程。工作副本验收需要已验证的评审会话绑定。缺少绑定无法授权合并。旧版读取方必须拒绝必读的 team/review-checkout 事件。无需改写已有日志。

<a id="verification"></a>
## 验证

投影测试回放第 7 至 13 版检查点，并拒绝不匹配的评审会话。写入者测试覆盖更新引用后应答丢失的情形，并阻止重复提交。草稿测试拒绝来自其他会话或提交的评审。

<a id="dev-note"></a>
## 开发备注

无。
