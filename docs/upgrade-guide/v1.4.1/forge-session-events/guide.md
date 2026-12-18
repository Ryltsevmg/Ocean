---
kind: upgrade-guide
description: "Forge bindings, worktree creations, and the forge panel's worktree actions are required Session events that earlier Hosts refuse to read."
---

# Forge worktree and binding actions are required Session events

English | [中文](guide.zh.md)

## Change

The forge plugins no longer write ignorable `plugin:` records to the Session log. `@ocean/ocean-experimental-forge-session` appends `forge-session/binding`, `@ocean/ocean-experimental-worktree` appends `worktree/created`, and `@ocean/ocean-experimental-client-ui-forge` appends `forge-panel/worktree`. Each is a required event that its owning projection folds, and each projection still folds the `plugin:forge-session/binding`, `plugin:worktree/created`, and `plugin:client-ui-forge/worktree` records that earlier releases wrote, so existing Sessions keep their bindings, checkouts, and worktree requests. A Host of an earlier release refuses to open a Session whose log contains one of the new events, because skipping a required event could change what the Session means; nothing is rewritten for it. The [persistence record](../../../persistence-changes/2026-12-17-forge-plugin-records-to-events.md) states both reader directions.

## Migration

1. Upgrade every Host that shares Session storage. A Session that bound a change request, created a worktree, or requested one after the upgrade does not open in an earlier Host; its stored log is intact and opens again after the next upgrade.
2. To return to the earlier release, stop the Host first. Do not edit or delete Session logs to make them readable: the earlier Host cannot read them, and a later Host reads them unchanged.
3. Confirm the migration: open a Session that tracks a pull request, or one whose worktree the forge panel created, and check that its bindings and worktree still show in the Session summary and the forge panel. Then run `git push` on a branch with an open pull request and confirm the discovered pull request appears as before.
