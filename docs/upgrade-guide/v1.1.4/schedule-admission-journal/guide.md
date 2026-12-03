---
kind: upgrade-guide
description: "Schedule storage version 3 journals pending reminder deliveries."
---

# Schedule storage version 3

English | [中文](guide.zh.md)

## Change

Schedule now reserves each reminder in the same storage unit as its tasks before enqueuing it. The new Host reads versions 1 and 2 and stamps version 3 at the first write. Earlier Hosts refuse that stamp.

## Migration

1. Stop every Host sharing Schedule storage before upgrading. An already-running older writer can overwrite the new Host's changes. Take a consistent backup of Schedule storage and its target Sessions if you may need to return to an older release.
2. Start the new Host with the existing storage route. Reads preserve older tasks. An edit or delivery writes the current format.
3. To return to the earlier release, stop the Host and restore the matching backup. Changes made since the backup require separate reconciliation.
