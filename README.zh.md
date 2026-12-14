# Ocean

[English](README.md) | 中文

<!-- USER_LANGUAGES_START -->
[Русский](README.ru.md) | [日本語](README.ja.md) | [Español](README.es.md) | [Français](README.fr.md) | [Deutsch](README.de.md) | [Português](README.pt.md) | [한국어](README.ko.md)
<!-- USER_LANGUAGES_END -->

**适用于 macOS、Windows 和 Linux 的 AI 编程智能体。**

[![Release](https://img.shields.io/github/v/release/Ryltsevmg/Ocean)](https://github.com/Ryltsevmg/Ocean/releases/latest) [![License: MIT](https://img.shields.io/github/license/Ryltsevmg/Ocean)](LICENSE) ![Platforms](https://img.shields.io/badge/platforms-macOS%20%7C%20Windows%20%7C%20Linux-blue)

[网站](https://oceanharness.com/en/) · [下载](https://github.com/Ryltsevmg/Ocean/releases/latest) · [插件](https://oceanharness.com/en/plugins/) · [用户指南](docs/user/index.zh.md) · [Русский](README.ru.md)

打开代码仓库，让 Ocean 复现并修复问题、运行测试，然后在同一会话中检查改动。下图使用示例数据。

![Ocean 主窗口](docs/assets/readme/development.webp)

Ocean 处于开发者预览状态。运行前请阅读[安全说明](SAFETY.zh.md)。

## Ocean 能做什么

- 将独立任务分配给子智能体，在共享看板上跟踪进度。
- 在「设置 → 模型」中添加提供商。能否使用模型以及价格由你选择的提供商决定。 在对话中切换账号，保留当前模型和推理深度。
- 保持 Ocean Desktop 运行，用手机扫描二维码，通过 Relay 访问项目和对话。
- 从目录安装插件。[插件页面](https://oceanharness.com/en/plugins/)。
- 由你决定 Ocean 可以访问哪些网站和应用。登录和其他手动步骤仍由你完成。

## 安装

| 系统 | [最新版本](https://github.com/Ryltsevmg/Ocean/releases/latest)中的文件 | 签名 |
|---|---|---|
| macOS，Apple silicon | `ocean-<version>-mac-arm64.dmg` | Developer ID，已公证 |
| Windows x64 | `ocean-<version>-win-x64-unsigned.exe` | 无。Windows SmartScreen 会显示警告 |
| Linux x64 和 arm64 | `ocean-linux-x86_64.AppImage`, `ocean-linux-arm64.AppImage`, `ocean-<version>-linux-x64.tar.gz`, `ocean-<version>-linux-arm64.tar.gz` | 无 |

还没有 Intel Mac 的构建。请用同一版本中的 `SHA256SUMS` 核对下载文件。同一版本还包含用于提交 Microsoft Store 的 `ocean-<version>-store-x64.appx`。该包在本地未签名，也不是本机安装程序。

## 首次运行

1. 安装并打开应用。
2. 打开「设置 → 模型」并添加你的提供商。
3. 创建会话并描述第一项任务。

分步说明：[快速开始](https://oceanharness.com/en/start/)。

## Ocean Pass

Ocean Pass 是 Ocean 作者提供的另一项付费服务。它提供一个与 OpenAI 兼容的 API 密钥，可用卢布支付，并为俄罗斯的个体经营者和公司提供结算单据。

Ocean 把它当作任何一个与 OpenAI 兼容的提供商来使用。在「设置 → 模型」中选择「添加模型提供商」，然后选择「自定义模型 API」，填入基址 `https://oceanpass.ru/v1` 和你的密钥。Ocean Pass 并未内置在 Ocean 中，Ocean 也可以使用任何其他提供商。[oceanpass.ru](https://oceanpass.ru/?utm_source=github&utm_medium=readme&utm_campaign=ocean-readme)

![Ocean「设置 → 模型」：「自定义模型 API」表单，含基址和 API 密钥字段](docs/assets/readme/settings-models.png)

## Ocean 从何而来

Ocean 是 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 的独立维护衍生版本，最初由 DeepSeek 开发。修改并不表示上游认可。版权声明和依赖许可证见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

## 文档

- [用户指南](docs/user/index.zh.md)
- [架构](docs/architecture.zh.md)
- [贡献指南](CONTRIBUTING.zh.md)
- [安全](SAFETY.zh.md)
- [品牌指南](docs/brand-guidelines.zh.md)

[GitHub Actions](.github/workflows/) 中的验证工作流会在 pull request 和推送到 main 时运行。发布版本使用标签 `ocean-v<version>`。打包是依赖打包机器配置的手动步骤：macOS 包使用 Developer ID 签名并公证，Linux AppImage 由 [ocean-release-linux](.github/workflows/ocean-release-linux.yml) 工作流生成，各平台的流程由 [Desktop 打包指南](apps/desktop/packaging/README.zh.md) 维护。包只有经过显式上传才会进入更新源，因此本地构建永远不会成为更新通道。

## 反馈

根据仓库访问权限，通过 [Ocean issues](https://github.com/Ryltsevmg/Ocean/issues) 报告可复现的问题，或通过 [Ocean 支持](mailto:support@oceanharness.com) 联系我们；[Telegram 支持机器人](https://t.me/oceanchatsupportbot)仍作为附加渠道。不要在公开 issue 中发布令牌、私密会话日志或个人数据。

## 许可证与致谢

[MIT](LICENSE)。源码来源、保留的版权声明和依赖条款记录于[第三方声明](THIRD_PARTY_NOTICES.md)。
