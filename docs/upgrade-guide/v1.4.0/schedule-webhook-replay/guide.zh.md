---
kind: upgrade-guide
description: "Schedule 存储版本 4 持久化 Webhook replay key。"
---

# Schedule 存储版本 4

[English](guide.md) | 中文

## 变更

Schedule 在 Schedule 单元中新增 `webhook_replays` 表，保存已准入的 Webhook replay key。新 Host 读取版本 1 到 3，并在首次写入时标记版本 4。旧 Host 会拒绝该版本戳。

## 迁移

1. 升级前停止所有共享 Schedule 存储的 Host。仍在运行的旧写入方可能覆盖新 Host 的修改。若可能需要回退，请对 Schedule 存储做一致备份。
2. 使用原有存储路由启动新 Host。读取会保留旧任务和 admission；下一次任务编辑、投递或 Webhook 准入写入版本 4。
3. 要回退到旧版本，停止 Host 并恢复匹配的备份。备份后接受的 replay key 会丢失，生产者可能重复投递已接受的事件。
