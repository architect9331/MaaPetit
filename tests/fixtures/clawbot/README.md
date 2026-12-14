# PR07 微信 ClawBot 本人通知协议核对

2026-12-12 初始调研结论。**常规构建禁用直连，专用构建验证结果见文末。** 仅冻结参考版本、样例和保守判定。PR08–10 可继续禁用态模拟。许可、本人单聊证明、地址迁移和后台投递验证全部通过前，不登录、不发信、不开放渠道。

## 证据和范围

| 项目 | 已核实的证据 | MaaPetit 决策及缺口 |
| --- | --- | --- |
| 软件 | 腾讯 [LICENSE][license] 为 MIT，允许使用、修改和分发软件，复制全部或实质部分须保留版权及许可声明 | 这里独立编写样例。未发现该许可授予微信服务、应用身份或品牌使用权 |
| 服务与品牌 | [腾讯微信软件许可及服务协议][terms] 第 8.2.1.6–8、8.2.2 和知识产权条款限制未经授权的第三方自动化，接口开放范围由腾讯决定。采用查阅日在线文本，未核定修订号 | 未取得覆盖独立客户端、分发及后台通知的许可。需腾讯明确适用条款、应用标识和品牌展示范围。暂只作文字引用，禁用官方标志、官方合作表述及冒用插件身份 |
| 参考版本 | 腾讯 2026-11-20 [包元数据][pkg] 为 `3.0.0-beta-1`，以文件为准，合并标题仍写 beta-0。[协议][protocol] 举例的 2.4.8 不适用 | 固定下方链接对应提交。路径未带独立 API 版本号，未找到稳定性承诺。升级需重新比对 |
| 本地影响 | 对比 [v0.2.5-beta.1][baseline] 和上游 [前端][dispatch]、[Rust][rust]，当前分发和测试已使用 `send_external_notifications_v2`、`test_external_notification_v2` | 后续沿用逐渠道结果与截止时间。后台轮询应独立管理，禁止在通知发送时等待扫码或等入站。此次无 IPC、配置、依赖、凭证存储或既有渠道改动。回滚仅移除此目录 |

## 传输与地址

以下均为 [插件请求构造][api] 和 [登录源码][qr] 所见，未证明其他客户端获准使用。

- 公共头为 `iLink-App-Id=bot`、`iLink-App-ClientVersion=196608`（3、0、0 按 16、8、0 位移组合）。插件可选 `SKRouteTag` 和路由查询参数，模拟不设置。GET 仅用公共头。POST 加 `Content-Type: application/json`、`AuthorizationType: ilink_bot_token` 和 `X-WECHAT-UIN`（随机 uint32 十进制文本的 base64，不能证明用户身份）。
- 仅后两项鉴权 POST 加 `Authorization: Bearer $TOKEN` 和顶层 `base_info`。插件的 `channel_version` 来自包版本，`bot_agent` 默认 OpenClaw，用作观测。协议要求其他宿主保留插件三段版本前缀，自身版本放后缀。独立实现能否采用该规则待确认，禁止照搬身份、伪造版本或用路由参数绕过限制。
- 参考起点仅 `https://ilinkai.weixin.qq.com`。当前允许运行的主机集合为空。未来仅接受经平台核实、逐项列出的 HTTPS 源，要求有效证书、443、精确主机名，禁用 HTTP 自动跳转。拒绝用户信息、IP、路径注入、查询、片段、通配后缀及未知地址。分别校验裸 `redirect_host` 与绝对 `baseurl`，不得把二维码图片、CDN、代理或实名站点当 API 源。跨源携带二维码、PIN 或凭证前须另有迁移授权，否则终止并清除临时状态。

## 四项交互矩阵

[exchange.json](exchange.json) 是相互独立的结构样例。路径相对上述参考起点，所有以美元符号开头的值均为合成占位符，`.invalid` 不可用。禁止替换为真实数据或联网回放。

