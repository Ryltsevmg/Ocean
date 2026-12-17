---
kind: upgrade-guide
description: "Team 获得已发布的计划：必需的 team/plan 日志事件、Lead 工具 team_plan_publish，以及任务板中的计划分组；早于本发布的读取方拒绝包含新事件的日志。"
---

# 通过必需的 team/plan 事件发布 Team 计划

[English](guide.md) | 中文

## 变更

Lead 在 Lead Session 中以单个 `team/plan` v1 事件 `{ version: 1; teamId: TeamId; plan: { id, sourceMessageId, request, goal, criteria }; tasks: TeamTaskSnapshot[] }` 发布一项用户请求的完整计划。主机从空白归一化后与 `request` 相同的最近一条人类 `user/message` 解析 `sourceMessageId`，并在追加前校验每个步骤和完整依赖图，因此被拒绝的计划不创建任何任务。计划任务是普通的共享任务。

`agentTeam` 投影检查点从状态版本 20 升至 21，并增加可选的 `plans` 列表；任务视图增加可选的 `planId`。较旧的检查点从不变的会话日志重建。包含 `team/plan` 的日志在较旧的构建上拒绝打开，因为该事件是必需的且不带 `ignorable` 标记。会话格式版本不变。

Lead 工具 `team_plan_publish` 提供该操作。同一人类消息的重复返回其首个计划且不追加任何内容；新消息与某个未完成计划的文本相同时报告 `TEAM_PLAN_REPEAT_REQUIRES_CHOICE`，直到请求指明 `repeat: 'existing'` 或 `repeat: 'new'`。

## 迁移

1. 在读取本发布写出的会话日志的代码中，将 `team/plan` 作为必需事件处理，并将 `tasks` 的每个成员像 `team/task` v2 事件一样折叠，然后再记录计划；跳过计划会丢失其任务。
2. 将 `agentTeam` 检查点中 `ver: 20` 的行视为重建触发；解析带可选 `plans` 字段的 `ver: 21` 行。
3. 将任务视图中的 `planId` 作为可选字段读取；计划之外创建的任务不携带它。
4. 将使用 `team_task_create` 分解请求的 Lead 提示改为通过 `team_plan_publish` 发布一个计划，并匹配 NFC 与空白归一化后的用户请求。
5. 运行 `pnpm run verify-upgrade-guides` 确认验收。
