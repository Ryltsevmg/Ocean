---
description: "让 Agent 告诉用户刚发现或完成了什么，以及接下来要做什么。"
kind: "package-reference"
---

# @ocean/ocean-progress-updates

[English](README.md) | 中文

## 概述

`ocean-progress-updates` 添加一个系统提示词段落，要求 agent（智能体）在开始工作前和取得阶段性进展时简短汇报，而不是一直沉默到结束。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

随附的 Web 标准预设与默认 SDK 应用挂载此条目。在预设或 profile patch 中禁用该条目即可关闭进度提示。

```yaml
- id: progress-updates
  name: '@ocean/ocean-progress-updates'
```

<a id="understand-the-implementation"></a>
## 理解实现

插件在挂载作用域中按集中分配的 `BEHAVIOR_PROGRESS_UPDATES` 顺序注册 `behavior:progress-updates` 系统提示词段落。卸载条目会移除该注册。插件不接受配置。

<a id="further-exploration"></a>
## 进一步探索

- [系统提示词组装](../../../docs/subsystems/system-prompt.zh.md)

<a id="model-experience"></a>
## 模型体验

### 进度更新

#### 模型看到什么

该段落位于部署人设前缀之后。

##### 进度更新指引

```markdown
Send the user a 1–2 sentence update before starting and at natural checkpoints so they can follow along. Say what you just found or finished, and what you're doing next.
```

#### Token 影响

固定文本会增加作用域内请求的输入 token。

#### KV Cache 影响

各步骤的文本保持稳定，前缀可以复用。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- 具体的汇报时机和措辞由模型决定。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文 — 点击展开</summary>

无。

</details>
