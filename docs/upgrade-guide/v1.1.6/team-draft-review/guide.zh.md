---
kind: upgrade-guide
description: "Team 新增 owner 提交的结果草稿、Lead 指派的评审人、带阻塞发现的初步评审、Lead 的版本决定，以及必需的 team/draft 日志事件；早于本版本的读取器会拒绝包含该事件的日志。"
---

# 读取 Team 结果草稿事实与必需的 team/draft 事件

[English](guide.md) | 中文

## 变更

Team 增加结果草稿链条：当前任务 owner 通过 `team_draft_submit` 提交不可变的受限快照，Lead 通过 `team_draft_assign_reviewer` 指派独立评审人，被指派的评审人通过 `team_draft_review` 记录初步评审并可列出未解决的阻塞发现，Lead 通过 `team_draft_accept` 记录版本决定——`accept` 要求评审不携带未解决的阻塞发现——`team_draft_get` 读取事实与失效标记。每次修改向 Team Lead Session 追加一条必需的 `team/draft` 事件，并且只有该事件自身的严格 writer checkpoint 才让响应报告 `confirmed: true`；已追加但无法确认的修改报告 `TEAM_DRAFT_PERSISTENCE_UNCONFIRMED`。读取从不报告已确认的链条，已记录的决定也从不完成其任务或执行外部动作。之后的任何 task 或 draft revision 变更都会取代已记录的决定。`agentTeam` 投影检查点从状态版本 7 升到 9；更早的检查点从未改写的 Session 日志重建。包含 `team/draft` 的日志在本版本之前的 harness 构建上拒绝打开，因为该事件是必需的且不带 `ignorable` 标记。

## 迁移

1. 在读取本版本写入的 Session 日志的代码中，将 `team/draft` 事件视为必需：升级读取器，不要跳过该事件，因为跳过草稿事实会错误地重建草稿链条。
2. 在消费 `agentTeam` 投影检查点的代码中，把 `ver: 7` 或 `ver: 8` 的存储行视为重建信号，并用新增的 `drafts` 字段解析 `ver: 9` 行。
3. 在驱动结果经过评审的代码中，在每次修改（包括 `team_draft_accept`）前通过 `team_task_get` 或 `team_draft_get` 读取当前修订，并把 `TEAM_DRAFT_STALE_REVISION` 当作重新读取的信号，而不是重试。
4. 运行 `pnpm run verify-upgrade-guides`，确认当前版本接受本指南。
