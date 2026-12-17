---
kind: upgrade-guide
description: "Forge 绑定、worktree 创建以及 forge 面板的 worktree 操作改为必读的 Session 事件，更早的 Host 会拒绝读取。"
---

# Forge worktree 与绑定操作改为必读的 Session 事件

[English](guide.md) | 中文

## 变更

forge 插件不再向 Session 日志写入可忽略的 `plugin:` 记录。`@ocean/ocean-experimental-forge-session` 追加 `forge-session/binding`，`@ocean/ocean-experimental-worktree` 追加 `worktree/created`，`@ocean/ocean-experimental-client-ui-forge` 追加 `forge-panel/worktree`。每个事件都是必读事件，由各自的投影折叠；各投影也仍会折叠更早版本写下的 `plugin:forge-session/binding`、`plugin:worktree/created` 与 `plugin:client-ui-forge/worktree` 记录，因此已有 Session 保留其绑定、检出目录与 worktree 请求。更早版本的 Host 会拒绝打开日志中含有任一新事件的 Session，因为跳过必读事件可能改变 Session 的含义；不会为其改写任何内容。[持久化记录](../../../persistence-changes/2026-12-17-forge-plugin-records-to-events.zh.md)说明了两个方向的读取行为。

## 迁移

1. 升级所有共享 Session 存储的 Host。升级后绑定了变更请求、创建了 worktree 或请求了 worktree 的 Session 无法在更早的 Host 中打开；其存储的日志完好无损，下次升级后可再次打开。
2. 要回到更早的版本，请先停止 Host。不要为了可读而编辑或删除 Session 日志：更早的 Host 无法读取它们，而更新的 Host 会原样读取。
3. 确认迁移：打开一个跟踪 pull request 的 Session，或一个由 forge 面板创建过 worktree 的 Session，检查其绑定与 worktree 仍显示在 Session 摘要和 forge 面板中。然后对带有打开状态 pull request 的分支执行 `git push`，确认发现的 pull request 像以前一样出现。
