# 使用 Web UI

[English](index.md) | 中文

<!-- USER_LANGUAGES_START -->
[Русский](index.ru.md) | [日本語](index.ja.md) | [Español](index.es.md) | [Français](index.fr.md) | [Deutsch](index.de.md) | [Português](index.pt.md) | [한국어](index.ko.md)
<!-- USER_LANGUAGES_END -->

请先按照[根目录 README](../../development.zh.md) 中的说明启动 Web UI；命令会打印其访问地址。本指南从服务器已经运行的状态开始。`ocean` 进程会把启动时所在的目录作为默认文件系统位置；全新的 Web UI 则不会选中任何工作区，你需要添加一个工作区。

## 配置模型

打开**设置 → 模型**并选择模型提供方；[模型配置指南](./providers.zh.md)介绍支持的提供方和自定义 OpenAI 兼容端点。选择 DeepSeek 路由时，输入你的 [DeepSeek API 密钥](https://platform.deepseek.com/)并保存。模型路由会立即可用，不需要重启服务器。

## 选择工作区

点击**选择工作区**，添加启动 `ocean` 时所在的项目目录，然后选中它。选中工作区前，会话输入框不可用。

## 运行任务

启动一个会话并发送：

> Summarize this repository and identify its main packages.

Agent（智能体）可以读取和编辑工作区文件、运行命令、委派工作并维护计划。如果根据当前权限策略，某项操作需要审批，Web UI 会先询问你。

## 更改外观、团队协作与连接设备

打开**设置 → 主题**选择配色主题，打开**设置 → 通用**在浅色、深色和跟随系统之间切换，并设置文本、代码和终端字体及字号。**Agent 预设**设置区选择新对话的默认预设，并为每个项目设置项目默认预设、**团队设置**和已确认的项目记录。在对话的模型与推理等级菜单中打开**启用智能体团队协作**开关即可使用共享任务板。在 Desktop 中，侧栏的**设备**和应用菜单的**连接到远程 Host**管理已保存的 Host、**连接手机**和**启动 Relay**；[远程 Host 指南](../../cookbook/deploying-remote-host.zh.md)说明 Host 的运行与管理。

## 继续使用

- [配置模型](./providers.zh.md)
- [配置网络代理](./network-proxy.zh.md)
- [使用 MCP 记忆](./mcp-memory.zh.md)
- [安排提醒](./schedule.zh.md)
- [使用 Python SDK](./python-sdk.zh.md)
- [在反向代理之后发布 Web UI](./public-deployments.zh.md)
- [卸载 Ocean 桌面端](./desktop-uninstall-cleanup.zh.md)
- [使用其他 CLI 模式](../../../apps/cli/README.zh.md)
- [开发插件](../develop/basic/index.zh.md)
