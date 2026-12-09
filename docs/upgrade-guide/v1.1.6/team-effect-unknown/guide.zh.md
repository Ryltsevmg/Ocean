---
kind: upgrade-guide
description: "Team 任务工具在变更被追加后以结果未知代替中止或策略反馈，并且不再能在注册表执行器之外运行。"
---

# 处理未知的 Team 任务结果

[English](guide.md) | 中文

## 变更

`team_task_create` 与 `team_task_update` 是受保护的副作用工具。它们的定义不再能直接通过 `execute` 运行：在注册表执行器之外的调用以 `TOOL_PROTECTED_EXECUTOR_REQUIRED` 失败。在 Session 内，已追加变更的调用在随后被取消、被 post-execute 策略阻止或改写结果、或结果由 `tools/execute` 包装层改写时，不再报告 `ABORTED`。这些情况，以及隐藏此类嵌套结果或在调用仍在进行时返回的程序，都以固定结果 `Outcome unknown. Check the affected state before retrying.` 结束，代码为 `TOOL_EFFECT_OUTCOME_UNKNOWN`。在已标记的嵌套调用之后失败或被取消的程序，其结果同样被替换为该披露。Session 无法记录嵌套调用时，`PTC_DISPATCH_LOG_FAILED` 仍然优先。保持不变：已追加变更但刷盘未确认的调用保留 `TEAM_TASK_PERSISTENCE_UNCONFIRMED` 及其可操作的消息；从未到达变更的调用保留原有错误。

## 迁移

1. 在对 `ctx.tools.executable()` 返回的这两个工具的定义直接调用 `execute` 的代码中，改为通过 `ctx.tools.execute` 或 agent loop 分发调用；确认调用不再以 `TOOL_PROTECTED_EXECUTOR_REQUIRED` 失败。
2. 在检查 Team 任务结果的代码中，把 `TOOL_EFFECT_OUTCOME_UNKNOWN` 视为可能已提交的变更：先通过 `team_task_get` 或 `team_task_list` 读取任务板，再重复修改。移除在这两个工具返回 `ABORTED` 或被策略阻止后不读取任务板就自动重试的逻辑。
3. 在变更被追加后取消这两个工具、或用 `tools/post-execute` 监听器阻止其结果的测试中，预期 `TOOL_EFFECT_OUTCOME_UNKNOWN`；需要原有 `ABORTED` 结果的测试必须在变更被追加前取消。
4. 运行 `pnpm run verify-upgrade-guides`，确认它在当前版本下接受本指南。
