---
kind: upgrade-guide
description: "Sessions saved under retired Auto review permissions open in a confined mode without losing history."
---

# Recover retired Auto review sessions

English | [中文](guide.zh.md)

## Change

Ocean can open sessions carrying the original retired Auto review permission combination. It appends a transition to a read-only sandbox with approvals required, without discarding history or restoring the old privileges. Sessions that have a different retained permission combination still need explicit recovery; Ocean does not guess the owner's intent.

## Migration

1. Open a session that uses the original Auto review permissions. No file edits or old runtime are required.
2. Check that the session history is readable and the permission selector shows the confined mode. If an operation needs broader access, choose a supported mode explicitly before retrying.
