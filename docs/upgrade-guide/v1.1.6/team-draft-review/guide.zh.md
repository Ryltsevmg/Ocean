---
kind: upgrade-guide
description: "Team 新增 owner 提交的结果草稿、Lead 指派的评审人、带阻塞发现的初步评审、Lead 的版本决定、协调者的持久 Team 级暂停、必需的 team/draft 与 team/pause 日志事件，以及暂停线视图与三个 agentTeams 端点的浏览器交付；早于本版本的读取器会拒绝包含新事件的日志。"
---

# 读取 Team 结果草稿事实与必需的 team/draft 与 team/pause 事件

[English](guide.md) | 中文

## 变更

Team 增加结果草稿链条：当前任务 owner 通过 `team_draft_submit` 提交不可变的受限快照，Lead 通过 `team_draft_assign_reviewer` 指派独立评审人，被指派的评审人通过 `team_draft_review` 记录初步评审，Lead 通过 `team_draft_accept` 记录版本决定——`accept` 要求评审不携带未解决的阻塞发现；`team_draft_get` 读取事实与失效标记。每次修改向 Team Lead Session 追加一条必需的 `team/draft` 事件，只有该事件自身的严格 writer checkpoint 才让响应报告 `confirmed: true`；已追加但无法确认的修改报告 `TEAM_DRAFT_PERSISTENCE_UNCONFIRMED`。读取从不报告已确认的链条，决定从不完成其任务或执行外部动作，之后的任何 task 或 draft revision 变更都会取代它。

根通过 `team_pause` 工具或 `setPaused`，以必需的 `team/pause` v1 事件 `{ version: 1; paused: boolean; note?: string }` 记录协调者的 Team 级暂停：暂停期间拒绝新的 spawn 指派与写入者任务操作（`TEAM_PAUSED`）；已在运行的子代理、读取与普通任务修改继续进行。暂停在看板关闭时依然保持并跨重启存在；清除需要显式 `paused: false`；持久性未知报告 `TEAM_PAUSE_PERSISTENCE_UNCONFIRMED`。`agentTeam` 投影检查点从状态版本 7 经 9 升到 10；更早的检查点从未改写的 Session 日志重建，包含任一事件的日志在更早的构建上拒绝打开（必需，无 `ignorable` 标记）。

Web 设备获得浏览器交付：`agentTeam` 线视图重复 `paused` 与 `note`（派生视图——检查点保持版本 10，字段在暂停事实应用前不存在），并且 `agentTeams/setPaused`、`agentTeams/updateTask`、`agentTeams/getDraft` 成为 `sessions:write` 与 `sessions:read` 设备作用域下的 Remote 端点。改派只改写看板记录的负责人；`getDraft` 从不报告已确认的链条。

## 迁移

1. 在读取本版本写入的 Session 日志的代码中，将 `team/draft` 事件视为必需；跳过草稿事实会错误地重建链条。
2. 在同样的代码中，将 `team/pause` 事件视为必需；跳过暂停会在暂停的 Team 上放行 spawn 指派。
3. 把 `agentTeam` 检查点 `ver: 7` 到 `ver: 9` 的存储行视为重建信号；用 `drafts` 字段以及暂停值与备注解析 `ver: 10` 行。
4. 为 Team 启动子代理前检查 `agentTeams.isPaused(agent)`，为 true 时拒绝新的指派；被拒绝的指派不要自动重试。
5. 在每次修改前通过 `team_task_get` 或 `team_draft_get` 读取当前修订；把 `TEAM_DRAFT_STALE_REVISION` 当作重新读取的信号，而不是重试。
6. 把 `agentTeams/setPaused` 与 `agentTeams/updateTask` 加入 `sessions:write` 授予，把 `agentTeams/getDraft` 加入 `sessions:read`；把 `paused`/`note` 读作在暂停事实应用前不存在。
7. 运行 `pnpm run verify-upgrade-guides` 确认接受。
