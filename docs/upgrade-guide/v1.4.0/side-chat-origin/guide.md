---
kind: upgrade-guide
description: "Side chats record a new Session header origin that earlier Hosts refuse to read."
---

# Side chats record `origin: 'side-chat'`

English | [中文](guide.zh.md)

## Change

A side chat — a fork created by **Ask in side chat** on selected text or by `/side` — now records `origin: 'side-chat'` and its source in `parentSession` in the Session header. Ordinary forks and subagent children are unchanged. The source's header lists its side chats, and archiving a source stops and gates them like subagent children. An earlier Host refuses to open a side-chat Session, because its header validation accepts only the `subagent` origin; the [persistence record](../../../persistence-changes/2026-12-17-side-chat-origin.md) states both reader directions.

## Migration

1. Upgrade every Host that shares Session storage; an earlier Host cannot open side chats created after the upgrade, and nothing is rewritten for them.
2. Select text in a conversation and confirm **Ask in side chat** opens a side chat; then confirm the header shows **Side chats · 1** and the side chat opens from it. A Session list still shows the side chat as an independent conversation.
3. To return to the earlier release, stop the Host. Side-chat Sessions stay stored and become readable again after the next upgrade; do not delete them.
