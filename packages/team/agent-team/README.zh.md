---
description: "在开启 Team 的 Session 中通过持久化共享任务板协调 subagent。"
kind: "package-reference"
---

# @ocean/ocean-agent-team

[English](README.md) | 中文

## 概述

`ocean-agent-team` 为现有 subagent（子智能体）树添加持久化共享任务板。成员使用标准 subagent 工具发现和联系彼此。Team 提供比较并交换的任务归属更新。挂载 `ocean-tool-agent-team` 可提供任务工具。除非分配了独立工作树，否则成员共享同一检出目录。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

目标期间启动、完成或评审的任务及其依赖项均须检查。未启动的队列项单独保留。每项结果都需要当前版本的独立评审和验收。多个独立结果需要一项依赖所有结果且通过评审的综合检查。输入重新完成或目标文字更改后，必须重新检查。协调员和评审人负责判断快照中的证据。主机在目标完成时保留最近一份已评审的团队目标报告。报告记录原始和最终要求、已验收版本、证据、可用的提交标识、评审及协调员说明。客户端投影只携带报告的完成序号。重新打开任务会保留报告。当前版本被退回后，如果任务修订号未变且去掉首尾空白后的快照相同，再次提交会返回 `TEAM_DRAFT_NO_PROGRESS`，不会推进草稿版本。

新 Session（包括普通分叉）默认关闭 Team 模式。参见[会话模式升级指南](../../../docs/upgrade-guide/v0.2.1-rc.2/session-team-mode/guide.zh.md)。在根 Session 的模型与推理等级菜单中打开**启用智能体团队协作**。关闭开关后，整棵树的后续步骤不再显示 Team 工具和提示词，同时保留任务与子代理。选择重启后仍有效；没有保存选择的历史任务板保持开启。

