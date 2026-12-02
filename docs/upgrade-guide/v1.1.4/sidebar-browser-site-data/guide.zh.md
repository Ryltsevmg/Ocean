---
kind: upgrade-guide
description: "本地 Desktop 浏览器 tab 中的持久 Cookie 和站点存储会跨应用重启保留。"
---

# Desktop 浏览器重启后保留站点数据

[English](guide.md) | 中文

## 变更

旧版本在 Ocean 退出时丢弃本地 Desktop 浏览器 tab 的 Cookie 和站点存储。现在工作区会跨重启保留持久 Cookie 和站点存储，因此网站可以维持登录状态。Cookie 的有效期仍由网站决定。每个未加入工作区的 Session 有独立存储。

## 迁移

1. 如需移除站点数据，在相应工作区或未分组 Session 中打开一个浏览器 tab。打开**浏览器菜单**，选择**清除网站数据**并确认。这将清除该工作区或未分组 Session 内所有站点的数据。
2. 重新打开先前通过持久 Cookie 保持登录的网站，检查是否需要重新登录。浏览历史和已存登录信息分别通过[浏览器菜单](../../../../packages/client/ui-sidebar-browser/README.zh.md#browser-menu)中对应的删除操作清除。
