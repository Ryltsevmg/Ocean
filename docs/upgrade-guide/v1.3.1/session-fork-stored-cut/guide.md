---
kind: upgrade-guide
description: "session.fork cuts only at stored events, so a cold-read interrupted-turn closer is neither inherited nor accepted as atSeq."
---

# session.fork cuts only at stored events

English | [中文](guide.zh.md)

## Change

A Session whose process stopped inside a turn has a stored log that ends in that open turn. Reading it without resuming it closes the turn in memory with a `turn/end` whose reason is `interrupted`; the stored log gains that event only when the Session is next opened for writing, which resuming it does.

Previously, `session.fork` treated the in-memory closer as part of the source: a request without `atSeq` selected the closer as the latest completed turn, and the child inherited the crashed turn and the closer. A request whose `atSeq` named the closer succeeded the same way.

The fork cut now uses stored events only. For a stored Session whose last turn crashed and that has not been opened for writing since:

- A request without `atSeq` forks at the last stored completed turn, so the child omits the crashed turn; when the crashed turn is the only turn, the request fails with `session/fork-unavailable`.
- A request whose `atSeq` names the in-memory closer fails with `session/fork-unavailable`.
- A request whose `atSeq` names a stored event inside the crashed turn succeeds as before; the child closes the turn with reason `forked`.

Live Sessions, Sessions that ended every turn, and crashed Sessions that were resumed are unaffected. The Session format is unchanged.

## Migration

1. To fork a crashed Session with its last turn included, resume it first, for example by opening it in Web or Desktop or sending it a prompt, then call `session.fork`. Resuming stores the `interrupted` closer.
2. To fork without resuming, pass the `seq` of the last stored event as `atSeq`. The child inherits the open turn and closes it as `forked`.
3. Handle `session/fork-unavailable` from `session.fork` for a Session that has no stored completed turn.
4. Confirm the result by reading the child: its `inheritedEventCount` equals `atSeq + 1` for an explicit cut, and no inherited event is a `turn/end` with reason `interrupted` that the source has not stored.
