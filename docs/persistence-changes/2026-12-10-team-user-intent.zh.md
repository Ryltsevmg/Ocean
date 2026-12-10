---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-10-team-user-intent

[English](2026-12-10-team-user-intent.md) | 中文

## 概述

记录 Team 用户转发：必需的 team/user-intent 事件，携带宿主铸造的操作 id、成员 Session id 与路径以及有界的用户文本；可并扩展的消息来源联合新增 team-user-intent 成员；agentTeam 投影 checkpoint 从状态版本 10 升到 11。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-10-team-user-intent
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-11-20-skill-catalog-source"
    after: "ecb7c0af755eb42c21a1406236497927063325c52ea12ef165dc726a47d40a3e"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-11-20-skill-catalog-source"
    after: "66b3a0ffea39053e3ac814974afea61ca11153a308067b1e5a3ec5e010b197ea"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-11-20-skill-catalog-source"
    after: "7e8f37a49a6cf4df97ed409160166497dc30882dd90125bd226af05ed6c85ef9"
    decision: same-version
  - root: "event:team/user-intent"
    previous: null
    after: "8c798413fde923e7ce4c968eb2f7d03134044fa13323b10758d4c9ac4101c2eb"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-11-20-skill-catalog-source"
    after: "c42918621caf2bba0e7847e306f549d727a0632a925e54aa1130a759d0449242"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

该变更新增一个必需事件类型，并保持所有既有载荷、Session 头版本与事件信封不变。更旧的 harness 构建会拒绝包含 team/user-intent 的日志，因为该类型必需且没有 ignorable 标记，因此不会悄悄丢失转发用户文本的持久源头；本发布的读取方按 team 折叠该事实、拒绝重复的操作 id，并过滤 fork 继承前缀中的转发事实。消息来源联合是可并扩展的，新 team-user-intent 成员改变每个携带 typed 消息来源的信封的摘要（user/message、developer/message、agent/inbox/spliced 的 inserted 条目、session/title-llm-request 的 messages），但不重命名也不移除任何既有变体；按内容渲染未知 source.kind 的读取方继续安全地解释旧日志，这就是 same-version 的证据。agentTeam 投影 checkpoint 从状态版本 10 升到 11，因为已存的版本 10 行不含转发事实；更旧的 checkpoint 从未变的 Session 日志重建，不回填也不重写已提交代次。

<a id="verification"></a>
## 验证

变更后 packages/team/agent-team、packages/subagent/subagent、packages/api/gateway 与 packages/extensions/tool-cordis 的 tsc -b 通过；gen-persistence-catalog、gen-cordis-catalog 与 gen-cordis-api 已重新生成且其 --check 门通过；由于本 checkout 中 Rolldown 原生绑定不可用，行为性 vitest 执行交由协调者在 BigPC 运行器上完成。

<a id="dev-note"></a>
## 开发备注

无。
