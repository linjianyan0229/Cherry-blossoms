# OneBot 11 接入规则

本文定义 OneBot Desk 与 OneBot 11 适配器之间的接口行为。OneBot Desk 是应用端控制台；QQ 协议登录由外部兼容适配器负责。

## 首选连接：反向 WebSocket

适配器作为 WebSocket 客户端主动连入控制台：

```text
ws://<服务器地址>:3004/onebot/v11/ws
```

| 配置项 | 值 |
| --- | --- |
| 连接角色 | `Universal`（推荐）；也可分为 `API` 与 `Event` |
| 鉴权 | `Authorization: Bearer <ONEBOT_ACCESS_TOKEN>` |
| 标识头 | `X-Self-ID: <机器人账号 ID>` |
| 角色头 | `X-Client-Role: Universal`、`API` 或 `Event` |
| 最大帧大小 | 1 MiB |

`Universal` 在同一连接上同时承载事件和 API 请求/响应。连接 `API` 或 `Event` 角色均可建立网关通道；QQ 账号在线状态由心跳或 `get_status` 单独确认。消息/API 操作需要可用的 `API` 或 `Universal` 连接。

## WebSocket 消息格式

接收 OneBot 事件：

```json
{
  "time": 1730000000,
  "self_id": 10001,
  "post_type": "message",
  "message_type": "private",
  "user_id": 20002,
  "message": [{ "type": "text", "data": { "text": "你好" } }]
}
```

网页发送 API 操作时，按 OneBot 11 WebSocket 格式发出请求，并使用唯一 `echo` 关联响应：

```json
{
  "action": "send_private_msg",
  "params": { "user_id": 20002, "message": "你好" },
  "echo": "请求唯一标识"
}
```

响应示例：

```json
{
  "status": "ok",
  "retcode": 0,
  "data": { "message_id": 123456 },
  "echo": "请求唯一标识"
}
```

控制台等待响应最多 12 秒，超时返回网关错误。网页开放的动作仅包括：

| Action | 参数 |
| --- | --- |
| `get_login_info` | `{}` |
| `get_status` | `{}` |
| `get_version_info` | `{}` |
| `send_private_msg` | `{ "user_id": "QQ号", "message": "纯文本" }` |
| `send_group_msg` | `{ "group_id": "群号", "message": "纯文本" }` |

文本长度最多 2000 字，每个来源 IP 每分钟最多 12 次控制台 API 操作。控制台不开放任意 Action 或 CQ 码操作。

## 机器人回复设置

