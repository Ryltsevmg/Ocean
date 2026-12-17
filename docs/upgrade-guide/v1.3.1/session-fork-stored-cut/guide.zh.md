---
kind: upgrade-guide
description: "session.fork 仅在已存储事件处切分，因此冷读生成的 interrupted 结束事件不会被继承，也不能用作 atSeq。"
---

# session.fork 仅在已存储事件处切分

[English](guide.md) | 中文

## 变更

进程在轮次中途停止的 Session，其存储日志结束于未完成的轮次。不恢复它而直接读取时，会在内存中以原因 `interrupted` 的 `turn/end` 关闭该轮次；只有下次以写入方式打开（例如恢复）该 Session 时，该事件才会写入日志。

此前 `session.fork` 把内存中的结束事件当作源的一部分：不带 `atSeq` 的请求会将其选为最近完成的轮次，子会话因此继承了中断的轮次和该结束事件；`atSeq` 指向该结束事件的请求也会成功。

现在 fork 切分仅使用已存储事件。对于最后一轮崩溃且此后未以写入方式打开过的已存储 Session：

- 不带 `atSeq` 的请求在最后一个已存储的完成轮次处 fork，子会话省略崩溃的轮次；若崩溃轮次是唯一轮次，请求以 `session/fork-unavailable` 失败。
- `atSeq` 指向内存结束事件的请求以 `session/fork-unavailable` 失败。
- `atSeq` 指向崩溃轮次内已存储事件的请求仍会成功；子会话以原因 `forked` 关闭该轮次。

活跃 Session、所有轮次均已结束的 Session，以及已恢复过的崩溃 Session 不受影响。Session 格式不变。

## 迁移

1. 若要在 fork 时保留崩溃 Session 的最后一轮，请先恢复它（例如在 Web 或桌面端打开或向它发送提示词），再调用 `session.fork`；恢复会把 `interrupted` 结束事件写入存储。
2. 若不恢复，请将最后一个已存储事件的 `seq` 作为 `atSeq` 传入；子会话会继承未完成轮次并以 `forked` 关闭它。
3. 对于没有已存储完成轮次的 Session，处理 `session.fork` 返回的 `session/fork-unavailable`。
4. 通过读取子会话确认结果：显式切分时其 `inheritedEventCount` 等于 `atSeq + 1`，且继承事件中不存在源未存储的 `interrupted` 原因 `turn/end`。
