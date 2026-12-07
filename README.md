# 樱花猫

樱花猫是一个基于 **OneBot 11** 的网页控制台，前端使用 **Vue 3 + Element Plus**，提供实时连接状态、收到的消息、终端式运行日志和纯文本私聊/群聊发送。项目包含 Docker 镜像与 Compose 部署配置。

> **它不是 QQ 登录器。** 本项目不保存 QQ 密码，也不直接连接 QQ。真实使用需要先部署一个兼容 OneBot 11 的 QQ 适配器（例如 NapCat 或其他兼容实现），由适配器登录 QQ，再连接此控制台。

## 本地 Docker 预览

复制 `.env.example` 为 `.env`，把 `ONEBOT_ACCESS_TOKEN` 换成强随机值，然后执行：

```sh
docker compose up -d --build
docker compose ps
```

Docker 使用多阶段构建：构建阶段安装依赖并通过 Vite 生成前端，运行阶段提供后端和 `dist/` 静态资源，无需预先在本机执行前端构建。

在浏览器打开 `http://localhost:3001`，使用管理员用户名和密码登录。Compose 固定将宿主机 `3001` 映射到容器内 `3003`，发布版与后续 Docker 更新沿用此端口。首次登录使用已配置的初始管理员凭据；在 `.env` 中设置 `ADMIN_USERNAME` 和 `ADMIN_PASSWORD` 可覆盖初始配置，重新构建启动容器后生效。`ONEBOT_ACCESS_TOKEN` 用于适配器接入鉴权。

预览容器不需要适配器即可查看界面；机器人资料需连接已登录的适配器后读取。登录页可勾选“保存 Token（30 天免登录）”：勾选后在当前浏览器保留固定 30 天的登录状态，退出登录后立即失效；未勾选时仍为 12 小时会话，服务重启后需重新登录。保存的会话使用 HttpOnly Cookie，服务器仅保存令牌哈希；Compose 的 `session-data` 卷让保存登录可跨容器重建恢复，管理员凭据变更会使旧保存登录失效。

## 界面主题

登录页及管理台顶部提供“浅色”“深色”“跟随系统”三种主题偏好，默认跟随操作系统。偏好保存在当前浏览器的 `onebot-console.theme` 中，刷新、退出登录后仍保留，并在同源标签页间同步；只有选择“跟随系统”时才随系统明暗变化。主题设置仅保存外观偏好，不保存管理员或 OneBot Token。

