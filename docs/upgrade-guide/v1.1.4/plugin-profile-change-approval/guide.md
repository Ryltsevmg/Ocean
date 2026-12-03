---
kind: upgrade-guide
description: "Agent-initiated plugin profile changes now require approval even in Full access."
---

# Approve plugin profile changes in Full access

English | [中文](guide.zh.md)

## Change

The `plugin_manager` tool in `danger-full-access` previously changed the profile without a per-call approval prompt. It now requires approval for each change, including bundle installation, activation, removal and compatibility exemptions. Inventory reads, commands run directly by the operator, and the Plugins page are unchanged.

## Migration

1. In an interactive session, keep approval prompts enabled and approve each plugin profile change only after checking the exact operation and target.
2. If a non-interactive profile uses approval policy `never` or has no approval channel, move plugin setup into an operator-owned provisioning step. Use `ocean plugin --profile <profile> --help` to see the explicit commands, or configure the profile in the Plugins page.
3. Confirm the selected and installed bundles match the intended profile before resuming automation.
