---
kind: upgrade-guide
description: "Plugins can receive a second prompt assembly in one step when access to tools changes."
---

# Handle tool access changes during prompt assembly

English | [中文](guide.zh.md)

## Change

Ocean previously reused the first prompt and tool declarations throughout a step. A plugin that counted calls to `system-prompt/assemble` could treat one call as one proposed step. Now each request attempt checks which of the original registrations remain visible after route preparation. A change runs prompt assembly again, including section providers and the presentation waterfall. A replacement with the same name cannot take over the old registration in that step.

The loop keeps the original model selection and tool condition results. It does not repeat `agent/pre-step` or admit user messages twice. If access changes again during the rebuild, the turn ends with `TOOL_ACTIVATION_FAILED` before that attempt reaches the provider. Check the queue before resubmitting. Ocean returns unsent user input after a failed rebuild on the first attempt.

## Migration

1. Check plugins that register `system-prompt/assemble`, prompt sections, or tool providers. Keep rendering safe to repeat. Move one-time effects out of rendering.
2. Use `context.toolSet` when rendering tool guidance for a step. A fresh registry lookup can include tools that the current step cannot execute.
3. Remove a test tool in `agent/pre-step` and inspect the next `request/header`. Confirm that the current tool list excludes the removed registration and that the session contains one copy of the user's message.