- 侧边栏「设置」管理触发指令、用户白名单和群白名单。管理员通过 `GET /api/settings` 读取，通过 `PUT /api/settings` 完整保存 `{ "trigger_commands": [], "user_whitelist": [], "group_whitelist": [] }`；响应为 `{ "settings": { ... } }`，均要求管理会话且禁止缓存。
- 三项默认均为空，保持原有发送行为。触发指令为空表示不限制触发文本；非空时，消息开头必须为其中一条完整指令，后接空白或消息结束，例如 `/help 参数` 匹配 `/help`，`/helper` 不匹配。忽略消息开头的空白；不执行正则或脚本，不把图片、卡片等内容当作指令。
- 两个白名单均为空表示不限制会话；任一填写后启用白名单：私聊只允许用户白名单中的 QQ 号，群聊只允许群白名单中的群号。某类列表为空时不允许在该类会话回复。群白名单按会话群号判断，不额外要求群内发言人出现在私聊用户白名单。
- 指令最多 32 条，每条最多 32 个 Unicode 字符，不含空白或 CQ 控制片段；每类白名单最多 500 个 ID。QQ 号和群号均以不带前导零、最多 20 位的正整数字符串保存；条目修剪空白、移除空项并稳定去重。非法设置返回 400，不修改已有配置。
- 只要任何规则非空，`POST /api/actions` 的发送动作必须在顶层携带 `event_id`（不是 `params` 内的字段），关联本进程内当前账号真实收到的私聊或群聊消息。服务端按发送时的最新设置重新校验指令、会话及目标，模拟事件、主动发送事件、其他账号事件、过期事件及目标不一致均不能用于放行。拒绝返回 403；事件 ID 格式不正确返回 400。关联只在控制台内部使用，不透传给 NapCat。
- 回复使用事件绑定的账号连接，不能用消息体自报的其他账号切换发送连接；读取状态、机器人资料及媒体不受回复规则限制。新增回复入口必须调用同一服务端校验，不能只做前端限制。
- 设置即时生效并独立保存到 `BOT_SETTINGS_PATH`，默认与会话文件同目录，Compose 为持久卷内 `/app/data/bot-settings.json`。先原子写盘再更新内存；写盘失败返回 503，保留原规则。已有文件损坏不得静默按无限制配置启动。
- 本项目尚无自动回复引擎。这些设置约束经过本网关的回复接口，不会自行生成回复，也无法控制绕过本网关直接调用其他 NapCat 接口的程序。所有接收消息仍可在工作台和日志中查看，不因回复白名单而隐藏。

  ## 模型供应商设置

  - 设置页的「供应商」栏支持 OpenAI、Claude 和第三方 OpenAI 兼容接口；兼容接口可选择 NewAPI、自定义网关或其他兼容服务来源，并填写自定义显示名称。来源仅用于配置展示和管理，模型获取仍使用受限的 OpenAI 兼容接口。页面一次只编辑选中的供应商，切换选择不会丢弃其他供应商的草稿。供应商配置、当前供应商及当前模型由管理员通过 `GET /api/providers`、`PUT /api/providers` 管理；配置文件默认是会话文件同目录的 `provider-settings.json`，Compose 使用持久卷内 `/app/data/provider-settings.json`。
  - API Key 只写入服务端受限文件，不在读取接口、浏览器存储、日志或模型列表响应中回显。页面中留空密钥表示保留已保存密钥，明确勾选清除才会删除；文件权限为 0600，配置不提供加密密钥管理，部署主机权限仍需自行保护。
  - 「获取模型」是管理员主动触发的只读请求：OpenAI 使用 `/v1/models`，Claude 使用官方 `/v1/models` 及 `x-api-key`、`anthropic-version` 请求头，第三方供应商使用填写的 OpenAI 兼容基础地址。请求有超时、响应大小及条目数限制，禁止重定向；兼容地址不得含账号、查询参数或片段，HTTP 仅允许回环或私有内网地址，并拒绝未指定、链路本地和 HTTPS 回环目标。
  - 模型列表中的上下文窗口、最大输入 token、思考和识图能力只在供应商明确返回时展示；“最大输入”与“上下文窗口”分开表示，未提供的字段显示为未知，不根据模型名称猜测。选中的供应商和模型只保存配置，当前项目没有自动推理或自动回复执行器，不会因为选择模型而自行调用供应商。

## 可选方式：HTTP POST 事件

事件推送 URL：

```text
http://<服务器地址>:3006/onebot/v11/event
```

请求需使用 `Authorization: Bearer <ONEBOT_ACCESS_TOKEN>`，正文是 OneBot 11 事件 JSON 对象。HTTP POST 只负责单向推送事件，不能用于发送 API 操作。

配置 `ONEBOT_HTTP_SECRET` 时，请按 OneBot 11 HTTP POST 规范对**原始请求正文**计算 HMAC-SHA1，并通过请求头提交：

```text
X-Signature: sha1=<hex digest>
```

## 事件、状态和日志