明暗主题统一覆盖工作台、运行日志、接入配置、设置页、媒体预览和配置弹窗；运行日志在浅色主题下也使用对应的浅色终端。后续界面修改需遵守 [主题约定](./ONEBOT11_RULES.md#界面主题约定) 与 [主题验收步骤](./DOCKER_TEST_NOTES.md#主题改动验收)，新会话先读根目录 [AGENTS.md](./AGENTS.md)。

## 机器人设置

「设置」页可保存群聊唤醒词、用户白名单和群白名单，刷新或重新创建容器后保留。每行填写一项；唤醒词仅用于群聊，私聊无需唤醒词。唤醒词为空时不限制群聊触发文本，填写后只匹配群聊消息开头的完整指令。两个白名单都为空时不限制会话，任一填写后，私聊只向用户名单中的 QQ 号回复，群聊只在群名单中的群回复；某类名单为空则不在该类会话回复。

这些规则由服务端发送接口执行，不会隐藏接收日志。默认关闭的“启用私聊自动回复”开关打开后，当前机器人账号实际收到、且符合用户白名单的私聊文字、引用、图片、语音、视频、文件、表情、卡片及其他媒体消息（无需唤醒词），都会调用当前选中的供应商模型并发送回复。混合消息保留文字顺序，引用及媒体转换为类型说明；当前暂不读取引用原文、识图、转写语音或解析文件，也不向供应商传递媒体地址、文件路径或原始卡片数据。支持数组消息段与 CQ 码，输入上限为 128 段、4,000 个 UTF-16 代码单元。群聊、模拟事件、消息回显、非法或超限消息和没有可发送 OneBot 连接的事件不会触发。供应商返回内容按纯文本发送，单条最多 2,000 个 UTF-16 代码单元；每个用户每分钟最多 5 次，同时最多处理 3 条回复。上下文仅在内存中按用户隔离，最多保留 20 条消息、16,000 个字符和 30 分钟，不写入日志或磁盘。自动对话支持 OpenAI Chat Completions / Responses、Anthropic、Gemini、Ollama、Azure 和 AWS Bedrock；需要 OAuth / 客户端登录的模板不执行自动授权。关闭开关或升级旧配置不会启用自动回复。手动调用回复接口时，配置过规则的发送请求仍需关联真实收到的消息 `event_id`，详细约定见 [机器人回复设置](./ONEBOT11_RULES.md#机器人回复设置)。其他程序直接调用 NapCat 的发送接口不受本网关控制。

同一设置页的「供应商」栏提供完整的 Cherry-blossoms-api 供应商目录，按名称、分类和协议搜索后添加配置，一次只编辑选中的一项。同一供应商可以添加多份账号、地区或套餐配置，也可从空白模板自定义。目录保留 OpenAI Chat Completions / Responses、Anthropic、Gemini、Ollama、Azure、Bedrock 及客户端账号模板的差异；账号登录模板显示其接入限制，不会在服务端代替桌面客户端进行 OAuth 登录。

可保存接口地址、认证方式、API Key、自定义请求头、模型列表地址、备注，以及 AWS 区域/凭据、Azure API Version 和地址模板参数。点击“获取模型与能力”才请求供应商，也支持手动添加实际模型 ID。模型列表区分供应商明确返回的上下文窗口与最大输入 token，并显示思考和识图能力，缺失信息保持未知；Ollama 同时查询有界的原生模型详情。该操作还会查询 models.dev 公共目录（成功缓存 1 小时），按完整模型 ID 匹配，将能力单独标为“参考（非当前接口确认）”，供应商确认值优先，参考数据不参与运行时能力判断。目录不可用时仍保留供应商模型列表，不向目录发送接口地址或凭据；加载、切换和保存不会触发查询。参考模板的模型 ID 不代表已在线核实。API Key 及附加凭据仅保存在服务器端 0600 文件，不回显到读取接口、本应用的浏览器存储或日志；留空保留，明确清除才删除。选择模型本身不会触发推理；只有在“基础设置”中明确启用私聊自动回复后，符合服务端规则的真实私聊才会调用当前模型。

供应商目录位于 `shared/provider-catalog.json`，当前快照覆盖 18 个来源文件、1,698 条来源记录，合并为 177 个名称、619 个预设（含 3 个项目模板），来源与许可证见 `THIRD_PARTY_NOTICES.md`。在已安装参考项目依赖的本机，可执行 `node scripts/sync-provider-catalog.cjs <参考项目目录>` 更新目录，再运行测试和构建。运行和部署使用随源码提供的目录，不需要参考仓库或其依赖。目录同步不访问供应商，不复制参考项目的密钥或推测模型能力；原生客户端专属配置编辑、插件安装及登录流程不属于本控制台的执行能力。

## 版本检测与 Docker 自动更新

当前版本为 **v0.0.2**。登录后打开「系统更新」查看运行版本，点击「检测新版本」获取本仓库最新正式发布；不检测预发布版本，不自动降级。页脚也显示构建时的版本号。

发布版镜像由 GitHub Actions 在推送 `v*` 标签后自动测试、构建并推送到 GHCR，支持 `linux/amd64` 和 `linux/arm64`：

```text
ghcr.io/linjianyan0229/cherry-blossoms:v0.0.2
ghcr.io/linjianyan0229/cherry-blossoms-updater:v0.0.2
```

克隆本仓库，复制并配置 `.env.example`，使用发布版配置启动：

```sh
git clone https://github.com/linjianyan0229/Cherry-blossoms.git
cd Cherry-blossoms
cp .env.example .env
# 设置独立的管理员账号、密码及 OneBot 访问令牌；HTTPS 环境设置 COOKIE_SECURE=true。
docker compose -p onebot11-web-console -f compose.yaml -f compose.release.yaml pull
docker compose -p onebot11-web-console -f compose.yaml -f compose.release.yaml up -d --no-build --wait
```

迁移既有部署时保持原 Compose 项目名、`.env` 和 `session-data` 卷；不要使用 `down -v`。

远端测试部署的源码、持久数据、更新备份及 Docker/containerd 存储均放到 `/data`。分别配置 Docker `data-root=/data/docker` 和 containerd `root=/data/containerd`，使命名卷、镜像与构建缓存使用数据盘；容器日志统一轮转为每文件 `10m`、最多 `3` 个。已有服务器先备份、停服务迁移并验证，具体见 [数据盘与系统盘空间](./DOCKER_TEST_NOTES.md#数据盘与系统盘空间)。

「Docker 更新」支持手动更新和自动更新。自动更新默认关闭，启用后按设置的 15–1440 分钟间隔检测并安装正式版本。设置保存在独立的 `update-state` 卷。更新服务只操作 `onebot11-web-console` 容器，使用本项目固定镜像来源并锁定镜像摘要；更新前备份 `/app/data` 并给旧镜像加回滚标签，新容器需通过健康检查并保留环境和数据挂载，否则恢复旧镜像。备份保存在更新卷的 `backups/` 下，权限 0600。

更新器是具有 Docker 管理权限的独立服务；只有它挂载 Docker socket，网页服务不挂载。部署目录只读挂载给更新器，以便使用原 Compose 和 `.env`。请保留该目录。更新器镜像固定为与安装版本对应的版本，可在维护时单独升级；自动更新只重建应用，不重启 NapCat 或更新器。需要私有镜像时，应先在更新器内配置只读拉取凭据；默认镜像公开可拉取。

更新会短暂断开实时连接，消息和日志等内存数据在重启后清空；保存登录、机器人规则及供应商配置保留。只有点击确认或启用自动更新后才安装新版本。新服务恢复后刷新网页加载新资源。

发布新版本时同步修改 `package.json`、锁文件及 Dockerfile 的版本默认值，再提交并推送同名标签（例如 `v0.0.2`）。CI 校验标签与包版本相同，通过测试后发布应用/更新器镜像和 GitHub Release。

## 本地构建与开发

需要 Node.js 22 或更新版本。在项目根目录安装依赖并构建前端：

```sh
npm ci
npm run build
npm start
```

浏览器打开 `http://localhost:3003`。Vue 源码位于 `frontend/`，Vite 将生产资源输出到 `dist/`；后端只提供 `dist/` 中的静态文件。修改前端后需要重新执行 `npm run build`，再刷新页面。

开发时使用两个终端，均在项目根目录执行。终端一启动后端并在文件变更时自动重启：

```sh
npm run dev:server
```

终端二启动 Vite 开发服务器，提供前端热更新：

```sh
npm run dev
```

浏览器打开 `http://localhost:5173`。Vite 将 `/api` 请求和 `/stream` WebSocket 代理到 `http://localhost:3003`，登录与实时流使用开发页面的同一地址。通过本地 HTTP 开发时使用 `COOKIE_SECURE=false`；OneBot 适配器仍连接后端对应的端口。

运行集成测试：

```sh
npm test
```

`pretest` 会自动执行前端生产构建。测试会启动后端并使用 `3003` 至 `3006` 端口，请先停止占用这些端口的开发服务或容器。测试检查真实构建首页及其 JavaScript/CSS 资源、静态资源路径拒绝和凭据保护，并覆盖管理员认证、30 天登录持久化与撤销、OneBot 接入、实时流、工作台消息、终端日志的安全文本与筛选、滚动跟随及退出登录。

## 端口

| 宿主机端口 | 容器端口 | 用途 |
| --- | --- | --- |
| `3001` | `3003` | 网页控制台、登录、状态查询、发送 OneBot API 操作和 `/stream` 实时 WebSocket |
| `3004` | `3004` | OneBot 11 反向 WebSocket，路径 `/onebot/v11/ws` |
| `3005` | `3005` | 兼容保留的控制台实时 WebSocket，路径 `/stream` |
| `3006` | `3006` | OneBot 11 HTTP POST 事件入口，路径 `/onebot/v11/event` |

使用服务器平台的公共 Web 端口时，发布宿主机 `3001` 的 HTTPS 地址即可访问管理台，Compose 将其转发到容器内 `3003`。网页实时流使用同一地址的 `/stream`，代理需支持 WebSocket Upgrade；HTTPS 部署请设置 `COOKIE_SECURE=true`。直接运行 Node 的开发服务及容器内部健康检查仍使用 `3003`。适配器接入仍使用对应的 OneBot 端口和访问令牌。

### 适配器配置概要

管理台的「机器人设置 → 接入配置」先展示 NapCat 操作教程：进入 NapCat WebUI 的「网络配置」，新增「WebSocket 客户端 / 反向 WebSocket」，启用 Universal 双向连接，再填写生成的地址和访问 Token。页面支持输入适配器可访问的 IP、域名、IPv6 或完整 `ws://` / `wss://` 地址，点击「生成配置」后可分别复制地址、Token 和新增网络条目 JSON。生成条目使用 array 消息格式、30 秒心跳、5 秒重连，并关闭自身消息上报；只需新增或合并该条目，保留现有 HTTP 服务和其他配置。旧 `#setup` 链接会转到 `#settings/connection`，切换离开接入页签会清除已生成的 Token。

默认地址优先读取 `ONEBOT_PUBLIC_WS_URL`（完整反向 WS 地址，保留路径和端口），其次读取 `ONEBOT_ADVERTISED_HOST`（适配器可达的主机/IP，默认使用 `3004` 端口）。都未设置时，仅从当前账号已鉴权的 API/Universal 连接握手获取它实际使用的地址；没有可靠地址时要求手动填写，不从公开网页地址猜测。建议正式部署显式配置默认地址，避免适配器断连后无法自动提供地址。

NapCat 与控制台在不同容器时，`localhost` / `127.0.0.1` 指向 NapCat 自己，应使用容器可达的宿主机网关、同网络服务名或配置了反向 WS 代理的域名。例如确认 NapCat 的 Docker 网络网关为 `172.23.0.1` 时，可设置 `ONEBOT_ADVERTISED_HOST=172.23.0.1`；不要直接照抄其他部署的网关。平台发布管理台 `3001` 并不代表 `3004` 已映射；通过 WSS 代理接入时请在 `ONEBOT_PUBLIC_WS_URL` 中填写完整代理地址，并启用 WebSocket Upgrade。

访问 Token 仅在管理员点击生成后通过已登录会话按需读取，默认教程和地址查询不返回密钥；关闭弹窗或退出登录后清除组件中的生成配置。不要公开含 Token 的 JSON，也不要将生成的局部 JSON 整份覆盖原 NapCat 配置。

推荐使用反向 WebSocket Universal 角色。目标地址：

```text
ws://<服务器地址>:3004/onebot/v11/ws
```

握手需提供 `Authorization: Bearer <ONEBOT_ACCESS_TOKEN>`、`X-Self-ID` 和 `X-Client-Role: Universal`。连接建立后，适配器通过同一条连接推送 OneBot 事件，并接收控制台发送的 API 请求；响应应回显请求中的 `echo` 字段。

如适配器只支持 HTTP POST 事件，也可用 `http://<服务器地址>:3006/onebot/v11/event`，并配置相同的 Bearer 令牌。此方式只能接收事件；控制台发送消息仍需在线的反向 WebSocket API/Universal 连接。设置 `ONEBOT_HTTP_SECRET` 后，HTTP 事件必须携带 OneBot 11 规范的 `X-Signature: sha1=<HMAC-SHA1>`。

更多细节见 [OneBot 11 接入规则](./ONEBOT11_RULES.md) 和 [Docker 测试注意文档](./DOCKER_TEST_NOTES.md)。

部署更新后，由开发者完成构建、自动化测试和部署侧检查，再提供页面入口及对应的检查步骤，由用户自行在浏览器中查看。无需使用远端容器浏览器检查更新内容；具体流程见 [Docker 测试注意文档](./DOCKER_TEST_NOTES.md)。

## 当前实现范围

- Vue 3 + Element Plus 响应式管理界面，侧边栏提供工作台、运行日志、机器人设置和系统更新；机器人设置内含基础设置、供应商和接入配置三个页签，支持桌面与窄屏。
- 工作台首先展示当前机器人头像、昵称、账号和等级，下方是当前账号收到的群聊/私聊消息，再下方是网关状态、累计事件、最近心跳和消息发送四张状态卡片。
- 消息区按接收时间从旧到新排列，新消息追加到底部并在区域内自动滚动，展示发送人、账号、群号及完整文本；图片、视频、分享卡片分别提供预览按钮，仅打开预览后加载对应内容，不混入心跳、模拟事件或主动发送事件。桌面工作台适配浏览器视口，手机竖屏与横屏自适应消息区高度。
- 机器人资料从适配器读取，等级不可用时显示未知；资料查询合并并发并缓存一分钟，账号切换或断线时清空旧资料。
- 运行日志使用跟随页面明暗主题的终端样式，按时间从旧到新显示时间、级别、分类、内容及格式化原始详情，支持关键词、级别和分类筛选、复制可见日志、跟随最新日志与暂停后回到底部。内容以安全文本显示；这是只读日志查看器，不提供命令输入或执行能力。
- 工作台每张图片、每段视频、每个分享卡片均可独立预览，消息预览不显示原始 JSON/XML。图片可放大，视频提供播放控件及原视频入口，不自动播放。常见 QQ 小程序、新闻、音乐、链接和 XML 卡片渲染为标题、说明、封面和安全链接。
- 媒体兼容 OneBot 数组消息与 CQ 字符串。缺少直链时，仅针对该事件的图片/视频标识向网关解析；图片使用 `get_image`，当前 NapCat 视频使用 `get_file`。不开放任意 URL 代理或本地文件访问。媒体链接过期、适配器不支持或视频编码不兼容时提示失败，可重新获取；不持久化媒体文件。
- 心跳仅用于更新状态；事件和运行日志不展示心跳，运行日志只保留适配器实际传入的内容。
- 反向 WebSocket Universal、API 或 Event 客户端接入；网页 API 操作仅转发给 Universal/API 角色。
- 接收 OneBot 11 事件对象，提取心跳时间并实时更新工作台及运行日志；使用心跳和状态查询同步 QQ 账号在线、离线或未知状态。侧边栏、工作台网关卡及接入配置标签统一显示账号状态，明确离线时显示红色，通道已连接且账号明确在线时才显示绿色；网关传输断开或状态待同步时优先显示对应状态。
- 将 WebSocket `action / params / echo` 请求转发给适配器并等待响应。
- 允许 `get_login_info`、`get_status`、`get_version_info`、`send_private_msg`、`send_group_msg` 五类控制台操作。
- 使用内存保存最近事件与日志；容器重启后清空，不持久化聊天数据。
- 设置页支持基础回复规则、完整供应商目录及多份自定义供应商配置；一次编辑一项，模型列表按需读取或手动维护，能力字段缺失时保持未知。

## 环境变量

| 变量 | 必需 | 说明 |
| --- | --- | --- |
| `ADMIN_USERNAME` | 可选 | 管理员登录用户名，未设置或为空时使用初始管理员用户名。 |
| `ADMIN_PASSWORD` | 可选 | 管理员登录密码，未设置或为空时使用初始管理员密码。 |
| `ONEBOT_ACCESS_TOKEN` | 建议必设 | 反向 WS 和 HTTP 事件鉴权。未设置时仅用于开发预览的默认值为 `preview-only-change-me`。 |
| `ONEBOT_HTTP_SECRET` | 可选 | 启用 HTTP POST 事件签名校验。 |
| `ONEBOT_PUBLIC_WS_URL` | 可选 | 配置生成器使用的完整反向 WebSocket 地址，优先级最高；支持 `ws/wss`、显式端口和代理路径，不支持账号、查询参数或片段。 |
| `ONEBOT_ADVERTISED_HOST` | 可选 | NapCat 可访问的服务器 IP、域名或 IPv6；未设完整地址时作为生成器默认值，裸主机默认 `ws://<host>:3004/onebot/v11/ws`。 |
| `COOKIE_SECURE` | HTTPS 部署时设为 `true` | 给登录 Cookie 添加 `Secure` 标记。 |
| `SESSION_STORE_PATH` | 可选 | 直接运行 Node 时保存登录的存储路径，默认 `./data/sessions.json`；Compose 固定为持久卷内的 `/app/data/sessions.json`。 |
| `BOT_SETTINGS_PATH` | 可选 | 指令及回复白名单的服务端存储路径，默认位于会话文件同目录的 `bot-settings.json`；Compose 固定为 `/app/data/bot-settings.json`，保存在同一持久卷。 |
| `PROVIDER_SETTINGS_PATH` | 可选 | 模型供应商配置及 API 密钥的服务端存储路径，默认位于会话文件同目录的 `provider-settings.json`；Compose 固定为 `/app/data/provider-settings.json`，文件权限为 0600。API 密钥不会通过读取接口返回，但会以明文保存在受限服务器文件中。 |

## 安全部署

首次测试可通过端口映射查看页面。正式使用时请更换所有预览默认值，通过 HTTPS/WSS 反向代理暴露服务，并使用防火墙限制管理界面访问。OneBot 访问令牌应由管理员和适配器安全保管，不要写入公开配置仓库。`ONEBOT_HTTP_SECRET` 用于 HTTP 事件签名，与访问令牌用途不同。
