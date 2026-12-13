---
description: "Web GUI 的浏览器与 Host 之间的协议层：Remote RPC、带重连的事件流投递、精确 Fetch 路由、/api HTTP 桥与浏览器信任栅栏。"
kind: "package-reference"
---

# @ocean/ocean-client-connection

[English](README.md) | 中文

## 概述

本包承载浏览器到 Host 的 Remote 调用、精确 Fetch 响应与 connection generation。Client 插件挂载 `ctx.connection`，其中包含当前页面的 loopback 状态、通用 RPC、当前 generation 及其 Host 信息、可观察的恢复状态、立即重连命令，以及单一 generation source 的注册点。source 报告 ready 后 generation 才可见；source 结束、失败、被撤回或显式 stop 都会清空它，再由 `ConnectionController` 执行重试策略。

## 目录

- [使用本包](#use-this-package)
- [浏览器认证与请求信任](#browser-authentication-and-request-trust)
- [Connection generation](#connection-generation)
- [模型体验](#model-experience)
- [已知限制与暂缓事项](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

Host 与 Client 共享的消费方从 `./protocol` 导入线路常量、品牌标识和 socket 接口；该入口不加载任何插件实现或 Node 设备客户端。

仅用于 Node 的 `./device` 入口负责本地 DNS-SD。一次查询最多接受 16 个直连子网上的私有 IPv4 端点。SRV 端口须在允许范围内，A 记录须匹配发送方。发现报文不包含设备凭据或 Host 身份。配对前客户端必须验证 TLS 证书并探测 Host 身份。

`./client` 导入在 Node 中选择独立的 `lib/client.node.js` ESM bundle，在浏览器中选择 `lib/client.browser.js` loader factory。Web Host 仍以逻辑 URL `/plugins/.../client.js` 提供浏览器导出。非页面 Cordis 树应导入 Client 入口；独立的包根入口是 Host 入口。

静态桌面页面可以通过 `__OCEAN_TRANSPORT__.streamBaseUrl` 提供其所拥有 Host 的 HTTP origin。Gateway 将该 origin 用于 WebSocket，HTTP 传输仍独立选择。桌面载体负责认证；仅设置 origin 不会授予访问权限。页面还可以设置 `onConnectionLost`，在一次失败尝试之后的第三次连续重试时插件调用它，此后每第十次重试再调用一次，浏览器离线时从不调用；以及 `onRouteChanged`，载体在更改 `streamBaseUrl` 后调用其监听器，监听器随即立即重连，而不是等待下一次重试。载体用这一对钩子把页面迁到同一 Host 的另一个路由。

一元 RPC 请求使用 JSON。Host handler 可以返回已经从 JSON 兼容结果值中分离的字节附件，每个附件标明其相对于结果的路径。Connection 将这些值写为 multipart 部分。JSON `metadata` 部分包含带 `null` 占位值的 RPC 响应信封，以及记录各路径、codec 和部分标识符的附件表。路径使用字符串键与数字数组下标，不保留任何业务字段名。Client 校验信封、`rpcId`、附件表和各部分，再将每个字节值恢复为以 `ArrayBuffer` 为底层缓冲区的视图。没有附件的结果（包括 base64 字符串）与失败仍使用 JSON。逻辑 RPC 载体直接返回解码后的原生值。Connection 不识别二进制字段，也不依赖 Typert；拥有结果协议的 handler 在返回前执行按类型或按运行时值的投影。不支持二进制参数、事件和二进制流式结果。

浏览器通过 HTTP POST 执行 Remote 一元调用；API Gateway 自己拥有 `/api/remote.mux` WebSocket 及其逻辑流。由 shell 持有的组合通过 `connection.rpc.open` 提供等价的 Remote 流（包括流的上行），不打开 WebSocket。浏览器插件读取页面 transport、恢复设置与 location，再委托 `installConnection(ctx, options)`。持有自身载体的组合可以直接调用同一个安装函数；整机客户端测试档就是这一消费者。非页面载体通过 `ClientTransportHooks.createWebSocket` 使用与 HTTP 相同的认证 Cookie，并提供 `streamBaseUrl`；`ConnectionHandle.openWebSocket()` 根据该 base 解析 Mux 路径，再调用所选工厂。每次调用都会创建一个归所属 Context 的服务，因此同一 realm 中的多棵 Client 树可以使用不同载体。Host half 始终提供与载体无关的 RPC 注册表和精确 `GET`/`HEAD`/`POST` 路由注册表。存在 Web 载体时，它还持有唯一 `/api` route、Fetch bridge、浏览器认证与 Host/Origin 校验；由 shell 持有的载体则直接分派共享 Fetch handler。每条精确路由会在 bridge 读取任何字节前声明缓冲或流式请求体处理方式。Typert Gateway 认领生成的 Remote endpoint，功能包注册 Session 日志下载、原始文件上传等非 JSON 响应，未认领的请求返回 404。Loopback hostname 判定只供浏览器侧当前页面状态使用，留在包内。浏览器原始请求体传输由 [`ocean-client-file-upload`](../file-upload/README.zh.md) 提供。

-----

<a id="browser-authentication-and-request-trust"></a>
## 浏览器认证与请求信任

在所有者模式（`allowOwnerLogin: true`）下，每个 Host RPC 方法和 WebSocket 流都要求经过认证的浏览器或 API Peer，不存在按方法区分的 loopback 层。应用根生成一个随机启动令牌。`ocean-web-app` 打印并打开带 `?token=...` 的应用 URL，保留调用方的 authority 与挂载；`frontend-static` 把根路径和 index 请求交给 `ctx.connection.authorizeIndex`，后者只在 `GET /` 接受该令牌，写入绑定 authority 的签名 cookie，再重定向到干净的 `./`，移除令牌并保留请求目录。缺失、过期、畸形或 authority 不匹配的 cookie 会在 RPC 分发前得到 401。静态资源保持公开。HTTP 载体只在根路径交换与 `/connect` 接受 query token，不接受 Authorization header token。

cookie 签名密钥是 `ctx.credentials` 中由 `client-connection/browser-session` 拥有的 grant 记录。本地提供方把它持久化到 `$OCEAN_HOME/.credentials.yaml`；`BrowserAuth` 在 Connection 激活期间加载或创建该记录，并把密钥留在内存中，因此请求认证同步执行。删除或替换该记录会在下一次 Connection 激活时生效。cookie 携带绝对签发与过期区间，`cookieMaxAgeDays` 默认设为 30 天，并在确定性名称与签名 payload 中同时绑定规范化 hostname 和 port。它是 host-only、`Path=/`、`HttpOnly`、`SameSite=Strict`；收到该 index 请求的监听器提供 TLS 时才带上 `Secure`，且只由该监听器自身的协议决定，`publicUrl` 声明与转发头都不参与判断。

HTTPS cookie 名称与签名 audience 包含 `https:` scheme，因此即使 hostname 和 port 相同，HTTP cookie 也无法通过 TLS 监听器的认证。默认端口按监听器的 scheme 归一化。既有 HTTP cookie audience 保持不变。

认证之前，每个请求都经过 `src/api-request-trust.ts`。其 `Host` 必须是 loopback、等于监听器的绑定 IP 字面量（端口不限），或与 `trustedHosts` 条目匹配：带端口的 `host:port` 精确匹配，不带端口的条目匹配任意端口。Host 与配置条目按监听器的 scheme 做 WHATWG 默认端口归一化，不采信转发 header 或 `Origin`。附带的 HTTP(S) `Origin` 必须指向同一 authority；此时按 Origin 的 scheme 解析 Host，以支持 HTTPS 代理转发到 HTTP 上游；`sec-fetch-site: cross-site` 一律拒绝。畸形配置 authority 会让插件加载失败。`allowsRemoteAuthorities` 报告 `trustedHosts` 是否允许非 loopback authority；接受绑定 IP 不会改变该列表。这些检查防御 DNS rebinding 与跨站浏览器请求，绝不建立身份。Host/Origin 校验失败返回 403；Host 可信但未认证的请求返回 401。`ocean web --host 0.0.0.0` 不受支持。

每个请求都代表一个 Peer：`principal` 指明调用方，`interactions` 决定能否参与转发事件，`signal` 在 scope 结束时中止。`ctx.connection.browserPeer` 由通过认证的浏览器连接共享，principal 为 owner，默认 `interactions: 'answer'`。`ctx.connection.admit(request)` 检查信任与浏览器或 API 认证，返回凭据对应的存活 Peer 或拒绝状态；`/api` 路由和 Gateway WebSocket 升级使用 `admitTransport()` 解析所有者或设备认证，处理器接收本次调用的 Peer。`ctx.connection.createPeer({ principal, interactions? })` 创建独立进程内 Peer，由读取该服务的 Context 或其自身的 `dispose()` 释放；省略 interactions 时默认 `answer`。导出的 `Peer` 类接受相同参数。`fetch(request, peer)` 和 HTTP bridge 必须显式接收 Peer；除非 exact route 显式启用设备访问，否则对非 owner Peer 返回 403。其他 principal 的方法级访问归 [`ocean-api-remote-access`](../../api/remote-access/README.zh.md)。

仅供 API 使用的 `GET /connect?token=...&interactions=answer|none` 立即创建 principal 为 owner 的 Peer，返回 302、Mux 目标地址与签名 API Cookie。API 连接默认 `none`，非法或重复声明返回 400。HTTP 可先于 WebSocket 建立。一条 API socket 负责清理：重复关联返回 409，关闭时移除其 Peer，之后使用该 Cookie 的 HTTP 被拒绝。已受理 unary 调用保留请求级取消，但 Peer 释放后 `invocation.peer.ctx` 不再接受新的 effect 注册。API 调用方将 Cookie 与浏览器存储分开；两者使用相同的 authority 专属 Cookie 名称。

通过认证的共享 HTTP 请求在传输请求体之前经过 `connection/request` waterfall。监听器可以拒绝新请求，或等待 `next()` 直到响应完成；释放所属 fiber 会移除准入行为。Desktop 使用此扩展点，在已批准的安装期间锁住新的 API 工作，而不取消已接纳的工作。客户端断开会中止处理函数的信号；桥接器停止写入 socket，并排空剩余响应块。WebSocket 流仍由 API Gateway 负责。

### 设备凭据存储

Host 侧设备令牌存储使用带版本的凭据记录，保存 SHA-256 校验值、设备标签和撤销状态。签发操作在提交校验值后返回随机生成的持有者秘密。验证读取凭据提供方的快照；本地修改立即发布，外部写入在提供方同步后可见。设备模式使用这些记录进行登录和传输准入；所有者模式保留浏览器和 API Peer 认证。

设备登录使用独立的不透明凭据，其校验值与登录来源和到期时间一同保存。交换操作限制每台设备的有效登录数量。撤销会清除已保存的登录凭据，使后续请求无法使用它们。

设置 `allowOwnerLogin: false` 后，HTTP 和 WebSocket 会拒绝旧版启动令牌交换和所有者 Cookie。就绪 URL 不再携带启动令牌。默认设置保留本地 Web 登录。 启用所有者登录并设置远程 HTTPS `deviceProxyUrl` 后，Desktop 仅允许在回环地址上以所有者身份访问，代理地址要求设备凭据。此配置不允许额外的受信任所有者地址。

在设备模式下，POST `/connect` 用 Authorization 持有者令牌换取仅限当前主机且带 Secure、HttpOnly 和 SameSite=Strict 的登录 Cookie。该路由接受原生 TLS，或明确配置了 HTTPS 来源且后端使用环回地址的代理。代理必须保留 Host，并且该 authority 必须通过信任检查。转发的协议头不会启用登录。

HTTP RPC 和 WebSocket 升级在准入时验证登录 Cookie，并为每个传输分配临时 Peer。释放一个 Peer 不会结束登录或释放其他 Peer。设备 Peer 使用独立的 principal，需由 Gateway 显式授权。共享 HTTP 通道与注册通道使用同一个准入所有者；登录失效时销毁设备响应，并在处理器清理完成后释放租约。

在 Host 的 Connection 条目中设置 `deviceSessionLifetimeSeconds`，可将新签发设备登录的有效期设为 1 至 31,536,000 秒。未设置时，设备登录沿用 `cookieMaxAgeDays`。现有登录保留原有到期时间。

设备传输租约在登录到期时结束。持久注册表的变更通知会触发对活动租约的重新验证。登录失效或凭据读取失败时，Peer 会结束，其 HTTP 响应或 WebSocket 会关闭。凭据提供方的通知是异步的，不确认清理已完成。

注册表列表仅包含设备标识、标签、撤销状态以及授予设备的权限范围。在权限范围出现之前创建的设备没有权限列表，因此持有全部权限，这与早期版本对所有设备的允许一致。权限只能收窄：设备获得其权限范围的并集，绝不会更多，因此扩大设备权限意味着创建另一个设备并撤销旧的。轮换令牌会保留设备标识，并在同一次持久写入中清除之前的登录。已撤销设备无法轮换令牌。

Host 管理方法从撤销或轮换开始时拒绝受影响设备的答复和新传输，并在持久操作后等待其 Peer 释放。释放失败时操作会报错，已提交的注册表更改仍然有效。管理员可检查设备状态或再次轮换以取得新的令牌。

在设备模式下，可通过 `deviceAdminSocket` 在 Unix 上启用本地管理监听器。请使用绝对路径，且其所在目录必须已存在、归服务器用户所有，并禁止组用户和其他用户访问。监听器通过 Unix socket 接收 JSON 格式的创建、配对、设置配对密码、列出、轮换和撤销命令。所有者持有的内核锁将绑定与关闭串行化。崩溃后，如果连接被拒绝且 inode 仍与检查时一致，下一个 Host 可以回收同一用户的 socket。活动监听器、其他类型的文件和符号链接均会保留。关闭期间，监听器先停止接收命令，再等待已接纳操作完成，随后 Connection 服务才释放资源。管理失败分别报告 `durableOutcome` 和 `liveCleanup`，不包含凭据详情。活动管理监听器仅支持 Unix。独立的 `deviceBootstrapOnly` 组合在 Windows 等平台上提供 `ctx.deviceBootstrap.issue()`、`list()` 和 `setPairingPassword()`，不创建网络监听器，也不撤销或轮换活动设备。正在运行的 Host 在凭据监视器同步后看到引导写入；配置为 `watch: false` 的提供方需要重新加载。

设备客户端在 POST `/connect` 上发送 `Ocean-Device-Protocol: 1`。版本缺失或不受支持时，在写入登录记录前返回 409，并在响应头中给出支持的版本。通过验证的设备令牌各自拥有独立的交换预算，由 `maxDeviceExchangesPerWindow` 和 `deviceExchangeWindowMs` 配置。无效令牌不会消耗其他设备的预算，即使客户端共享代理或网络地址。预算耗尽时，端点返回 429 和 `Retry-After`。

登录成功时返回 `Ocean-Device-Host` 和 `Ocean-Device-Epoch`。前者标识凭据主目录，服务器重启后保持不变。后者在每次启动 Host 时改变。携带有效会话 Cookie 向 `/connect` 发送 HEAD 请求，可获取这两个值和支持的协议版本，无需签发新会话。不携带 Cookie 且带有协议头的 HEAD 请求经过相同的 HTTPS 和 Origin 检查后，可在提交凭据前获取 Host 标识。恢复已保存连接时，客户端在发送令牌前比对 Host 标识，并在换取会话的请求中附上预期标识。标识不一致时，Host 返回 HTTP 412，不签发会话。 首次注册信任用户选择的 HTTPS 源及其已验证的 TLS 证书，此时尚无既有 Host 标识可供比较。恢复已保存的连接时，必须在发送令牌前核对固定的标识。

GET `/connect/bootstrap` 返回已登录设备 Peer 对应的 JSON 注入表，响应不可缓存。打包客户端使用该表初始化自己的应用文档。

设备的权限范围决定其活动登录可调用的 Remote 操作：`sessions:read`、`sessions:write`、`files:read`、`files:write`、`terminal:operate` 和 `settings:manage`，它们到操作的映射见[网关](../../api/gateway/README.zh.md)。`create` 和 `pair` 接受 `scopes`（命令行上可重复使用 `--scope`）；不指定时设备持有全部权限。撤销或轮换期间，或者没有活动且未过期的传输 Peer 时，权限查询不返回权限。`devicePeerScopes(peer)` 检查准入的具体 Peer，只返回该租约的权限；未知、已过期或正在关闭的 Peer 没有权限。独立的 `deviceScopes(deviceId)` 查询以设备为单位：同一设备的另一个有效登录可以提供其权限。

`DeviceClient.probe(signal)` 通过 `HEAD /connect` 读取 Host 标识，不发送任何凭据，因此调用方可以在首次登录前固定标识或说明某个地址背后是哪台机器。当回复不是兼容的设备端点时报告 `DEVICE_IDENTITY_INVALID`，对拒绝的分类与登录一致。

管理命令 `pair` 创建一次性配对授权，新设备用它换取自己的设备令牌，因此无需手动输入或复制令牌。授权在设备注册表中只保存哈希，有效期为 `devicePairingTtlSeconds`（默认 600 秒；命令可指定 30 至 3600 秒），只能使用一次。Host 同时最多保留 16 个未过期授权，超出时报告 `DEVICE_PAIRING_CAPACITY`。客户端向 POST `/connect/pair` 发送请求，以授权作为持有者令牌并附带 `Ocean-Device-Protocol: 1`。Host 应用与 `/connect` 相同的 HTTPS 和 Origin 检查，所有授权在每个时间窗口内共用一份尝试预算（`maxDeviceExchangesPerWindow`、`deviceExchangeWindowMs`），然后在一次凭据写入中消耗授权并创建设备。成功时返回 `200`，正文为 `{ id, token }`，并带有 Host 标识头。未知、已过期和已使用的授权都返回 `401`。新令牌随后与其他令牌一样通过 `/connect` 登录，`rotate` 和 `revoke` 对它同样有效。

授权通过两种链接之一到达设备，`@ocean/ocean-client-connection/device` 导出的 `parsePairing` 把任一形式解析为 `PairingLink { address, label?, secret }`：`parsePairingLink` 读取 Desktop 形式 `ocean://pair?host=<https-address>&label=<name>#<grant>`，要求 `host` 和 `label`；`parsePairingUrl` 读取浏览器形式 `https://<host>/<mount>#pair=<grant>`，不携带标签。两种形式都要求 HTTPS 地址不含凭据、查询参数和自身片段；授权为 `<uuid>.<43 个 base64url 字符>`。其他任何文本都返回 `undefined`。Desktop 和 `ocean connect` 接受任一形式；在浏览器中打开浏览器形式链接的设备通过其设备登录页完成配对，该页面归 [`frontend-static`](../../host/frontend-static/README.zh.md)所有。`DeviceClient.pair` 把未知、已过期或已使用的授权报告为 `DEVICE_PAIRING_REJECTED`（401），把没有该路由的 Host 报告为 `DEVICE_PAIRING_UNSUPPORTED`（404 或 405）。

Host 也可以接受可重复使用的配对密码，代替一次性授权。`ocean remote-device password` 通过管理套接字（`{ action: 'password', password }`，`null` 表示清除）或 `ctx.deviceBootstrap.setPairingPassword()` 设置或清除它；密码去除首尾空白后必须为 8 至 256 个字符（规则由 `@ocean/ocean-client-connection/pairing-password` 的 `pairingPassword` 声明），Host 只在 `client-connection/pairing-password` 凭据记录中保存加盐的 scrypt 校验值。设备在同一个 POST `/connect/pair` 上用 `Ocean-Device-Pairing: password` 选择该模式：Authorization 持有者令牌是 UTF-8 密码的 base64url 编码，`Ocean-Device-Label` 以 1 至 128 个可打印 ASCII 字符命名设备，可选的 `Ocean-Device-Host` 与 `/connect` 一样固定 Host 标识。方法、HTTPS 与 Origin、协议版本（409）和 Host 标识（412）检查与授权配对相同；标签、持有者令牌或模式值格式错误时返回 400。密码尝试共用所有调用方的一份预算，即 `deviceExchangeWindowMs` 窗口内的 `maxPairingPasswordAttemptsPerWindow`（默认 5），并且在检查密码之前计数，因此正确密码同样消耗预算；预算耗尽时返回 429 和 `Retry-After`，授权配对的预算不受影响。正确密码得到 `200`、`{ id, token }`、标识头和全部权限；错误密码得到 `401`；未设置密码得到带标识头的 `404`，因此客户端能区分未配置的 Host 和旧版 Host。选择该模式的请求的每个响应都带有 `Ocean-Device-Pairing: password`：不支持密码配对的 Host 会忽略该头，把持有者令牌当作授权读取并回答 `401`，正是这个缺失的头让客户端把该 Host 报告为不支持，而不是把密码报告为错误。凭据存储故障返回 503，不含记录详情。

`DeviceClient.pairWithPassword({ password, label, signal?, expectedHostId? })` 发送该请求并返回与 `pair` 相同的 `PairedDevice`。由于密码可重复使用，知道 Host 标识的客户端（通过 `expectedHostId` 或先前的 `probe`）会先用匿名的 `HEAD /connect` 核对标识，再让密码离开设备，并把它作为 `Ocean-Device-Host` 前置条件发送。它把错误密码报告为 `DEVICE_PAIRING_REJECTED`，把未设置密码报告为 `DEVICE_PAIRING_PASSWORD_UNSET`，把没有标明该模式的 Host 报告为 `DEVICE_PAIRING_UNSUPPORTED`。

设备准入在容量耗尽时返回 503。`maxDeviceTransports` 限制整个 Host 上等待验证的请求与活动 HTTP 或 WebSocket 传输的总数。`maxDeviceTransportsPerDevice` 限制单台设备所有登录中的活动传输数量。租约开始释放时立即失去回答事件的权限，但其容量名额保留至 Peer 清理完成。

根 Context 拥有的 `connectionLaunch` 在插件重载期间保留启动令牌和 `HostEpoch`，并随应用根 Context 释放。`HostId` 标识持久凭据主目录。

Node 客户端从 `@ocean/ocean-client-connection/device` 导入 `DeviceClient`、类型化错误和协议常量；该入口不会加载 Host 插件。客户端可使用 `DeviceClient` 进行 HTTPS 交换、复用内存中的 Cookie、检查 Host 标识并传输一元 RPC。传输层拒绝重定向以及 Host 标识变更。新的启动 epoch 会报告给调用方，由调用方决定如何恢复和重试修改操作。已认证的标识检查或引导请求收到 HTTP 401 时，客户端丢弃被拒绝的 Cookie 并要求重新登录。会话验证返回 HTTP 503 时保留 Cookie。登录容量耗尽时，响应携带 `ocean-device-error: capacity`，客户端抛出代码为 `DEVICE_CAPACITY_EXCEEDED` 的 `DeviceClientError`；无效凭据仍返回 401。其他客户端错误提供稳定的机器代码并保留网络错误原因；取消保留调用方的原因。

携带会话 Cookie 和设备协议头向 `/connect` 发送 DELETE 请求，会删除该登录、释放其活动传输并使 Cookie 过期。响应确认持久失效和活动传输清理均已完成。同一设备的其他登录保持有效。命令行客户端在退出前尝试注销。

`DeviceClient.openSocket()` 在已配置的 Host 下解析安全 socket 路由，并将登录凭据传给调用方的 socket 工厂。该工厂必须启用 TLS 验证并禁用重定向。

设备登录后的浏览器页面在建立每一代事件连接前检查登录状态。收到 HTTP 401 时，客户端停止重连并在当前挂载路径重新加载页面，显示 Host 登录表单。临时网络或服务故障继续遵循常规重连策略。

<a id="connection-generation"></a>
## Connection generation

未显式指定时，`installConnection` 将页面的 `interactions` 解析为 `answer`，非页面调用方解析为 `none`。只有回答型 Client 把内部 `$events` 逻辑流注册为唯一 generation source，与有无 `$on` 订阅无关。Host 在 API Remotes source factory 同步挂好所有增量 listener 后，先发送唯一 `{ type: 'ready', clientId, host: { home } }` 项，再发送事件。`ConnectionController` 仅在收到该 ready 项后发布 generation 并调用 `onConnected`，因此 baseline 不会跑在增量 listener 前面。

`$events` 结束、Remote 流报错、收到非 ready 首项或畸形事件项，都会使当前 generation 失效。默认情况下，挂起的握手在 3 秒后记录 Host 响应缓慢告警，在 15 秒后记录就绪超时并中止，包含等待物理 socket 的时间。取消后，source 必须停止投递、释放资源并结束，替换 source 才能启动；已取消 source 迟到的 ready 不能发布 generation。浏览器报告网络可用时，Controller 发布 `connecting`，并在 500ms、1s、2s、4s、8s 与 10s 上限内采用 50%–100% 抖动重试，达到终档后继续尝试直到恢复。每次重试都要求 Gateway 替换一次物理 WebSocket，再重开 `$events`。

`ctx.connection.reconnect()` 会中断活动工作、重置序列，并立即开始 retry 1。浏览器 `offline` 会中断活动工作、发布 `disconnected` 并暂停自动尝试；下一次 `online` 转换会重置序列并从 500ms 档开始。只有 ready 项会发布 `connected`。Gateway mux 不拥有独立重试调度。

可通过 Host Connection 行的 `config.recovery` 覆盖重试上限、增长因子或握手告警与取消时间；[配置目录](../../../docs/config-catalog.zh.md#oceanocean-client-connection)列出接受的字段。Host 校验这些值，并将其注入所提供的每个页面。Client 在提供 Connection 前校验启动数据，并在 Gateway 启动循环时采用这些默认值；显式传给 `start()` 的时序覆盖优先。增长因子必须是至少为一的有限数。若就绪、失败、取消或硬期限先于告警发生，该告警会被取消。修改 Host 恢复配置后需重新加载页面。


<a id="model-experience"></a>
## 模型体验

无。协议消费层只在浏览器与主机之间搬运已经组合好的消息；这里没有任何内容进入模型请求。

#### KV Cache 影响

无；该包既不组装也不发送提供方请求。

## 已知限制与暂缓事项

<a id="known-limitations-and-deferred-work"></a>

- **缓冲型 `/api` 路由会把每个请求体保留在内存里**：`maxRequestBodyBytes`（默认 300 MiB，按默认 200 MiB 图片总量上限经 base64 膨胀加信封余量得出）限制普通图片与 RPC 信封。流式路由接收带背压的分块。同一上限也适用于设备上传，包括分块请求体。所有者的流式请求仍由各路由限制。精确路由必须显式启用已认证设备访问。路由实现负责持久化、取消与存储配额。
- **明文 HTTP 监听器会在传输中暴露 bearer cookie**：此类部署无法给浏览器 cookie 加 `Secure`；若把同一 authority 暴露到网络上，会话 cookie 可能泄露；在 Web 载体（[`ocean-host-webserver`](../../host/webserver/README.zh.md)）上配置 TLS 即可让 cookie 带上 `Secure` 并只经 TLS 发送。
- **未使用的 API Peer 可以保留到 Host 退出**：调用方从未建立 WebSocket 时，其轻量记录不受建联期限或空闲回收约束。Cookie 过期仍拒绝新请求。其生命周期 socket 关闭或 Host 重启后，API 调用方必须通过 `/connect` 重新接入。
- **所有者浏览器认证没有服务器端 logout 操作**：清除浏览器 cookie 会结束单个浏览器会话；删除 owner 凭据记录并重启 `ocean` 会撤销全部会话。
- **密码配对授予全部权限，且只校验标签的长度和 ASCII 范围**：通过密码配对的设备持有全部六项权限，与不带 `scopes` 的 `create` 相同；`Ocean-Device-Label` 只检查去除首尾空白后为 1 至 128 个可打印 ASCII 字符，不做其他校验。需要更少权限的设备应改用带指定权限的 `create` 或 `pair` 创建。


<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

无。

</details>
