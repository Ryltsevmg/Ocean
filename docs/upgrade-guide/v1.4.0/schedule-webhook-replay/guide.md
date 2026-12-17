---
kind: upgrade-guide
description: "Schedule storage version 4 persists webhook replay keys."
---

# Schedule storage version 4

English | [中文](guide.zh.md)

## Change

Schedule stores admitted webhook replay keys in a new `webhook_replays` table in the Schedule unit. The new Host reads versions 1 through 3 and stamps version 4 at the first write. Earlier Hosts refuse that stamp.

## Migration

1. Stop every Host sharing Schedule storage before upgrading. An already-running older writer can overwrite the new Host's changes. Take a consistent backup of Schedule storage if you may need to return to an older release.
2. Start the new Host with the existing storage route. Reads preserve older tasks and admissions. The next task edit, delivery, or webhook admission writes version 4.
3. To return to the earlier release, stop the Host and restore the matching backup. Replay keys accepted after the backup are lost, so a producer may deliver an event that was already accepted.
