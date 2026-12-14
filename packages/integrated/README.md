---
description: "Locate the plugins that supply integrated Web and Desktop features."
kind: "package-group"
---

# integrated/ — Web and Desktop plugins

English | [中文](README.zh.md)

## Summary

Use these packages to review changes, manage worktrees, dictate text and inspect Sessions. The local Web profile composes the plugins. Computer control still requires user permission.

## Table of Contents

- [Packages](#packages)
- [Subsystems](#subsystems)
- [Dev Note](#dev-note)

<a id="packages"></a>
## Packages

| Feature | Packages |
|---|---|
| Change requests | [`forge`](forge/README.md), [`client-ui-forge`](client-ui-forge/README.md), [`forge-session`](forge-session/README.md), [`forge-github`](forge-github/README.md) |
| Git worktrees | [`worktree`](worktree/README.md), [`tool-worktree`](tool-worktree/README.md) |
| Computer use | [`cua`](cua/README.md), [`cua-linux`](cua-linux/README.md), [`cua-macos`](cua-macos/README.md), [`cua-windows`](cua-windows/README.md) |
| Browser control | [`browser-control`](browser-control/README.md) |
| Voice input | [`speech-to-text`](speech-to-text/README.md), [`api-speech-to-text`](api-speech-to-text/README.md), [`client-ui-voice-input`](client-ui-voice-input/README.md), [`speech-to-text-hex`](speech-to-text-hex/README.md), [`speech-to-text-sensevoice`](speech-to-text-sensevoice/README.md) |
| Diagnostics | [`inspector`](inspector/README.md), [`session-inspector`](session-inspector/README.md), [`client-ui-stats`](client-ui-stats/README.md) |
| Review and Session titles | [`auto-review`](auto-review/README.md), [`session-title-all-prompts-llm`](session-title-all-prompts-llm/README.md) |

<a id="subsystems"></a>
## Subsystems

- [forge](../../docs/subsystems/forge.md)
- [worktrees](../../docs/subsystems/worktrees.md)
- [voice-input](../../docs/subsystems/voice-input.md)
- [computer-use](../../docs/subsystems/computer-use.md)
- [browser-use](../../docs/subsystems/browser-use.md)

<a id="dev-note"></a>
## Dev Note

None.
