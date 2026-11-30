---
kind: upgrade-guide
description: "Device interaction requests and event delivery now require Session scopes."
---

# Device interaction requests require Session scopes

English | [中文](guide.zh.md)

## Change

In 1.1.3, a signed-in device could list and answer pending approval and question requests and receive their forwarded events without these Session scope checks. After the upgrade, `deviceApproval/list`, `deviceQuestion/list`, and delivery of these interactions on `$events` require `sessions:read`. `deviceApproval/answer`, `deviceQuestion/answer`, and settlement through `$events/result` require `sessions:write`. A write-only device can answer a known pending ID through `answer`, but cannot receive these interactions on `$events`. Settlement through `$events/result` also requires a matching delivery on an active stream and the same live device login. Devices created before scopes existed retain all rights when their scopes are absent.

Custom Host connection providers that omit the optional `HostConnectionHandle.devicePeerScopes` capability remain loadable, but device-scoped access fails closed because the Gateway cannot establish the exact Peer's rights. Principal-only `ctx.remoteAccess.decide()` and `snapshotFor()` calls cannot establish a device login's scopes: the Gateway device policy denies scoped actions and returns no device grants without a Peer.

## Migration

1. Inspect each affected device's rights in Settings under **Devices**. To list and answer interactions, the device needs both `sessions:read` and `sessions:write`. Retain every other scope the device needs; specifying any `--scope` limits it to the scopes named. To change rights, create or pair a replacement device with repeated `--scope` options as described in the [CLI device guide](../../../../apps/cli/README.md), connect and verify the replacement, then revoke the old device. Settings can list and revoke devices but cannot edit their rights. Pairing links and device tokens are credentials; keep them out of logs.
2. If you provide a custom `HostConnectionHandle`, implement `devicePeerScopes(peer)` using the exact Peer's active device login. Return its actual scopes, all scopes only for a legacy login whose scopes are absent, and `undefined` when its lease is missing, invalid, revoked, or expired. Do not substitute a device-wide lookup or grant extra scopes. For Host access checks and snapshots that need a device's grants, pass its live Peer to `ctx.remoteAccess.decideForPeer()` or `snapshotForPeer()` instead of using the principal-only variants. See the [connection contract](../../../../packages/client/connection/src/rpc.ts).
3. On an isolated test Host, prepare a controlled pending approval and set `OCEAN_HOST_URL` and `TEST_SESSION_ID` to that Host's HTTPS address and Session ID. Set `OCEAN_DEVICE_TOKEN` to the read-only device token without printing it, then list the approval:

   ```sh
   ocean connect --url "$OCEAN_HOST_URL" --token-env OCEAN_DEVICE_TOKEN approvals "$TEST_SESSION_ID"
   ```

   Set `TEST_APPROVAL_ID` to the listed test approval's ID. The following answer changes state; use it only for the controlled test approval, and confirm the read-only device is refused:

   ```sh
   ocean connect --url "$OCEAN_HOST_URL" --token-env OCEAN_DEVICE_TOKEN approve "$TEST_SESSION_ID" "$TEST_APPROVAL_ID" deny
   ```

   Set `OCEAN_DEVICE_TOKEN` to the replacement device token and verify the same list and answer operations with both scopes. If the earlier answer settled the request, prepare another controlled pending approval and use its new ID. An `accepted: false` result means the request is no longer pending for that Session, not that the answer succeeded. Check other required operations before revoking the old device.
