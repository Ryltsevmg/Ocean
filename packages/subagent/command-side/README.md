---
description: "The /side command: fork the current Session and send one question to the child as a side chat."
kind: "package-reference"
---

# @ocean/ocean-command-side

English | [中文](README.zh.md)

## Summary

`ocean-command-side` adds `/side <question>` to interactive Sessions. The command forks the current Session, sends the question to the child as its first user message, and acknowledges the child id. The child is an ordinary forked Session: it keeps the parent's completed history, runs independently, and appears in the Session list. The command does not open a Sidebar tab, change the parent's draft, or start a model turn in the parent.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Dev Note](#dev-note)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## Use this package

Mount the command beside the command registry and the interactive Host's `sessionController`:

```yaml
- id: command-side
  name: '@ocean/ocean-command-side'
```

Type `/side` followed by a question. The command trims the question, forks at the latest completed turn, and queues the text on the child. Empty input returns `Usage: /side <question>`. Without a live `sessionController`, it returns `Side chats require an interactive Host.` A fork or prompt failure is reported without retrying.

<a id="understand-the-implementation"></a>
## Understand the implementation

`startSideChat` calls `sessionController.fork` with `allowMigration: false` and `origin: 'side-chat'`, checks the command signal, then queues one text part through `sessionController.prompt`. The child's header records `origin: 'side-chat'` and the source in `parentSession`; the command records no parent event beyond the command lifecycle records because it does not alter the parent conversation. The command uses `recordInput: false` so the question is not duplicated in the parent log.

<a id="further-exploration"></a>
## Further Exploration

- [Subagent subsystem](../../../docs/subsystems/subagent.md) — fork and child Session semantics.
- [Web Side Chat](../../client/ui-subagent/README.md) — the tab that opens a fork and quotes selected text.

<a id="dev-note"></a>
## Dev Note

Tests cover the fork/prompt order and cancellation before prompt.

<a id="known-limitations-and-deferred-work"></a>
## Known Limitations and Deferred Work

- The command does not open the Side Chat tab; the child is visible in the Session list and in the source conversation's **Side chats** header action. The Web selection action **Ask in side chat** covers the tab flow.
- Fork uses the latest completed turn; `/side` does not accept an explicit boundary.
