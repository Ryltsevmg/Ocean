---
kind: upgrade-guide
description: "Desktop 的 SSH 设置需要 Linux 锁工具，并在切换受管版本时将当前数据目录保留在原处。"
---

# 更新通过 SSH 准备的 Linux Host

[English](guide.md) | 中文

## 变更

Desktop 在暂存目录中验证 Linux 版本，再切换正在运行的 Host。设置现在需要 `flock` 和 `setsid`。自动停止运行中的 Host 需要 Linux pidfd 支持和 Python 3.9 或更高版本。设置会拒绝使用现有数据降级。若其他可执行文件已经运行，恢复时须在启动旧读取器前，将最新的共享写入和设备撤销记录与兼容备份核对。

## 迁移

1. 在 Host 上用 `command -v flock setsid` 确认工具可用。如果 Python 不支持 pidfd，请先停止受管 Host，等待退出后再选择**通过 SSH 启动 Host**。
2. 备份外部存储，并为默认 `~/.ocean` 的私有副本预留空间。复制期间其他 profile 仍可写入。要取得一致的备份，请协调所有写入方。使用自定义数据根目录、降级或 `~/.ocean-server/run/pending-switch` 记录了中断操作时，按[人工更新与恢复步骤](../../../cookbook/deploying-remote-host.zh.md#back-up-restore-and-update)处理。
3. 确认公布的地址能打开预期的 Host，已有 Session 及其附件可读，且已撤销的设备仍被拒绝。
