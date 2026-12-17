---
kind: upgrade-guide
description: "Computer Use 默认提供 computer-use skill，增加首次使用提示，并在未另行配置时于 30 秒后让授权请求超时。"
---

# Computer Use skill、首次使用提示与授权超时

[English](guide.md) | 中文

## 变更

Computer Use 提供方接受 `offerSkill`（默认 `true`）和 `approvalTimeoutMs`（默认 `30000`）。挂载 skill 注册表后，提供方注册 `computer-use` 运行时 skill；其摘要进入模型可见的 skill 目录，选择时才加载完整正文。项目、自定义和用户 skill 的优先级仍高于运行时条目。

在尚无已保存应用的本地 profile 中，首次 `getApp` 选择前 CUA 会通过 User Questions 显示一次性介绍提示。确认后会在现有 profile 权限状态中写入可选的 `firstUseDismissed` 字段，域版本不变；没有该字段的旧记录仍然有效，并会显示一次提示。子智能体、没有 answerer 的组合以及已保存应用的 profile 会跳过提示且不写入状态。

应用访问、物理指针授权和首次使用提示现在都遵循 `approvalTimeoutMs`：未回答的请求以 `ASK_TIMED_OUT` 拒绝，应用授权映射为 `APP_ACCESS_TIMED_OUT`，指针授权映射为 `MOUSE_APPROVAL_TIMED_OUT`，且不会保存拒绝。授权卡片会倒计时，并在指针、聚焦或键盘交互后暂停期限。在同一次调用中关闭首次使用提示后，紧随其后的应用授权不会超时。

User Questions 为阻塞式 `ask()` 请求增加可选的 `timeoutMs` 字段，并提供 `watchTimeout` 与 `holdTimeout` Remote 方法用于观察和暂停该期限。现有无限等待、计时 `askTimed()` 调用和 Session 格式均不变。

## 迁移

1. 在 CUA provider 行设置 `offerSkill: false`，可在保留 Computer Use 的同时保持原有提示词和 skill 目录不变。
2. 设置 `approvalTimeoutMs: false`，可让需要无限等待的 profile 恢复过去的授权与首次使用等待行为。
3. 渲染阻塞式请求的自定义 user-questions 回答方可忽略可选的超时句柄；其提示仍会在配置的期限后由 Host 判定超时。
4. 检查驱动 `getApp` 的自定义自动化：在交互式 profile 中首次选择现在会等待首次使用提示；没有 answerer 的脚本仍会跳过提示。
5. 现有权限存储记录无需迁移；新字段是可选的，旧读取方在没有该字段时可继续工作。
