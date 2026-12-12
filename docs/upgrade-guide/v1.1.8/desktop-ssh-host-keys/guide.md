---
kind: upgrade-guide
description: "Desktop SSH setup requires an already trusted host key for the selected computer."
---

# Verify the SSH host key before setup

English | [中文](guide.zh.md)

## Change

Desktop used to accept a new host key on first contact. Setup now invokes OpenSSH with `StrictHostKeyChecking=yes` and `BatchMode=yes`. A computer listed from `~/.ssh/config` can therefore appear in **Devices** even when SSH setup cannot authenticate it. Existing HTTPS connections are unaffected.

## Migration

1. Obtain the host key fingerprint from the computer's administrator or its trusted console. If the key changed unexpectedly, stop and verify the change before updating any trust record.
2. Use the same OpenSSH alias as Desktop. For a new computer, run `ssh <alias>` in a terminal and accept the key only if its fingerprint matches. OpenSSH normally records the key in `~/.ssh/known_hosts`.
3. Check that `ssh -o StrictHostKeyChecking=yes -o BatchMode=yes <alias> echo ready` prints `ready` without a prompt. Open **Devices** and select the verified computer.
