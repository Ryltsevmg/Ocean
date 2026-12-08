---
kind: upgrade-guide
description: "Program middleware must await delegated work and cannot rely on signal reference equality."
---

# Await delegated program middleware

English | [中文](guide.zh.md)

## Change

A listener could previously save `next` from a `run_code` call and start more work after the caller received a result. The executor now rejects late delegation. If a program listener starts `next()` but returns or throws before it finishes, the executor requests cancellation and waits for the started delegate. A delegate that never finishes can keep the program pending. This applies to programs registered with `createRunCodeTool` under any name and to their nested tools. Ordinary native calls are unchanged.

Protected tool middleware receives the same execution object throughout the call, but `exec.signal` may combine several signals. It need not be reference-equal to the caller's signal or a signal assigned by a wrapper. Cancellation does not undo work already performed.

A nested call whose mandatory start or result record fails can no longer leave its program reporting success. Middleware, including a policy that normally returns empty or private feedback, cannot suppress the fixed `PTC_DISPATCH_LOG_FAILED` warning. No program output or policy feedback accompanies it. Check the affected state before retrying; cancellation does not establish which effects occurred.

## Migration

1. In `tools/pre-execute`, `tools/execute`, `tools/post-execute`, and `tools/ptc-dispatch-log` listeners, return `next()` or await it before returning a replacement. To veto delegation, return your decision without saving or invoking `next`.
2. Use the execution object, not its signal, to key per-call state. Observe `exec.signal` for cancellation and include cleanup in the returned promise.
3. Test both `run_code` and any registered program tool you wrap. Cancel while a nested call is running and check that its cleanup finishes before the program result arrives.
