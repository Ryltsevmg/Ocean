---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-12-team-goal-report

[English](2026-12-12-team-goal-report.md) | 中文

## 概述

团队草稿验收增加可选的 limitations 和 userDecisions 说明。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-12-team-goal-report
baseline: false
changes:
  - root: "event:team/draft"
    previous: "2026-12-09-team-draft-acceptance"
    after: "4573ebcf924179b1993d76a9a675931064f0dcacec46ae7df0e8e0b55e466cf2"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

没有说明的现有决策可原样回放。两项说明均由协调员填写。缺失不能视为获得授权或没有风险。旧版严格团队投影会拒绝包含新字段的记录并报告读取失败。当前读取方无需回退或改写历史。

<a id="verification"></a>
## 验证

团队服务、工具、网关和客户端共通过 843 项针对性测试。目标测试在任务重新打开后回放日志并恢复检查点。Web 面板在窄屏显示已验收版本。

<a id="dev-note"></a>
## 开发备注

无。
