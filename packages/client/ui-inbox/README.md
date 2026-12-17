---
description: "Cross-session attention inbox with per-device settled and snoozed state."
kind: "package-reference"
---

# @ocean/ocean-client-ui-inbox

English | [中文](README.zh.md)

## Summary

Show every retained root Session that is waiting for the user, still working, or already set aside in one sidebar panel. A row opens the Session, snoozes it for an hour, or marks it settled; settled and snoozed choices live on this device. The panel reads the shared Session list and UI status, so an approval, a question, a plan review, or an unread completion appears without a second attention feed.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Select **Inbox** in the sidebar. **Needs you** lists Sessions with a pending approval, question, plan review, or an unread completion. **Working** lists running Sessions; **Settled** lists idle Sessions and anything marked settled. Counts follow the same rows.

Each row opens its Session in the main view. **Snooze** hides a row for one hour on this device, and **Mark settled** moves it to the settled section; **Reopen** restores it. A row with a pending approval or question has no **Mark settled** action; answer it in the Session first. Snoozing or settling changes no Session data and appends nothing to its log.

<a id="understand-the-implementation"></a>
## Understand the implementation

The plugin registers one `main` page keyed `inbox` and one `sidebar.panellist` glyph. Its page reads the root `useSessions` and `useSessionStatus` hooks, so the Host Session list remains the only roster. Rows are a pure projection: subagent and blank rows are skipped, pending and unread facts outrank running state, and snoozed rows disappear until their deadline.

Settled and snoozed preferences use a declared entry store and the browser's local storage key `ocean.inbox.v1`. The store owns every mutation; the page never writes storage directly. A storage denial keeps the in-memory choice for the current window.

<a id="further-exploration"></a>
## Further Exploration

- [Session controller](../../api/session-controller/README.md) — the list and status facts the page reads.
- [Web client](../../web/README.md) — slot and store conventions.
- [Sidebar](../ui-sidebar/README.md) — panel registration and icon seats.

<a id="model-experience"></a>
## Dev Note

None.

## Model Experience

None, as this package is local UI state and touches no prompt, message, schema, stream, or tool result. Opening a Session follows the ordinary conversation path, and the local preferences are not model-visible.

#### KV Cache effect

No model request prefix changes.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Per-device preferences.** Settled and snoozed choices do not follow the user to another browser or device; a Host-persisted watermark is deferred.
- **No automatic settling.** A Session stays in **Settled** only when it is idle or the user marked it; the inbox does not infer completion from inactivity.
- **No groups or bulk actions.** Rows are flat and one Session is opened, snoozed, or settled at a time.
- **Manual snooze only.** The single preset is one hour; a custom deadline picker is deferred.

<a id="dev-note"></a>