- 任何带 `post_type` 字符串字段的 JSON 对象均作为事件接收；当前账号的 `meta_event_type: heartbeat` 仅更新最近心跳时间和账号状态，不进入事件列表和运行日志，也不计入累计事件。
- `state.status` 表示网关连接，`account_online` 表示 QQ 账号在线、离线或未知（`true`、`false`、`null`），`account_good` 保留适配器报告的运行状态，`account_status_at` 记录状态接收时间。`good: true` 不会覆盖 `online: false`。
- 真实心跳的 `status` 和成功的 `get_status` 响应 `data` 均会更新账号状态并推送到页面；缺少布尔值 `online` 时显示未知，失败查询和模拟事件不覆盖状态。最后一条网关连接断开及重新连接时清空旧账号状态，等待新的上报或查询。
- 页面在账号明确离线时禁用消息发送，仍允许通过已连接的 API 通道查询状态。
- 侧边栏、工作台网关卡和接入配置状态标签统一显示账号状态：通道已连接且账号明确在线时显示绿色“QQ 账号在线”；账号明确离线时显示红色“QQ 账号已离线”或“账号离线”，即使通道及心跳正常也不显示绿色。账号状态未知时显示待确认；通道断开或状态尚未同步时优先显示未连接或待同步。
- 已登录管理员可通过 `GET /api/profile` 读取当前机器人的头像、昵称、账号和等级，并通过状态推送同步到工作台。基础资料使用 `get_login_info`，等级使用仅针对当前账号的 `get_stranger_info` 扩展查询；等级不可用时为 `null`，不开放任意扩展资料查询。成功结果缓存一分钟，切换账号和最后断线时清空，过期异步响应不会恢复旧资料。
- 面板保留最多 100 条事件及 200 条运行日志，均存放在进程内存中。
- 工作台消息日志为每个图片、视频及分享卡片提供独立预览按钮，按原始消息段索引预览，消息预览不展示原始 JSON/XML。文字始终转义，图片支持放大，视频使用浏览器原生播放控件且不自动播放。
- 卡片支持常见 JSON、XML、链接及音乐分享，只提取标题、说明、封面、来源与安全 HTTP(S) 链接；不执行卡片 HTML、脚本或嵌入页，未知格式显示不可用提示。未点击预览前不加载图片、视频或卡片封面。
- 已登录管理员可请求 `GET /api/events/:eventId/media?segment=<原始消息段索引>` 解析该事件的图片或视频。该入口只接受内存中已有事件及图片/视频段，不接受任意 URL 或动作名；针对事件所属账号发送固定的 `get_image({file})` 或 `get_file({file})`，WebSocket 事件以来源连接绑定账号，避免被消息体中的其他账号覆盖。仅返回安全 HTTP(S) 媒体链接，不提供本地路径或代理媒体内容，解析结果不广播到运行日志。每个来源 IP 每分钟最多 60 次媒体请求，独立于发送操作限流。事件过期、网关断连、上游不可用及超时均返回明确错误；链接有效期及视频编码支持由适配器和浏览器决定。
- 工作台资料卡下方的消息日志只展示当前账号收到的 `reverse-ws` / `http-post` 来源、`post_type: message` 且类型为 `group` / `private` 的事件，排除心跳、模拟事件、主动发送及其他账号事件。首次加载读取最近 50 条事件，随后在最多 100 条事件内筛选；按接收时间从旧到新排列，在消息区内自动滚动至最新消息，不滚动外层页面。消息历史不持久化，重启后清空。
- 运行日志仅记录适配器传入的非心跳事件、接口响应和其他数据包，详情保留收到的原始内容。连接变化、本地操作请求及模拟事件不写入运行日志；连接状态继续实时更新。
- 页面提供工作台、运行日志、接入配置和设置，不再提供独立事件流页面。运行日志以只读终端样式按接收时间从旧到新显示，提供关键词、级别和分类筛选、复制可见日志及跟随最新日志；向上滚动可暂停跟随，点击到底部可恢复。日志及格式化原始详情均作为文本转义显示，不执行 HTML、脚本或终端命令，也不提供命令输入框。桌面与窄屏均在日志区域内部滚动。
- Web 控制台通过页面同源的 `/stream` 接收实时推送（内部端口 3003）；兼容保留 `3005/stream`。连接必须携带已登录的 HttpOnly 会话 Cookie，反向代理需支持 WebSocket Upgrade。
- 网关和管理台 WebSocket 每 30 秒执行一次原生 ping/pong 存活检测；上一次 ping 在下次检测时仍未收到 pong 则终止连接，并通过现有断线流程清理状态。该检测不依赖 OneBot 事件心跳，API 单角色或没有事件的正常连接不会被误判为离线。
- 页面保留最近一次状态快照；实时通道断开或报错时，网关显示“状态待同步”，收到新的状态推送或查询结果后再确认连接状态。登录期间每 15 秒查询一次 `/api/state` 兜底同步，实时通道失效时也能更新网关状态；退出登录时停止查询。
- `3003` 上的管理 `/api/*` 使用同一会话鉴权。网页登录通过 `POST /api/session` 提交管理员 `username`、`password` 及可选布尔值 `remember` 换取 HttpOnly / SameSite=Strict Cookie，可用 `ADMIN_USERNAME` / `ADMIN_PASSWORD` 配置管理员凭据。
- 仅 `remember: true` 创建固定 30 天的保存登录；默认仍为 12 小时内存会话。保存登录在 `SESSION_STORE_PATH` 中仅存储令牌哈希、到期时间及加盐凭据指纹，可跨服务重启恢复；默认会话重启失效。修改任一管理员凭据会使旧保存登录永久失效，改回原值也不会恢复。`DELETE /api/session` 退出后立即失效并关闭对应实时流；保存登录的撤销写盘成功后才返回成功，持久化失败返回 503。登录接口每个来源 IP 每分钟最多允许 10 次请求，超出返回 429。
- `ONEBOT_ACCESS_TOKEN` 仅用于反向 WebSocket 和 HTTP POST 事件入口；这些入口要求 Bearer 令牌，管理会话 Cookie 不能用于适配器鉴权。
- 接入配置页以教程优先，已登录管理员通过 `GET /api/connection-config` 只读取默认地址元数据；点击生成时才使用 `POST /api/connection-config` 获取当前网关 Token 及 NapCat 新增 `network.websocketClients` 条目。响应禁止缓存，Token 不进入状态广播或运行日志，关闭弹窗或卸载组件即清除。
- 默认适配器地址依次来自 `ONEBOT_PUBLIC_WS_URL`、`ONEBOT_ADVERTISED_HOST`、当前账号已认证 API/Universal 连接握手使用的 Host；无法确认时要求手动输入。不使用网页 Host、代理请求头或 0.0.0.0/:: 监听地址推断可达地址。完整 ws/wss 地址保留代理路径与端口；裸 IP/域名默认 3004 和 `/onebot/v11/ws`。生成配置只用于新增条目，不能覆盖 NapCat 原有 HTTP 服务或 QQ 登录设置。

