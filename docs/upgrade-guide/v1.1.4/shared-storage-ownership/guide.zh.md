---
kind: upgrade-guide
description: "多个 Host 并发写入共享 JSON 单元时可能遇到所有权或版本冲突。"
---

# 在 Host 进程之间共享存储

[English](guide.md) | 中文

## 变更

Workspace、Schedule 和其他使用整单元 JSON 的写入方会检测并发提交。未能提交的操作返回 `unit-owned` 或 `write-conflict`。过期句柄检测到版本冲突后拒绝继续读写。协作执行器可在领域的整个生命周期内预留单元。Remote `workspace/create` 遇到存储冲突时返回 `gateway/internal` 和恢复提示。Remote `schedule/create` 和 `schedule/edit` 返回 `schedule/storage-contention`，存储错误码位于 `details.code`。

## 迁移

1. 升级前停止所有共享该存储根目录的 Host 进程。旧运行时可能在未经版本检查的情况下覆盖文件。
2. 启动已升级的 Host 进程。遇到 `write-conflict` 时关闭并重新打开相关领域或重启该 Host，然后核查已保存的变更，再决定是否重新提交。遇到 `unit-owned` 时查明当前所有者。
3. 更新 Remote 客户端，区分两种 Schedule 存储错误码，并在操作被拒时保留草稿。保留通用失败处理以兼容旧 Host。确认并发写入被拒时表单保持打开并提示恢复步骤。
4. 保留锁目录。对于独占逐记录领域，备份时应先停止 Host，再同时复制单元文件及其指向的一代记录。重新打开后核对预期数据。参见 [JSON 后端](../../../../packages/storage/storage-json/README.zh.md)。