| 操作（公共前缀 `/ilink/bot/`） | 请求 | 响应与本地处理 |
| --- | --- | --- |
| POST `get_bot_qrcode?bot_type=3` | 本人流程只模拟 `local_token_list: []`，协议允许空数组，独立客户端待验。无 Bearer、无 base_info。要求 PIN 时插件可附 `bot_spam_business_data`（UTF-8 JSON 对象 `{"verify_pin":1}` 的 base64） | `qrcode` 用于轮询，`qrcode_img_content` 用于展示，任一缺失停止。禁止扫描或上传其他应用 token。遇代绑、实名票据或无法处理的验证步骤停止，见[实名说明][realname] |
| GET `get_qrcode_status?qrcode=$QR` | 按需仅下一轮追加 `verify_code`，值分别 URL 编码。插件单轮 35 秒 | 按下表处理。禁止记录查询串、响应原文及 PIN。取消、超时达到总截止或换码时废弃旧会话，忽略迟到确认 |
| POST `getupdates` | `get_updates_buf` 首次为空串，以后回传上次有效游标。插件默认 35 秒 | 检查 `ret`、`errcode`、`msgs`、新游标；`longpolling_timeout_ms` 仅作建议。任一错误码为 -14 时插件暂停一小时，非平台配额。失败或结构不全不更新游标和上下文 |
| POST `sendmessage` | 插件默认 15 秒。`msg` 含空 `from_user_id`、经核实的 `to_user_id`、`client_id`、`context_token`、类型和状态均为 2，`item_list` 文本项类型 1 | 参考返回 `ret`、`errmsg`。源码非零检查可放过缺失 ret，采用下方更严格判定。不得将 client_id 当作已验证幂等键 |

### 绑定状态与身份

[states.json](states.json) 的 expected 表示离线解析动作。HTTP 失败、畸形响应和未知状态均不能确认登录。

| 状态 | 处理 |
| --- | --- |
| `wait`、`scaned` | 有界等待。已扫码仍需确认 |
| `need_verifycode`、`confirmed_but_need_verifycode` | 提示本人输入一次，下一轮使用后清除。后者仍不能确认 |
| `verify_code_blocked`、`expired` | 锁定即停，过期由本人重新开始。不得自动猜码或反复刷新绕过限制 |
| `scaned_but_redirect`、`binded_redirect` | 前者为轮询迁移，当前无获准目的地。后者提示已绑定，不发新凭证，不接管旧连接 |
| `confirmed` | 核对 bot_token、ilink_bot_id、baseurl、ilink_user_id。缺失、地址未批准或无法证明本人均停止 |

[协议][protocol] 称 ilink_user_id 为扫码者，[消息类型][types] 将 from_user_id、to_user_id、group_id、message_type 等定义为可选。未找到两个用户 ID 同域且一一对应、扫码者必为本机所有者、或群消息必带非空 group_id 的保证。

[identity.json](identity.json) 单独模拟身份检查，假设绑定元数据已通过，逐条将 message 代入 exchange 的 msgs。非绑定人、错误 Bot、回声、缺字段、有群号一律拒绝。即使 ID 相等、类型为用户且群号为空或缺失，也缺少肯定的私聊证据。不得以首条入站自动认领本人、保存上下文或发送。后续需平台明确会话类型与身份映射，再用授权正反例验证。每个绑定仅一个接收循环，按绑定代次、Bot、本人和会话隔离上下文，换绑清空，缺失或过期停止。

## 发送结果与实测门槛

[delivery.json](delivery.json) 独立假设已进入发送阶段。rawBody 是原始文本，null 表示无响应。以下为本地保守分类。

| 场景 | 结论 |
| --- | --- |
| 确知未提交，如身份检查失败 | `not_attempted` |
| HTTP 2xx，合法 JSON 对象，明确数值 ret 等于 0，无冲突错误 | 仅 candidate，当前仍为 `unknown`。确认服务谓词后才可标记 `accepted`，不代表送达或已读 |
| 空体、非 JSON、缺字段、字符串或布尔 ret、矛盾字段、提交后失联 | `unknown`，禁止自动补发 |
| 重定向、401、429、5xx 或业务错误 | 暂为 `unknown`。仅有明确未受理证据才可转 `failed`，不得凭状态码猜测或重试 |

2026-12-12 记录：仅静态核对与离线样例，未获服务授权和维护者本人账号实测授权，无账号、设备或微信客户端版本数据，未扫码、轮询或实发。以下各项均未验证。

