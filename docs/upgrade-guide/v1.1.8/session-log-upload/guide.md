---
kind: upgrade-guide
description: "Standard Ocean profiles no longer attach the Session log to DeepSeek API requests."
---

# DeepSeek Session log upload

English | [中文](guide.zh.md)

## Change

Standard profiles disable the Session log contributor and remove its switch from General settings. Previously saved upload preferences cannot activate the disabled plugin. The adapter still sends the conversation context needed for inference.

## Migration

No action is required for standard profiles. Local history and manual export remain available. If you maintain a custom overlay, check whether it explicitly reactivates the `session-log-deepseek` entry. Remove that override to use the standard behavior.
