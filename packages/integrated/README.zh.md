---
description: "查找提供 Web 和桌面版内置功能的插件。"
kind: "package-group"
---

# integrated/ — Web 和桌面版插件

[English](README.md) | 中文

## 概述

这些包支持审查变更、管理工作树、听写和检查会话。本地 Web 配置负责组合插件。控制计算机仍需用户授权。

## 目录

- [包](#packages)
- [子系统](#subsystems)
- [开发备注](#dev-note)

<a id="packages"></a>
## 包

| 功能 | 包 |
|---|---|
| 变更请求 | [`forge`](forge/README.zh.md), [`client-ui-forge`](client-ui-forge/README.zh.md), [`forge-session`](forge-session/README.zh.md), [`forge-github`](forge-github/README.zh.md) |
| Git 工作树 | [`worktree`](worktree/README.zh.md), [`tool-worktree`](tool-worktree/README.zh.md) |
| 计算机操作 | [`cua`](cua/README.zh.md), [`cua-linux`](cua-linux/README.zh.md), [`cua-macos`](cua-macos/README.zh.md), [`cua-windows`](cua-windows/README.zh.md) |
| 浏览器控制 | [`browser-control`](browser-control/README.zh.md) |
| 语音输入 | [`speech-to-text`](speech-to-text/README.zh.md), [`api-speech-to-text`](api-speech-to-text/README.zh.md), [`client-ui-voice-input`](client-ui-voice-input/README.zh.md), [`speech-to-text-hex`](speech-to-text-hex/README.zh.md), [`speech-to-text-sensevoice`](speech-to-text-sensevoice/README.zh.md) |
| 诊断 | [`inspector`](inspector/README.zh.md), [`session-inspector`](session-inspector/README.zh.md), [`client-ui-stats`](client-ui-stats/README.zh.md) |
| 审查与会话标题 | [`auto-review`](auto-review/README.zh.md), [`session-title-all-prompts-llm`](session-title-all-prompts-llm/README.zh.md) |

<a id="subsystems"></a>
## 子系统

- [forge](../../docs/subsystems/forge.zh.md)
- [worktrees](../../docs/subsystems/worktrees.zh.md)
- [voice-input](../../docs/subsystems/voice-input.zh.md)
- [computer-use](../../docs/subsystems/computer-use.zh.md)
- [browser-use](../../docs/subsystems/browser-use.zh.md)

<a id="dev-note"></a>
## 开发备注

无。
