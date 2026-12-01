---
kind: upgrade-guide
description: "设备交互请求和事件投递现在需要 Session 权限范围。"
---

# 设备交互请求需要 Session 权限范围

[English](guide.md) | 中文

## 变更

在 1.1.4 中，已登录设备可以列出和回答待处理的审批与问题请求，并接收转发事件，无需这些 Session 权限范围检查。升级后，`deviceApproval/list`、`deviceQuestion/list` 和 `$events` 上这些交互的投递需要 `sessions:read`。`deviceApproval/answer`、`deviceQuestion/answer` 和通过 `$events/result` 处理答复需要 `sessions:write`。只写设备可以通过 `answer` 回答已知的待处理 ID，但不能在 `$events` 上接收这些交互。通过 `$events/result` 处理答复还需要活动流上的匹配投递和同一有效设备登录。在权限范围出现之前创建的设备在其权限范围缺失时保留全部权限。

省略可选 `HostConnectionHandle.devicePeerScopes` 能力的自定义 Host 连接提供方仍可加载，但由于 Gateway 无法确定该 Peer 的权限，受设备权限范围约束的访问将按拒绝处理。仅提供 principal 的 `ctx.remoteAccess.decide()` 和 `snapshotFor()` 调用无法确定设备登录的权限范围：没有 Peer 时，Gateway 设备策略会拒绝受权限范围约束的操作，且不返回设备授权。

## 迁移

1. 在设置的 **Devices** 页面检查每个受影响设备的权限。要列出和回答交互，设备需要同时具有 `sessions:read` 和 `sessions:write`。保留设备需要的所有其他权限范围；只要指定了 `--scope`，设备就只持有列出的权限范围。要更改权限，请按 [CLI 设备指南](../../../../apps/cli/README.zh.md)使用重复的 `--scope` 选项创建或配对替代设备，连接并验证替代设备后，再撤销旧设备。设置可以列出和撤销设备，但不能编辑其权限。配对链接和设备令牌都是凭据；不要将它们写入日志。
2. 如果你提供自定义 `HostConnectionHandle`，请用该 Peer 自己的有效设备登录实现 `devicePeerScopes(peer)`。返回其实际权限范围；只有缺少权限范围的旧登录才返回全部权限范围；租约缺失、无效、已撤销或过期时返回 `undefined`。不要替换为设备级查询或授予额外权限范围。对于需要设备授权的 Host 访问检查和快照，请将其有效 Peer 传给 `ctx.remoteAccess.decideForPeer()` 或 `snapshotForPeer()`，不要使用仅提供 principal 的版本。参见[连接契约](../../../../packages/client/connection/src/rpc.ts)。
3. 在隔离的测试 Host 上准备一个受控的待处理审批，并将 `OCEAN_HOST_URL` 和 `TEST_SESSION_ID` 设为该 Host 的 HTTPS 地址和 Session ID。将 `OCEAN_DEVICE_TOKEN` 设为只读设备令牌，不要打印令牌，然后列出该审批：

   ```sh
   ocean connect --url "$OCEAN_HOST_URL" --token-env OCEAN_DEVICE_TOKEN approvals "$TEST_SESSION_ID"
   ```

   将 `TEST_APPROVAL_ID` 设为所列测试审批的 ID。以下答复会改变状态；只对受控的测试审批使用，并确认只读设备被拒绝：

   ```sh
   ocean connect --url "$OCEAN_HOST_URL" --token-env OCEAN_DEVICE_TOKEN approve "$TEST_SESSION_ID" "$TEST_APPROVAL_ID" deny
   ```

   将 `OCEAN_DEVICE_TOKEN` 设为替代设备的令牌，验证同时具有两个权限范围时相同的列出和答复操作。如果先前答复已结束请求，请准备另一个受控的待处理审批并使用其新 ID。`accepted: false` 表示该 Session 的请求已不再待处理，并不表示答复成功。撤销旧设备前，请检查其他所需操作。
