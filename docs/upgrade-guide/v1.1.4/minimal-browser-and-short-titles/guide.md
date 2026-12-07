---
kind: upgrade-guide
description: "Browser admission in Desktop minimal and local titles for short opening messages."
---

# Browser sharing in minimal and short session titles

English | [中文](guide.zh.md)

## Change

In the Desktop `minimal` preset, browser tools first appear on the model request after the person shares a tab with this Session. The base bundle keeps the normalized opening message as the title when it fits the local fallback limits (five words and 40 UTF-8 bytes).

## Migration

1. Open the Browser panel and enable **Share with agent** on a tab before asking a minimal agent to use it. For custom workflows that need the previous declarations, set `shareFirstPresets: []` in the Desktop profile’s `browser-use-desktop` row and retain the row’s other settings.
2. Use `/regenerate-title` in a conversation to generate a title from its first message. To generate titles automatically for short opening messages, set `keepCompleteFallback: false` on the profile’s `session-title` row, preserving its three [required limits](../../../../packages/session/session-title/README.md#use-this-package).