设置 `defaultEnabled: true` 可在首次模型步骤之前启用新根 Session，包括普通分叉。初始化将选择保存为 `team/mode`；保存失败会拒绝 Agent 创建。已有选择优先，恢复 Session 时始终不应用默认值，包括从未保存选择的会话。后代使用其存活根节点的模式。[SDK 配置指南](../../../docs/user/guide/python-sdk.zh.md#enable-team-mode)提供可直接使用的 patch；标准 bundle 保持此选项关闭。

模式切换无需等待排队中的任务修改即可生效。每项修改在开始时检查当前模式：已经进入执行的操作继续完成，仍在排队的操作若开始时 Team 仍关闭则被拒绝。重新开启允许后续操作继续。保存失败时，已经追加的选择仍然有效；重试同一选择会再次保存，不重复记录模式。

只有根能通过 `setPaused`（或 `team_pause` 工具）暂停 Team：必需的 `team/pause` 事实携带不超过 16384 字符的可选意图备注，在看板关闭时依然保持，重启后继续存在；重新启用看板不会清除它，恢复需要显式以 `paused: false` 调用。暂停时，共享准入检查拒绝新的本地和外部子代理，包括普通 spawn 和子代理 fork。运行中的子代理、看板读取与普通任务修改继续进行；替换写入者、启动 owner 和重新打开写入者任务会以 `TEAM_PAUSED` 拒绝。重复写入已存值只做 flush，不产生重复记录；持久化未确认的保存报告 `TEAM_PAUSE_PERSISTENCE_UNCONFIRMED`，而暂停此时已经生效。普通 fork 无论父级是否暂停都以未暂停状态启动。 主对话所有者可调用 `stopTeam` 中断当前轮次、暂停活动目标并停止受管子代理。必需的 `team/stop` 请求阻止新分配和子代理输入。确认停止后，用户才可通过 `setPaused` 手动恢复。目标仍暂停，任务归属不变。

当 subagent 需要持久化共享任务归属和依赖关系时，添加此包。与 `@ocean/ocean-tool-agent-team` 一起挂载可提供模型工具。

### 何时选择

委派 agent 需要划分和跟踪共享工作时选择此包。无需共享任务板时，普通 subagent 已足够。Team 不创建隔离工作目录、不跨进程协调，也不自动释放任务所有者。

### 最小工作配置

<a id="smallest-working-setup"></a>

在已经提供 continuable subagent、其消息工具和持久会话存储的组合（例如基于 `@ocean/ocean-base` 的 profile）中挂载两个 Team 包：

```yaml
# smallest Team addition over a composition with continuable subagents
- name: '@ocean/ocean-agent-team'
- name: '@ocean/ocean-tool-agent-team'
```

例如，让模型启动子代理审查差异，并在任务板上跟踪工作。配置字段均为可选项，在启动时校验：

| 字段 | 默认值 | 含义 |
|---|---|---|
| `maxTasks` | `256` | 任务板上最多的未删除任务数 |
| `defaultEnabled` | `false` | 为没有已有选择的新根会话保存 Team 模式开启状态 |

生成的[配置目录](../../../docs/config-catalog.zh.md#oceanocean-agent-team)是每个受支持字段及其 JSDoc 的穷尽式真源。设置 `maxMembers`、`maxMessageBytes` 或 `disposalTimeoutMs` 的配置行不会激活，ocean 会在启动警告中指出该键；[升级指南](../../../docs/upgrade-guide/v0.2.1-rc.2/agent-team-subagents/guide.zh.md)列出替代方式。

### Teammate

让 Lead 使用工作 `description` 启动子代理：`subagent` 从全新上下文开始，`subagent_fork` 继承已完成轮次。返回的名称（例如 `reviewer`）用于寻址队友；传入 `name` 可选择名称。名称在同一创建者的子级之间唯一，描述可以重复。

每个根 agent 及其后代组成一个 Team。任务可分配给根 agent 或 subagent 运行时发现的任意深度的可继续执行后代。历史名册记录仍可读取，但不授予分配权限。

所有者可以调用 `getRecovery`，对照当前代理、作业记录及写入者工作树检查任务分配。无法匹配的作业、未经核实的工作树和待确认的 GitHub 操作需要检查。作业结算不能单独证明进程已退出。报告不会恢复执行或连接 GitHub。恢复检查包含被忽略的文件。进行中的 Git 操作、工作树锁和隐藏的索引条目需要手动核实。主会话所有者可以通过 `getTaskHistory` 读取单个任务的历史。结果排除继承事件和其他任务板。写入检查点确认已保存观察到的日志前缀。发布、合并、停止或提交请求的保存不代表操作成功。

Lead 的 `getUsage` 通过 Session 查询读取运行中和已保存的后代，无需恢复运行。每次已结算的助手请求（含重试）和每条标有 `llmStreamCall` 的压缩摘要各计一次。模板摘要和被替换内容的估算令牌数不计入消耗。读取时消失的成员显示为不可用。分叉排除继承的历史。`knownTokens` 只累计准确的总数，`unknownRequests` 统计缺少准确总数的尝试。成员不可用、历史中断或回合尚未结束也会使汇总标记为不完整。实际经过时间包含回合间隔。活跃时间累加各成员的回合时长，并行时可能超过实际经过时间。各成员分别读取。 总数超出安全整数范围时返回 `TEAM_USAGE_OVERFLOW`。 可选的 `agent-team/budget` 事件向当前根代理的管理器查询实时限额与停止阶段。该快照独立于历史计数，不参与求和。普通会话不返回此字段。

### teammate 之间的消息

成员通过标准 `list_agents` 发现整棵树，并通过 `send_message` 按名称联系另一成员。subagent 运行时负责路由、发送方归属和冷恢复。

### 转发用户消息

从 `@ocean/ocean-agent-team/types` 导入 `TeamOperationId` 构造函数。

浏览器通过 `agentTeams/sendUserMessage` 把用户消息发给一名 teammate：仅限根的端点先在 Lead 日志记录必需的 `team/user-intent` 事实，经严格写入检查点确认后，才把文本作为该成员自己的用户输入投递出去，并携带宿主铸造的操作 id。重试时先确认活动 Lead 上未确认的检查点。恢复日志中的意图已持久化。同一操作的重复——在持久性结果未知或投递被拒之后——以成员已产生的消息作答，而不产生第二个副本；更改成员或文本会报告 `TEAM_OPERATION_MISMATCH`。Lead 在自己的下一步把尚未物化的 intent 重建为归属新 `team-user-intent` 来源的通知，因此重启后协调者仍能看到转发的文本，且无需第二份持久拷贝。空闲的 Lead 不会被唤醒：重建出现在它的下一个轮次。

### 共享任务板

Lead 可通过 `startTask` 启动新的本地负责人。任务须处于待处理状态、尚未指派、修订号匹配，且所有依赖均已完成。服务在启动期间预留任务，并在首次投递前通过严格检查点确认新负责人。确认失败时，指派仍然可见，但不会投递提示。重启或响应丢失后，再次启动会通过子代理目录核对已记录的负责人。干预前请检查该会话。投递状态未知时不会自动替换负责人。

任何成员都可以添加任务，包含标题、详情、对其他任务的可选依赖，以及可选的文件触及提示。只有其全部依赖完成后，任务才可 claim。

成员可认领任务开始工作、完成任务、释放任务或重新打开任务。根 agent 可将任务重新分配给自身或任意可达的可继续执行后代。其他成员自行认领任务。所有变更均采用比较并交换，过期更新无法覆盖较新的工作。

当两个 in-progress 任务计划触及重叠路径时，文件提示会产生警告——它们绝不阻止任何操作。已删除任务保留在历史中，但从活动列表中消失。

### 发布计划

Lead 通过 `publishPlan` 以单个 `team/plan` 事件发布一项用户请求的完整计划。请求文本必须在 NFC 与空白归一化后匹配 Lead Session 中的一条人类消息；主机解析该消息并记录其 id，因此同一消息的重复会返回首个计划且不追加任何内容，重启后亦然。新消息与某个未完成计划的文本相同时报告 `TEAM_PLAN_REPEAT_REQUIRES_CHOICE`，直到请求指明 `repeat: 'existing'` 或 `repeat: 'new'`。主机要求目标、验收标准以及至少一个带有目标和验收标准的步骤；在追加前拒绝重复的步骤键、未知的步骤依赖和任何依赖环，并按 `maxTasks` 限制计划规模，因此被拒绝的计划不创建任何任务。计划任务是普通的共享任务，其视图携带 `planId`；客户端投影列出每个计划及其任务和已完成数量。

### 结果草稿

当前任务 owner 通过 `team_draft_submit` 提交输入、结果与证据的不可变快照；快照绑定确切的 task 与 draft 修订号，且不超过 16384 个字符。独立评审要求由 Lead 以外的成员提交草稿。只有 Lead 通过 `team_draft_assign_reviewer` 指派独立评审人，且只有该评审人通过 `team_draft_review` 记录初步评审，并可列出未解决的阻塞发现。任务输入或指派变更都会使先前评审失效；Lead 需要为新组合重新指派——可以是同一名成员。只有 Lead 通过 `team_draft_accept` 记录版本决定：`accept` 要求评审不携带未解决的阻塞发现，`rework` 在任何发现下都可用，即使指派未变，后续评审也会取代之前的决定。指定评审人后，完成任务需要当前版本已获验收且没有阻塞问题。完成任务保留已验收的结果。再次提交前需重新打开并认领任务。决定从不完成任务，也不执行外部动作。`team_draft_get` 报告当前事实与失效标记，从不报告已确认的链条：每条变更响应只通过严格 writer checkpoint 确认自身事件。

### 等待与中断

标准 `wait_agent` 工具等待当前调用者的下一步收件箱，无需 Team 模式即可使用；参见 [subagent 控制工具](../../subagent/tool-subagent-control/README.zh.md#wait_agent)。任务变化和 Team 模式切换不会结束等待、添加收件箱输入或启动空闲 Agent。需要 Agent 处理更新时使用 `send_message`。

当 [subagent 控制插件](../../subagent/tool-subagent-control/README.zh.md#use-this-package)启用 `config.interrupt` 时，祖先可通过 `interrupt_agent` 停止后代的当前轮次。内置配置默认关闭此工具。中断保留尚未认领的排队消息，也不改变任务归属。

### 成功与失败的表现

成功时返回已提交的任务修订。未知所有者、未就绪任务、过期修订、未授权修改和任务数量耗尽会报告类型化错误。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

本节解释服务背后的设计决策并指出实现它们的代码位置；可观察行为已在[使用本包](#use-this-package)中完整说明。

### 设计理念

本服务建立在四项承诺之上：

- **一棵树、一套身份。** subagent 运行时解析根并发现后代；Team 不维护第二套成员权限来源。
- **持久日志、派生状态。** Lead 日志拥有任务和子级目录事实；每个目标 Agent 拥有已接受的消息。
- **显式权限。** 每个服务方法都接收确切的 live 调用方 `Agent`；任务 owner 或 Lead 可以变更任务，只有 Lead 可以 reassign。
- **超出上限时明确失败。** `maxTasks` 是经过校验的部署值，耗尽时报告类型化错误，而不是复用 id。

任务提交与 Agent 输入等待是分开的。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 插件入口、配置校验和任务服务注册 |
| [`src/task-board.ts`](src/task-board.ts) | 任务 CAS 命令、DAG 校验与派生视图 |
| [`src/draft-board.ts`](src/draft-board.ts) | 结果草稿命令：owner 提交、Lead 指派、初步评审与 Lead 版本决定 |
| [`src/journal.ts`](src/journal.ts) | 串行化的 Lead 日志事务与提交通知 |
| [`src/projection.ts`](src/projection.ts) | 回放保存的模式与任务记录，发布 `agentTeam` 客户端视图 |
| [`src/task-view.ts`](src/task-view.ts) | 任务板与客户端视图共用的纯任务就绪性和写入重叠推导 |

### Team 身份与成员关系

subagent 服务通过 `subagents.rootOf()` 解析当前在线调用者的根。中间创建者可以离线。普通 Session fork 会成为一棵新树的根。Team 使用该根 Session 作为任务板所有者，不另设成员对象。

### 任务受让者

重新分配通过与 `list_agents` 相同的发现机制解析根或可继续执行后代。历史 `team/member` 记录保留在 Session 日志中，不能授权分配。

### 消息与历史 mailbox

成员通信、Steer 投递、冷恢复和发送方包装属于 subagent 运行时。历史 `team/message/queued`、`team/message/delivered` 记录和 `team-message` 来源仍可解码，但绝不再投递或确认。

### 共享任务板

写入任务启动时须指定写入范围，执行主机必须确认沙箱完全生效且工作目录与临时写入目录分离。主机通过 `ctx.git.addWorktree` 以已提交的 HEAD 为基准创建 `codex/team-…` 分支，并在主仓库的 `.git` 目录内创建关联工作副本。父目录中的修改保持原样。`team/worktree` 事件记录仓库、基准提交和当前提交、分支、路径、任务修订号、负责人和已有拉取请求。首次投递前的指派检查点覆盖两个事件。子代理的 workspace-write 写入权限仅覆盖该工作副本和平台临时目录。结果未确认时保留分支和文件供检查。`gitTimeoutMs` 默认值为 120000，`gitGraceMs` 默认为 3000。

显式更换写入者时，主机会在请求停止前以及写入者及其子代理停止后分别记录 `team/handoff`。未经确认不得复用。主机核对原分支、HEAD、索引锁和工作树路径，不重置文件。一次任务修订同时移交所有权并使审查工作树失效。重启后已退出的会话仍不可用。 用户可以在暂停分配期间对进行中的任务调用 `stopWriter`。主机撤销权限前核对修订号，保留任务状态和本地修改，不自动启动下一位写入者。 根会话所有者每个任务同时只能调用一次 `launchSpecialist`。主机在路由前后核对任务修订号、提交、草稿和指派。首次投递前，新审核人会绑定写入者的当前草稿。响应丢失时请刷新看板。

重新打开已完成的写入任务时，保留原作者、分支、工作副本和写入范围。任务恢复进行中状态，必须重新评审并验收。暂停期间无法重新打开此类任务。受管写入任务在 Git 启动前预留路径。同一看板上的其他指定写入范围的任务只有在使用独立的受管工作副本且路径不重叠时才能并行运行。路径比较忽略大小写，嵌套路径视为重叠。 任务完成或删除后，消息无法唤醒写入者及其后代。重新打开任务后，原写入者可以再次接收输入。 已关闭任务的写入者及其后代无法发起本地或外部指派。

主机在 sandbox scope 下通过 `ctx.git.commitScratch`，仅将任务写入范围内明确指定的普通文件和已跟踪的删除项提交到本地。seam 使用临时索引并禁用钩子，并拒绝可执行过滤器、符号链接、空变更以及已锁定或有暂存变更的写入索引。日志先记录候选提交的 SHA，Git 再从预期 SHA 推进写入分支。更新分支和同步索引是两个独立操作。若无法确认结果，请先对照记录的 SHA 检查分支和索引，再重试。 仅所有者可以请求 `agentTeams/reconcileCommit`。分支指向候选 SHA、唯一父提交与原 HEAD 一致且索引匹配该提交时，主机会记录确认结果。核对不会移动引用或暂存文件。

拉取请求使用本地用户已登录的 GitHub CLI 配置访问 github.com。请指定所有者、仓库和目标分支。主机会核对源仓库、目标仓库及对应分支，拒绝草稿和多个匹配项，并检查写入者的确切提交。至少存在一项检查或提交状态且所有结果均成功时，CI 才能通过。缺失、不完整或过期的结果都会阻止合并。主机会再次检查拉取请求，并在合并请求中携带已批准的源提交 SHA。若响应丢失，请先刷新已记录的拉取请求，再执行其他操作。

所有者在主会话中分别确认发布和合并。每次远程写入前，主机都会在 `team/pull` 中记录操作意图。重新打开会话时会恢复待确认的操作，不会重复执行。请在受保护的目标分支上配置必需的检查，以便在合并时强制执行 CI。合并不代表授权部署。

Lead 使用 `startReview` 启动只读的评审或测试子代理。每次运行都在写入者已记录的完整提交上创建独立的分离式工作副本。主机在创建前后核对源工作副本、分支和提交。版本不匹配时停止投递。未提交的文件留在原工作副本中。评审人不会认领写入者的任务。 首次发送提示前，Lead 在 `team/review-checkout` 中记录评审会话、任务和 SHA。指派评审、评审、验收和完成任务均要求该绑定与写入者已确认提交对应的新草稿。未确认提交会阻止这些操作。后续提交须重新评审。

任务是完整的版本化快照。修改必须携带 `expectedRevision`；过期更新报告 `TEAM_TASK_STALE_REVISION`。数字形式的 `task-<n>` id 保持在安全整数范围内。删除的任务保留为重放墓碑，但不占用 `maxTasks`，也不出现在 `listTasks()` 中。规范化的工作区相对 `writeScopes` 会警告进行中工作的重叠，而不阻止认领或授权写入。 所有者通过 `enqueueTask` 提交目标和验收标准。使用相同操作标识与原始输入重试时，重启后也会返回最新修订。只有待处理任务的当前修订可以修改优先级。待处理任务按高、普通、低排列，同级按创建顺序排列。依赖关系和执行中的分配不变。

### 持久性模型

Team 在激活前要求 `sessionPersistence` 可用。`Service.init` 等待 `agentTeam` 投影注册完成后才发布服务就绪状态。日志持有返回的 handle，通过 `stateOf(session)` 读取任务状态；调用者使用 Team 服务，不另行注册 reader。

任务修改在向当前在线根 Session 追加 `team/task` 前响应取消，随后等待刷盘完成。取消不能撤回已追加的记录。刷盘失败或没有监听器参与时，以 `TEAM_TASK_PERSISTENCE_UNCONFIRMED` 报告任务 id 和修订号：任务已可见，但持久性未知。重试前先读取该任务。任务记录仅保留在日志中。不重写已提交任务或历史载荷代次。`createTaskForTool` 与 `updateTaskForTool` 以相同的权限与修订检查为受保护的任务工具服务；其回执在追加前立即标记，刷盘失败会把确切失败记录到回执上。已关闭或已取消的调用会拒绝标记，因此不会追加修订。

草稿修改向当前在线根 Session 追加一条 `team/draft` fact，并通过严格 writer checkpoint 只确认该事件。回执覆盖单条 fact，从不覆盖整条链条；刷盘或 checkpoint 失败时以 `TEAM_DRAFT_PERSISTENCE_UNCONFIRMED` 报告，且该 fact 已可见，调用者重试前先读取草稿。`submitDraftForTool`、`assignDraftReviewerForTool`、`reviewDraftForTool` 与 `acceptDraftForTool` 在追加前立即标记回执，`getDraft` 从不报告已确认的链条。

投影忽略历史名册与邮箱记录，不校验或保留其载荷。投影保存任务板、草稿事实、模式选择和恢复元数据。第 13 版检查点记录经验证的写入工作副本及最近决定后是否出现新的评审；更早的检查点从未改写的 Session 日志重建，不回填；参见[升级指南](../../../docs/upgrade-guide/v0.2.1-rc.3/team-projection/guide.zh.md)了解此前的投影变更。

### Dispose

卸载服务会注销投影。保留的 handle 仍可读取，并在已获准工作收尾期间按需折叠 Session 事件。Team 不拥有 Agent：队友仍由 subagent 运行时管理，容量、收尾和拆除均由后者负责。

### 浏览器投影

`agentTeam` 投影发布未删除任务视图、最新的 Team 级暂停及其备注，并在最后有效状态旁报告失败。线视图字段派生自已存储的折叠结果；仅暂停变化时不改变检查点版本。历史名册与邮箱记录不会导致任务板投影失败。投影失败后，任务读取和修改均报错，不再追加任务事件。模式选择仍可保存并生效，包括关闭 Team；投影错误持续可见。无效模式载荷保留最后有效选择，并发布投影错误。[子系统参考](../../../docs/subsystems/agent-team.zh.md#web-projection)定义线上的类型。

[Web UI](../../client/ui-agent-team/README.zh.md)展示任务与输入框旁的暂停状态，并通过 Gateway 调用 `remote.agentTeams.setPaused`、`updateTask` 和 `getDraft`；`getDraft` 是读取。普通 subagent 导航负责成员列表；任务所有者标签显示所有者的完整名称，所有者没有名称时显示其 Session id。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

当包级约定不够用时阅读以下页面。它们从共享子系统类型逐步进入工具表面与设计背后的决策。

- [Agent Teams 子系统](../../../docs/subsystems/agent-team.zh.md)——持久 Team 类型与 `ctx.agentTeams` 服务 API。
- [tool-agent-team 包](../tool-agent-team/README.zh.md) — 任务工具和共享任务板策略。
- [Subagent 运行时](../../subagent/subagent/README.zh.md)——teammate 使用的可继续子级、消息、中断与生命周期。
- [升级指南](../../../docs/upgrade-guide/v0.2.1-rc.2/agent-team-subagents/guide.zh.md)——已移除的 Team 工具、服务方法与配置键的替代方式。

-----

<a id="model-experience"></a>
## 模型体验

### 任务视图与错误

#### 模型看到什么

模型通过任务工具结果读取任务视图。host 视图和持久任务记录以 `ownerId`（Session id）标识所有者，并在可选的 `ownerName` 中保留不可变的完整名称。认领与重新分配一起保存两个字段；释放、重新打开和取消分配一起清除两个字段。缺少 `ownerName` 的历史任务显示 `ownerId`；[任务工具](../tool-agent-team/README.zh.md)向模型展示所有者名称。草稿工具结果以同样方式命名作者与评审人，并携带 `confirmed` 与失效标记。过期更新报告当前修订。任务更新不会结束 `wait_agent`；需要成员处理更新时，发送明确消息。

#### Token 影响

每个任务结果增加一个紧凑任务视图。草稿结果增加一条紧凑 fact 记录；大的快照、结论、决定 summary 或阻塞列表可在其单条工具结果中按每段受限文本最多追加 16384 个字符。任务与草稿更新不增加收件箱文本。

#### KV Cache 影响

任务记录保持在模型历史之外。任务结果追加在可复用请求前缀之后。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>


这些限制说明一支团队目前不能做什么、或哪些方面需要特别的运维关注。它们是当前包约束，不是与其他协作机制的对比。

- **全量视图广播** — 每次任务变更向已连接浏览器发送完整的未删除任务板。
- **单进程** — 成员可观察共享文件系统编辑；worktree 分隔写入者的工作副本。此包不提供合并或文件系统锁。
- **write scope 仅作提示**——Bash、formatter、代码生成器与直接外部写入可以绕过文件版本检查；Lead 必须协调 owner 并检查最终 diff。
- **任务更新不会恢复成员** — 需要成员继续工作时发送明确消息。

- **通信限定在一棵树内**——成员不能向无关 Team 发消息；只有祖先能中断后代。
- **成员关系需要在线 Team 根**——中间创建者完成或释放后，成员保留 Team 身份；根缺失时不再属于活动 Team。
- **不会自动释放 owner**——成员不活动、interrupt、进程退出与工作失败都不会释放任务 owner。
- **历史排队消息保持未投递**——没有对应投递记录的 `team/message/queued` 记录仍可在 Lead 日志中读取，但不会有成员收到它们。
- **转发的用户文本仅限文本，且不会唤醒空闲的 Lead**——在存在附件授权决策之前，非文本内容以 typed 错误拒绝；重建等待 Lead 的下一个轮次，对成员的投递不受影响。
- **验收不带来已确认读取或任务完成**——`team_draft_accept` 记录 Lead 的版本决定，但读取从不报告已确认的链条，决定从不完成其任务，也不执行外部动作；被取代的决定只作为历史保留。

- **已发布的计划保持步骤数量不变**——追加工作请使用 `team_task_create`；计划自身的步骤在发布后无法增加。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

本开发备注是维护者的工作上下文，明确不具权威性。

#### 未来方向

尚未决定是否自动释放归属。

</details>
