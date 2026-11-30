---
kind: upgrade-guide
description: "Remote access followers can terminate when their access snapshot does not stabilize."
---

# Remote access followers can terminate on an unstable snapshot

English | [中文](guide.zh.md)

## Change

In 1.1.3, `remoteAccess/follow` did not report a terminal error when a policy repeatedly invalidated its own access snapshot during evaluation. After the upgrade, if 16 consecutive synchronous snapshot reads are invalidated before they complete, the stream terminates with `remote-access/snapshot-unstable`. The client clears non-owner access and keeps it unavailable until reload; it does not keep stale grants active.

## Migration

1. If you consume `remoteAccess/follow` directly, handle the terminal `RemoteError` with code `remote-access/snapshot-unstable`. Discard the prior non-owner access state and treat it as unavailable; do not keep using its grants. Do not retry repeatedly while the policy remains unstable.
2. If you own a custom access policy, inspect its evaluation callbacks and remove synchronous reentrant invalidations that continually invalidate the snapshot being read. After the policy is stable, reload the client or open a new follower to obtain a fresh baseline. Confirm that the baseline arrives and that a stable policy change produces the expected access update before resuming the operation.
