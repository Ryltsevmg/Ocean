---
status: accepted
date: 2026-12-17
area: core
decides: "Side chats record origin 'side-chat' and their source in parentSession, so the source can list them and the archive gate can follow them; ordinary forks stay unlinked."
supersedes: []
superseded-by: []
---

# ADR-0005: Side chats are a linked Session origin

## Context

A side chat is a fork a user opens beside a conversation to ask a parallel question: from **Ask in side chat** on selected text, from the header's **Side chats** list once the conversation has one, or from `/side <question>`. The fork Remote deliberately creates an independent Session without `parentSession`; the header's `parentSession` records a subagent's direct creator, and `origin: 'subagent'` is what every reader switches on to tell a delegated child from an ordinary conversation. Lists indent only subagent rows, the archive gate follows only subagent lineage, and the archive dialog reports only running work whose owner answers the Workspace registry's admission events.

Without a durable link, a side chat is indistinguishable from any fork. The source conversation cannot list the side chats opened from it, archiving the source leaves a running side chat working on a question about an archived conversation, and a later step under the archived source runs where a subagent child's step would have been rejected. The link lives in the Session header, which is released persistence data: the released v0 to v3 validators accept only the `subagent` origin, and the v4 codec delegates header framing to the released v2 codec.

## Decision

`SessionHeader.origin` gains `'side-chat'` beside `'subagent'`. A side chat records `origin: 'side-chat'` and names its source in `parentSession`. The fork Remote takes an optional `origin: 'side-chat'` and records both fields only then; an ordinary fork stays unlinked, including a historical fork that retained a parent id without an origin.

Readers keep switching on `origin`. Subagent-only behavior — list indentation, the subagent catalog, lineage breadcrumbs, delivery through the parent address — stays keyed on `'subagent'`, so a side chat lists as an independent conversation. The source's header lists its side chats by `origin` and `parentSession`. `underArchivedSession` follows every linked origin, so a side chat beneath an archived source runs no step until the source is restored; the controller reports a running side chat as `side-chat` archive activity and cancels it with the source.

The v4 header codec holds the side-chat origin beside the released v2 codec: it removes the origin before delegating and restores it after, so the released v2 validator is untouched. An earlier Host refuses a side-chat header at decode, before any row is read or rewritten; the [persistence record](../persistence-changes/2026-12-17-side-chat-origin.md) and the [upgrade guide](../upgrade-guide/v1.4.0/side-chat-origin/guide.md) state both reader directions.

## Alternatives considered

- A plugin record in the child's log needs no header change, but a header list would scan every listed Session's log, and the archive gate would read cold logs before each step.
- Reusing `origin: 'subagent'` makes a side chat a delegated child: indented, catalogued, and delivered through the parent address.
- A separate header field for the side-chat source duplicates `parentSession` and leaves `origin` unable to explain why the two Sessions are linked.
- Leaving forks unlinked keeps the released header untouched and gives up the list and the lifecycle the side chat was asked for.

## Consequences

A side-chat Session is unreadable on an earlier Host until the next upgrade; nothing is rewritten for it. Every reader that adds linked-lineage behavior must decide for both origins rather than for `parentSession` alone. A reader that needs only subagent children keeps its `'subagent'` check.

## References

- [Session store](../../packages/core/session/README.md)
- [Session controller](../../packages/api/session-controller/README.md)
- [Persistence change record](../persistence-changes/2026-12-17-side-chat-origin.md)
- [Upgrade guide](../upgrade-guide/v1.4.0/side-chat-origin/guide.md)
