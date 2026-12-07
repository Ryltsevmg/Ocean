---
kind: upgrade-guide
description: "Desktop SSH setup requires Linux locking utilities and keeps the current data directory in place when switching managed releases."
---

# Update a Linux Host prepared over SSH

English | [中文](guide.zh.md)

## Change

Desktop stages a verified Linux release before switching the running Host. Setup now requires `flock` and `setsid`. Stopping a running Host automatically requires Linux pidfd support and Python 3.9 or later. Setup refuses to downgrade existing data. After a different binary has run, recovery requires reconciling current shared writes and revocations with a compatible backup before restarting a previous reader.

## Migration

1. On the Host, verify `command -v flock setsid`. When Python pidfd support is unavailable, stop the managed Host and wait for exit before choosing **Start Host over SSH**.
2. Back up external stores and allow space for a private copy of the default `~/.ocean`. Other profiles can write during this copy. Coordinate all writers when taking a consistent backup. Use the [supervised update and restore procedure](../../../cookbook/deploying-remote-host.md#back-up-restore-and-update) for a custom data root, a downgrade, or a recorded interruption in `~/.ocean-server/run/pending-switch`.
3. Confirm the advertised address opens the expected Host, a known Session and its attachments can be read, and a revoked device remains blocked.
