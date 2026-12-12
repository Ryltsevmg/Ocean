---
kind: upgrade-guide
description: "Desktop 通过 SSH 设置所选电脑前，必须已经信任该电脑的主机密钥。"
---

# 设置前验证 SSH 主机密钥

[English](guide.md) | 中文

## 变更

Desktop 过去会在首次连接时接受新主机密钥。现在设置时会使用 `StrictHostKeyChecking=yes` 和 `BatchMode=yes` 调用 OpenSSH。因此，从 `~/.ssh/config` 读取的电脑即使未通过 SSH 主机身份验证，也可能出现在**设备**中。已有的 HTTPS 连接不受影响。

## 迁移

1. 向电脑管理员或通过可信控制台获取主机密钥指纹。若密钥意外变更，请先停止操作并核实原因，再更新信任记录。
2. 使用与 Desktop 相同的 OpenSSH 别名。对于新电脑，在终端运行 `ssh <alias>`，仅在指纹匹配时接受密钥。OpenSSH 通常会将密钥记录在 `~/.ssh/known_hosts` 中。
3. 确认运行 `ssh -o StrictHostKeyChecking=yes -o BatchMode=yes <alias> echo ready` 时无需交互即可输出 `ready`。打开**设备**并选择已验证的电脑。
