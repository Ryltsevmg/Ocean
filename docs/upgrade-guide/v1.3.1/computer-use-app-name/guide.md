---
kind: upgrade-guide
description: "The macOS Computer Use helper application is renamed from DSH Computer Use to Ocean Computer Use; its bundle identifier and executable name do not change."
---

# Computer Use helper application is named Ocean Computer Use

English | [中文](guide.zh.md)

## Change

The macOS helper application bundles are now named `Ocean Computer Use.app` and `Ocean Computer Use Dev.app` instead of `DSH Computer Use.app` and `DSH Computer Use Dev.app`. `Info.plist` declares the same `Ocean Computer Use` display and bundle name, and the packaged icon is `OceanComputerUse.icns`. The bundle identifiers `com.deepseek.harness.computer-use` and `com.deepseek.harness.computer-use.dev`, the executable name `dsh-cua-native`, and the native socket and provider identifiers are unchanged.

Existing macOS Accessibility and Screen Recording grants remain associated with the unchanged bundle identifier. Scripts, documentation, and automation that construct the helper path from the old `.app` filename must use the new filename; the receipt layout and `current.json` generation selection are unchanged.

## Migration

1. Replace paths containing `DSH Computer Use.app` or `DSH Computer Use Dev.app` with `Ocean Computer Use.app` or `Ocean Computer Use Dev.app`.
2. Rebuild source helper generations with `python3 packages/integrated/cua-macos/native/build_app.py --variant dev` if a local script references the generated path.
3. Recheck the helper entry in System Settings → Privacy & Security if a previously ad-hoc-signed development build was rebuilt; release grants keep the same bundle identifier.