1. 先取得平台许可、身份字段和域名清单，再取得维护者明确授权。记录时间和时区、构建提交、微信版本、系统、账号地区及既有连接状态，仅保留匿名结果。
2. 核验本人绑定、PIN、取消、到期和迁移，比较绑定与入站身份以及私聊、群聊标志。若平台无法提供可靠区分依据，停止或重新设计。
3. 仅对已证明的本人私聊，在许可范围内比较新鲜、缺失、失效上下文，记录服务响应及独立收件确认。复核重启、不同闲置时长和无新入站时的后台通知。插件缺令牌仍尝试发送不能证明服务接受。
4. 核对直连频控、退避与配额窗口，不沿用中转配额。比较绑定前后原连接收发、游标和登录状态，遇冲突或风控立即停测。无法安全共存或后台通知不可行时维持禁用。

[terms]: https://weixin.qq.com/cgi-bin/readtemplate?lang=zh_CN&t=weixin_agreement&s=default
[baseline]: https://github.com/architect9331/MaaPetit/tree/46a5314a17ba827aaf0f83b26173ad6e1aecbeb4
[dispatch]: https://github.com/architect9331/MaaPetit/blob/641e8a92b4c61b74a0d893eb3b7bb9f88f7506b1/client/src/utils/sendExternalNotification.ts
[rust]: https://github.com/architect9331/MaaPetit/blob/641e8a92b4c61b74a0d893eb3b7bb9f88f7506b1/client/src-tauri/src/commands/notification.rs
[license]: https://github.com/Tencent/openclaw-weixin/blob/ffc7ae1686e84da944579af37f4fbef522183688/LICENSE
[pkg]: https://github.com/Tencent/openclaw-weixin/blob/ffc7ae1686e84da944579af37f4fbef522183688/package.json
[protocol]: https://github.com/Tencent/openclaw-weixin/blob/ffc7ae1686e84da944579af37f4fbef522183688/docs/protocol_zh_CN.md
[api]: https://github.com/Tencent/openclaw-weixin/blob/ffc7ae1686e84da944579af37f4fbef522183688/src/api/api.ts
[qr]: https://github.com/Tencent/openclaw-weixin/blob/ffc7ae1686e84da944579af37f4fbef522183688/src/auth/login-qr.ts
[types]: https://github.com/Tencent/openclaw-weixin/blob/ffc7ae1686e84da944579af37f4fbef522183688/src/api/types.ts
[realname]: https://github.com/Tencent/openclaw-weixin/blob/ffc7ae1686e84da944579af37f4fbef522183688/docs/release-notes-bot-realname-auth_zh_CN.md

## 桌面离线演练（上游 3754c25）

在 PowerShell 当前进程设置 `$env:VITE_CLAWBOT_LAB='1'` 后运行 `pnpm --dir client run build:app`。前端和 Rust 需在同一次构建中读取该标记。普通构建不设置标记，通知设置不显示入口。真实微信收发在两种构建中均不可用。

1. 在桌面版「设置 → 通知设置 → 推送渠道」打开「微信 ClawBot · 离线验证」。无需启用总开关。勾选说明，开始模拟绑定。
2. 分别模拟过期、PIN 锁定、主机跳转、已有绑定和实名要求，均应停止。等待两分钟也会过期。重新开始，选择「模拟已扫码 → 模拟 PIN 通过」。没有可扫描的真实二维码，不需要输入任何凭据。
3. 依次点击群消息、其他用户、身份信息不全，均应停在等待本人私聊。只有显式选择「本人私聊（模拟已核验）」能进入下一步。这一步人为提供合成的信任结论，无法验证平台身份映射。
4. 展开示例查看当前报告预览。选择投递场景后点「模拟测试发送」。界面只向本地 V2 测试命令传模拟类型和场景 ID，后端按预设场景生成投递快照，不解析真实响应。请求前截止为未发起，ret=0 及其他提交后样例均为未知，均不增加受理数。上下文失效返回等待私聊。
5. 取消、解除模拟绑定或关闭面板后重新打开，确认状态清空。无需删除系统凭据。实际渠道数量、总开关和投递历史应保持原值。

