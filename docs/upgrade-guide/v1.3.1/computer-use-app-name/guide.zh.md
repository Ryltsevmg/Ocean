---
kind: upgrade-guide
description: "macOS Computer Use helper 应用从 DSH Computer Use 更名为 Ocean Computer Use；其 bundle 标识和可执行文件名不变。"
---

# Computer Use helper 应用更名为 Ocean Computer Use

[English](guide.md) | 中文

## 变更

macOS helper 应用包改为 `Ocean Computer Use.app` 与 `Ocean Computer Use Dev.app`，替代 `DSH Computer Use.app` 与 `DSH Computer Use Dev.app`。`Info.plist` 声明的显示名和包名同为 `Ocean Computer Use`，随包图标为 `OceanComputerUse.icns`。bundle 标识 `com.deepseek.harness.computer-use`、`com.deepseek.harness.computer-use.dev`，可执行文件名 `dsh-cua-native`，以及原生 socket 和 provider 标识均保持不变。

现有 macOS 辅助功能与屏幕录制授权仍绑定未变的 bundle 标识。使用旧 `.app` 文件名拼接 helper 路径的脚本、文档和自动化需要改用新文件名；回执布局与 `current.json` 版本选择不变。

## 迁移

1. 将包含 `DSH Computer Use.app` 或 `DSH Computer Use Dev.app` 的路径替换为 `Ocean Computer Use.app` 或 `Ocean Computer Use Dev.app`。
2. 如果本地脚本引用生成的路径，使用 `python3 packages/integrated/cua-macos/native/build_app.py --variant dev` 重新构建源码 helper 版本。
3. 如果重建了此前临时签名的开发版本，请在系统设置 → 隐私与安全性中重新检查 helper 条目；正式版授权仍绑定同一 bundle 标识。
