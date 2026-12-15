---
description: "使用 HEX 和多语言 Whisper 模型在本地转录录音。"
kind: "package-reference"
---

# @ocean/ocean-experimental-speech-to-text-hex

[English](README.md) | 中文

## 概述

此提供程序使用本地 [HEX](https://github.com/anomalyco/hex) 服务识别语音。macOS、Windows 和 Linux 需要单独安装 HEX。提供程序以 `hex service --embedded` 启动并保持模型进程，不自行录音。录音仍由 Host 完成，麦克风权限归 Ocean。

## 目录

- [使用此包](#use-this-package)
- [实现原理](#understand-the-implementation)
- [模型体验](#model-experience)
- [已知限制与待办工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

<a id="use-this-package"></a>
## 使用此包

默认模型 Whisper large-v3-turbo 支持约 99 种语言及自动检测，Q8 权重约 886 MB。`parakeet_v3` 支持 25 种欧洲语言（含俄语和乌克兰语）及自动检测，`gigaam_v3` 仅支持俄语，`sense_voice_small` 支持五种语言。提供程序公布所选模型支持的语言提示，支持自动检测时包含 `auto`。

从 [anomalyco/hex](https://github.com/anomalyco/hex) 安装 HEX。`executable` 可保留默认值（macOS 为 `/Applications/Hex.app/Contents/MacOS/hex`，其他平台为 `hex`），也可指定绝对路径。激活时仅注册提供程序。首次准备时启动进程，从标准输出读取回环连接握手，检查 API 版本为 `2`，并保持标准输入打开以维持进程。

<a id="understand-the-implementation"></a>
## 实现原理

<details>
<summary>连接与生命周期</summary>

准备时先调用 `GET /models`，再调用 `POST /models/{id}/prepare`，将 `downloading`、`verifying` 和 `loading` 事件转发给 Host。HEX 自行下载和验证模型，不提供 `downloadSources` 选项。转录时将完整 WAV 和所选语言发送至 `POST /transcriptions`，将 `transcript` 和 `durationMs` 转换为通用结果。

取消会关闭 HTTP 请求并停止进程，因为仅中止 HTTP 无法中断原生推理。空闲超过 `idleTimeoutMs` 后停止进程并释放模型；下次录音时重启并重新加载模型。

</details>

<a id="model-experience"></a>
## 模型体验

### 听写草稿

#### 模型看到的内容

提供程序将 `Transcript` 返回给调用方。模型只收到用户提交的文字，不会收到录音。

#### 令牌影响

只有提交的文字消耗输入令牌。本地推理不增加令牌。

#### KV 缓存影响

编辑草稿不改变缓存前缀。发送时追加用户消息。

## 已知限制与待办工作
<a id="known-limitations-and-deferred-work"></a>

- 必须安装 HEX，且 `apiVersion` 必须为 `2`。
- 提供程序不附带或安装 HEX；找不到可执行文件时，准备失败并报告配置路径。
- 首次准备 Whisper 需下载约 886 MB，可能耗时数分钟。
- 不使用 `@kitlangton/hex`，而是直接调用回环 API，由 Host 管理进程，无需新增 npm 依赖。
- 目录中的语言列表仅用于提供程序元数据；实际支持范围由 HEX 决定，不支持的提示会被拒绝。

<a id="dev-note"></a>
### 开发备注

无。