状态仅在面板内存中保留。没有真实绑定、跨重启恢复、凭据读写、自动轮询、任务投递或微信网络请求。客户端其他功能（如自动检查更新）仍按原有逻辑运行。

## 本机原生直连验证（2026-12-13，Windows 本机收发通过）

以上 PR07 结论保留为调研记录。此版本另提供独立、默认不启用的验证入口，未取得独立应用许可、平台本人私聊字段保证或发布许可。仅在已获准直连且有权使用相应 iLink App ID 的环境验证。使用专用构建 `$env:VITE_CLAWBOT_LIVE='1'`、`$env:VITE_CLAWBOT_LAB='0'` 后运行 `pnpm --dir client run build:app`。构建者需同时设置 Rust 编译变量 `MAAPETIT_ILINK_APP_ID` 为本次验证的应用标识，不得填入密钥。缺失或格式无效时在联网前停止。正式构建不设置上述变量。

1. 打开「设置 → 通知设置 → 添加微信 ClawBot」。先确认已有连接可中断。应用标识由 Rust 请求层统一提供，界面无需填写。勾选同意并点击「扫码绑定微信」后才开始请求二维码。
2. 本人扫码、确认；如果需要 PIN，仅在本机提示框输入。仅支持固定 HTTPS 主机，服务要求跳转、实名或已绑定时停止。取消后在途轮询可能耗时最多约 36 秒才释放，迟到结果不能恢复已清除的会话。
3. 在五分钟内点击「复制校验码」，仅在本人微信与该机器人单聊中粘贴并单独发送。复制失败可选中短语后按 Ctrl+C。校验码会进入系统剪贴板，请勿分享。程序要求用户类型、扫码用户、目标机器人、短语和非空上下文匹配并拒绝非空群标识。再次人工确认本人私聊。此流程依赖人工确认，不能证明平台一定为群消息提供群标识。不得在群内或其他会话发送短语。
4. 点击一次「发送测试」，核对手机。即便返回 ret=0 仍记录 unknown。未确认前不要重试。仅在本人收件确认且接受报告内容外发后，按需勾选自动发送并启用通知总开关；开总开关也会影响其他渠道。使用同一 V2 批次与报告，超过本地 1800 字符限制则拒发。无长期接收、自动续期或失败重发。
5. 记录开关状态，完全退出后用相同系统用户从原目录再次启动，确认绑定和开关恢复，启动本身不会发送测试消息。手动测试确认授权仍有效。关闭自动发送并重启，确认仍可手动测试。最后选择「展开编辑 → 解除本地绑定 → 确认删除」，重启后应显示未绑定。解绑不会撤销微信授权或取消已提交的消息。
6. 反馈仅记录日期、版本、步骤、脱敏错误和是否在手机收到。不要分享二维码、PIN、校验短语、账号标识、令牌或原始日志。授权范围、已有连接影响、长期闲置与频控仍待验证，不作为发布版。

### 应用标识的来源

~~~mermaid
flowchart LR
  subgraph 之前
    A[用户手填标识] --> B[前端传入 wx_start] --> C[绑定会话保存标识] --> D[四类请求]
  end
  subgraph 现在
    E[构建时配置] --> F[Rust 统一校验并添加请求头]
    G[用户同意并点击扫码绑定微信] --> H[wx_start 无应用参数] --> F
    F --> I[取码、轮询、接收和发送]
  end
~~~

应用标识的公开取值不证明独立客户端获得了使用或分发授权。本机兼容性结果与服务许可须分别核实。


### 校验回复处理

~~~mermaid
flowchart TD
  subgraph 之前
    A[收到轮询响应] --> B{ret 明确为零且游标非空}
    B -->|否| C[绑定中断]
    B -->|是| D[校验入站消息]
  end
  subgraph 现在
    E[收到轮询响应] --> F{响应合法且无显式错误}
    F -->|否| G[提示具体错误]
    F -->|是| H[会话逐条核对身份、校验码和上下文]
    H -->|匹配| I[等待本人再次确认]
    H -->|未匹配| J[提示原因并继续等待，缺少新游标时保留旧值]
  end
~~~

