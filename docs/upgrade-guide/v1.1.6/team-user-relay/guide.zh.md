---
kind: upgrade-guide
description: "Team 获得用户转发：浏览器 agentTeams/sendUserMessage 端点、必需的 team/user-intent 日志事件、按宿主铸造操作 id 的成员侧投递去重，以及协调者 typed 的 team-user-intent 重建；早于本发布的读取方拒绝包含新事件的日志。"
---

# 通过必需的 team/user-intent 事件把用户消息转发给 Team 成员

[English](guide.md) | 中文

## 变更

Team 获得用户转发：浏览器 `agentTeams/sendUserMessage` 端点（`sessions:write` 设备作用域）把用户消息从 Lead 的团队上下文发给一名可继续成员。转发的持久源头是 Lead Session 中必需的 `team/user-intent` v1 事件 `{ version: 1; teamId: TeamId; intent: { operationId, childId, childName?, text } }`；它的严格写入 checkpoint 先确认事实，投递才会开始，无法确认的追加报告 `TEAM_USER_INTENT_PERSISTENCE_UNCONFIRMED` 且不做投递。投递不属于事实的事务，返回 `{ kind: 'accepted', messageId }` 或 `{ kind: 'refused', reason }`；投递被拒时事实保持 pending，同一操作的重复必须重复完全相同的成员与文本，否则报告 `TEAM_OPERATION_MISMATCH`。文本不超过 16384 个 UTF-16 代码单元，本切片只转发文本。

成员收到文本时，它是成员自己的用户输入并携带宿主铸造的操作 id，投递按它去重：同一操作的重复以该操作已产生的消息作答——仍在两个收件箱之一或已进入对话，包括冷恢复之后——而不产生第二个副本。成员 Session 在新的 `subagentPromptOperations` 投影（checkpoint 版本 1）中记录已消费的操作。投递契约新增 `SubagentPromptOperationId` 品牌：非远程的 `relayPrompt` 必须携带它，浏览器 `subagents/prompt` 端点以 `gateway/bad-request` 拒绝携带它的请求；浏览器调用方继续以 `requestId` 标识自己。

Lead 在自己的下一步把每个还没有对话标记的 intent 重建为携带新 `team-user-intent` 消息来源的 `user/message`，loop 像任何步骤输入一样持久化它，fold 从同一事件把该操作标记为已物化，因此重建恰好发生一次并跨重启成立。空闲的 Lead 不会被唤醒。`agentTeam` 投影 checkpoint 从状态版本 10 升到 11；更旧的 checkpoint 从未变的 Session 日志重建，包含 `team/user-intent` 的日志在旧构建上拒绝打开（必需、无 `ignorable` 标记）。Session 格式版本未变，该变更以 same-version 确认。

## 迁移

1. 在读取本发布所写 Session 日志的代码中，把 `team/user-intent` 当作必需处理；跳过它会丢失转发用户文本的持久源头和协调者的重建。
2. 把 `agentTeam` checkpoint 行 `ver: 10` 当作重建触发；按 `intents` 与 `materializedIntents` 字段解析 `ver: 11` 行。
3. 读取转发去重状态时，处理成员 Session 上 `subagentPromptOperations` checkpoint 行 `ver: 1`。
4. 浏览器调用方调用 `subagents/prompt` 时永远不要发送 `operationId`；以 `requestId` 标识。宿主所有的转发走 `relayPrompt`。
5. 把 `agentTeams/sendUserMessage` 加入 `sessions:write` 设备作用域授权。
6. 按内容渲染未知 `source.kind` 值（包括 `team-user-intent`），而不是当作失败。
7. 运行 `pnpm run verify-upgrade-guides` 确认接受。