## 界面主题约定

- 全站主题偏好只接受 `light`、`dark`、`system`，默认 `system`。偏好保存在浏览器 `localStorage` 的 `onebot-console.theme` 键中；无效值按跟随系统处理，无法访问存储时仍可切换和使用页面。该键只保存主题枚举，不保存凭据、会话或 OneBot Token。
- `html[data-theme="light"]` / `html[data-theme="dark"]` 表示实际渲染主题；暗色时同步添加根 `.dark` 类，亮色时移除。页面主入口加载前恢复主题，避免先显示错误底色再切换；不得由各组件独立维护实际主题。
- 登录页与已登录管理台顶部均提供“浅色”“深色”“跟随系统”选择。手动选择立即应用并持久化，刷新及退出登录不清除主题偏好；同源标签页通过存储事件同步。系统偏好变化仅在 `system` 模式下更新实际主题，不能覆盖用户明确选择的浅色或深色。
- 所有页面、状态卡、终端、原生输入及选择控件，以及通过 Teleport 挂载的菜单、抽屉、图片查看器、通知和配置弹窗，都使用同一实际主题。浅色主题下终端也必须变亮，不能另行固定为暗色。
- 颜色集中定义在 `frontend/themes.css`，使用表示用途的语义变量，同时提供明暗值；Element Plus 变量统一在全局映射。页面与组件不得新增十六进制、`rgb/rgba`、`white/black` 等固定界面颜色，不得私建暗色调色板或在组件内堆叠主题覆盖。新增颜色用途应先扩展中央语义变量，再在组件中引用。
- 修改任何界面颜色时同时检查正文、辅助文字、边框、链接、禁用态、悬停态和键盘焦点，在两种主题中都应清晰可读；正文对比目标至少 4.5:1，关键控件与背景的对比目标至少 3:1。检查步骤见 [Docker 测试注意文档](./DOCKER_TEST_NOTES.md#主题改动验收)，不得只验收单一主题或主页面而遗漏弹层。

## 下拉框全局约定

- 全站选择控件使用 `frontend/components/AppSelect.vue`，在模板中传入 `v-model`、必填 `aria-label` 和 `options` 数组。每项必须有唯一稳定的 `value` 与纯文本 `label`，可选 `description`、SVG `icon` 路径和 `disabled`；空字符串可作为明确的“全部/不启用/未选择”选项，不自动视为无值。禁止将选项作为 HTML 渲染。
- 不在业务页面直接使用原生 `select`、`el-select` / `el-option` 或手写选择菜单。需要搜索时设置 `filterable`；主题等短选项可用 `compact`，在手机上保留图标与可访问名称。`id`、表单标签和 `aria-describedby` 等属性需透传；禁用时不能打开或变更值。
- 统一外观由 `frontend/dropdowns.css` 和 `frontend/themes.css` 的语义颜色控制，36px 控件高度、统一圆角/箭头/间距、悬停/焦点/禁用/选中态、选中勾选、弹层边框与阴影。页面只设置外部宽度、布局和间距，不覆盖内部 Element Plus 类或自建颜色。新增通用变体应扩展共享组件及全局样式。
- 弹层 Teleport 到 body，继承全局明暗主题；宽度限制在视口内，长文本换行，长列表内部滚动，不撑宽页面或被卡片裁切。保留 Element Plus 的 combobox/listbox 语义、方向键选择、Enter 确认、Esc/点击外部关闭和焦点恢复。
- 真正执行操作的动作菜单可以使用 Element Plus Dropdown；外观应在共享层复用上述规范，不能借此替代选择控件。
- 验收须覆盖主题、日志两项筛选、当前供应商与模型，在浅/深主题及 320、390、761、1366px 和 844×390 横屏检查展开、选中、禁用、搜索、键盘、外部关闭和长文本/列表；保留主题持久化与跨标签同步，供应商选择不触发模型请求。自动化规则应阻止业务页面绕开共享组件。

## 兼容性和边界

- 反向 WebSocket 是首选接入方式，因为适配器能主动连接部署在 NAT 后的控制台。
- 正向 WebSocket（适配器对外提供 WS Server）当前不由应用主动连接；可在后续版本增加适配器 URL 配置。
- `Event` 单角色可以推送事件，但不能承载控制台 API 请求；需配置 Universal 或 API 角色才能发送消息。
- HTTP POST 事件签名可选；只有配置 `ONEBOT_HTTP_SECRET` 时才强制校验签名。
- 开发预览模拟事件会明确标记为模拟数据，不代表适配器真实连接。

## 官方规范

- [反向 WebSocket](https://github.com/botuniverse/onebot-11/blob/master/communication/ws-reverse.md)
- [WebSocket 通信](https://github.com/botuniverse/onebot-11/blob/master/communication/ws.md)
- [授权](https://github.com/botuniverse/onebot-11/blob/master/communication/authorization.md)
- [HTTP POST 事件](https://github.com/botuniverse/onebot-11/blob/master/communication/http-post.md)
- [公开 API](https://github.com/botuniverse/onebot-11/blob/master/api/public.md)
