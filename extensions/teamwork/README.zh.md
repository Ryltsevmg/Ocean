# Ocean 1.1.8 的团队协作

[English](README.md) | 中文

在插件页面添加本地目录 extensions/teamwork 并启用该插件包。在新聊天中选择「Командная работа」预设（teamwork-coordinator）。已有会话保留原来的预设。如果用户尚未选择模式，协调员会在首次启动时启用共享看板。在工作区构建中，在空白聊天里选择协调员也会启用看板。已安装的 Ocean 1.1.8 需要新建会话才能自动启用看板。构建后在仓库根目录执行 `node extensions/teamwork/smoke.mjs --workspace` 进行隔离检查。

示例任务是让分析师和架构师独立评估方案，指定评审人，并在看板上比较结果。

协调员从 13 个隐藏角色中选择成员。所有角色均可读取看板，作为负责人提交结果，以及在获指派后评审结果。工程师和代码评审人还可在环境允许的权限下使用 bash。指派任务不会创建独立的工作副本。并行写入前请使用独立工作目录。

在 macOS 的仓库根目录运行以下检查。它使用已安装的 Desktop、临时会话和固定回复，无需网络。

```sh
env -i PATH="$PATH" OCEAN_INSTALL_DIR=/Applications/Ocean.app/Contents/Resources/app.asar/ocean ELECTRON_RUN_AS_NODE=1 /Applications/Ocean.app/Contents/MacOS/Ocean extensions/teamwork/smoke.mjs
```