处理范围仅限接收。参考腾讯 [monitor](https://github.com/Tencent/openclaw-weixin/blob/ffc7ae1686e84da944579af37f4fbef522183688/src/monitor/monitor.ts#L230-L283) 和 [入站游标](https://github.com/Tencent/openclaw-weixin/blob/ffc7ae1686e84da944579af37f4fbef522183688/src/storage/inbound-journal.ts#L90-L112)。长轮询超时后在原绑定期限内继续等待，其他临时网络失败最多连续重试三次。不会自动重发 PIN 或通知。

### 微信渠道自动发送

~~~mermaid
flowchart LR
    A[之前：微信与其他渠道共享分发] --> B[任务报告和即时渔获提醒可能均进入微信]
    C[现在：已绑定且开启微信自动发送] --> D{总开关和任务条件匹配}
    D -->|是| E[向本人微信发送任务报告]
    D -->|否| F[暂停自动发送]
    G[手动测试] --> H[独立发送一条示例消息]
~~~

绑定后默认只允许手动测试。自动发送设置随本人绑定保存，适用于全部实例符合条件的运行报告，失败条件也包括定时启动失败。关闭设置页或最小化不影响已经启用的发送。关闭自动发送保留绑定，解除本地绑定会删除本机凭据和开关。微信不单独发送焕彩渔获即时提醒，任务报告可按设置附钓鱼小结。手动测试与自动发送开关相互独立。

### 系统凭据与重启恢复

~~~mermaid
flowchart TD
  subgraph 之前
    A[确认本人单聊] --> B[进程内保存会话与开关] --> C[退出后丢失]
  end
  subgraph 现在
    D[确认本人单聊] --> E[Rust 凭据模块]
    E --> F[系统凭据库保存会话与开关]
    G[重启] --> H[检查目录锁和操作状态]
    H --> I[读取并校验凭据]
    F --> I
    I -->|通过| J[前端仅获取临时句柄和开关]
    I -->|异常| K[暂停微信通知，允许重试或清除]
    L[解除绑定] --> M[删除系统记录并校验]
  end
~~~

旧版内存会话需重新扫码一次。凭据按系统用户、数据目录和应用标识隔离，Windows 便携版移动目录前请先解除绑定。普通配置目录仅为微信保留 clawbot.lock 和按凭据范围命名的 `clawbot-<摘要>.state`，后者标记写入中、已生效或删除中。旧版 clawbot.state 仅在当前应用标识对应的系统凭据存在时迁移。单条 Windows 凭据上限为 2560 字节，保存失败不会退回明文。写入中断需清除后重新绑定，删除中断会在下次读取时继续删除。其他实例占用时退出该实例后重新读取。系统凭据库无法防止同一用户权限下的恶意程序访问。

恢复只验证本机记录。微信端授权和消息上下文可能失效，需要重新绑定。自动发送仍受全部渠道共用的总开关与通知条件限制。

### 通知设置布局与实机反馈

~~~mermaid
flowchart LR
  A[原布局 · 通知条件] --> B[详略与预览] --> C[推送渠道]
  D[新布局 · 通知条件] --> E[推送渠道与最近结果] --> F[通知详略与钓鱼统计] --> G[通知预览]
~~~

2026-12-13，Windows 本机验证者确认自动任务报告可在微信收到，完全重启客户端后仍可收到通知。该结果来自本机直连验证版，未验证长期闲置后的授权有效性。

### 换绑与报告投递

~~~mermaid
flowchart LR
    A[原流程 · 生成报告] --> B[读取渔获] --> C[使用此时的微信绑定]
    D[新流程 · 记录已启用的会话句柄] --> E[读取渔获] --> F{发送时句柄仍相同且启用}
    F -->|是| G[后端锁内核对句柄并读取凭据]
    F -->|否| H[仅跳过微信，保留其他启用渠道]
~~~

只有由客户端生成固定示例的 V2 测试允许在微信自动发送关闭时投递。旧测试接口不接受微信自定义内容。海岸巡逻期间切换微信开关会同步更新定时器，无需等待任务状态变化。

微信明确返回会话失效（ret 或 errcode 为 -14）时，暂停对应的本机绑定，重启后仍提示解除并重新扫码。断线或结果未知时请先核对手机，程序不会自动重发。
