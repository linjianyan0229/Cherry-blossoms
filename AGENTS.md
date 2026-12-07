# 项目协作规则

开始新会话或修改界面前，先阅读 [ONEBOT11_RULES.md 的界面主题约定](./ONEBOT11_RULES.md#界面主题约定) 和 [DOCKER_TEST_NOTES.md 的主题改动验收](./DOCKER_TEST_NOTES.md#主题改动验收)，再处理任务。

- 页面同时支持 `light` / `dark`，偏好为 `light` / `dark` / `system`，默认跟随系统。以 `html[data-theme]` 和对应 `.dark` 类表达实际主题，沿用 `onebot-console.theme` 存储键及现有主题状态模块。
- 所有界面颜色使用 `frontend/themes.css` 的语义变量。新页面、组件和补丁不得新增十六进制、`rgb/rgba`、`white/black` 等固定界面颜色，也不得另建局部暗色调色板；需要新语义色时在中央主题中同时定义明暗值。
- Element Plus 的主题变量统一在全局映射。登录页、工作台、运行日志、接入配置、设置页、终端、原生表单及 Teleport 弹层均须跟随同一主题，不单独保留浅色或深色外观。
- 主题改动保留预加载恢复、持久化、跨标签同步和系统偏好联动，并完成规则文档中的双主题及窄屏验收。未运行的测试和未部署的结果不得写成已通过。
- 所有下拉选择统一使用 `frontend/components/AppSelect.vue`，外观只在全局 `frontend/dropdowns.css` 维护；新页面不得直接使用原生 `<select>`、`el-select` 或单独实现选择菜单。通过 `options`（`value` / `label`，可选 `description` / `icon` / `disabled`）、`v-model`、必填 `aria-label` 和可选 `filterable` / `compact` 配置，禁止页面覆盖组件内部或弹层样式。详细要求见 [下拉框全局约定](./ONEBOT11_RULES.md#下拉框全局约定)。

协议、鉴权与媒体边界以 [ONEBOT11_RULES.md](./ONEBOT11_RULES.md) 为准；部署、既有 SSH 信息及生产页面由用户自行检查的流程以 [DOCKER_TEST_NOTES.md](./DOCKER_TEST_NOTES.md) 为准。
公开仓库的部署文档不包含实际 SSH 信息；本机既有连接信息、生产地址及历史验收记录保存在 `.private/DOCKER_TEST_NOTES.md`，远端部署前读取该本地文件，禁止将 `.private`、`.env` 或持久化数据上传 GitHub。
远端测试部署固定使用宿主机 `3001` 映射容器 `3003`。项目源码、持久数据、更新备份，以及 Docker/containerd 的镜像、容器和缓存统一落在 `/data` 数据盘，不使用系统盘保存这些数据；部署前后检查实际挂载、Docker Root Dir、containerd root 与两盘可用空间。容器日志设置轮转，迁移先停服务并备份，验证健康与数据保留后才清理系统盘旧副本，禁止删除仍在使用的卷或镜像。具体步骤见 `DOCKER_TEST_NOTES.md`。

- 机器人指令和白名单使用服务端持久化配置，发送接口必须执行当前规则，不能只在页面隐藏或禁用按钮。配置规则后，回复必须关联当前账号真实收到的消息，禁止用客户端自报的群号、用户号或模拟事件绕过限制。新增回复入口须沿用同一校验。
- 供应商配置使用服务端 0600 持久化文件；API Key 只写入不回显，不进入浏览器存储、日志或读取 API。模型获取必须由管理员显式触发，限制请求地址、超时、响应体和条目数；供应商未明确返回的上下文窗口、最大输入 token、思考和识图能力保持未知，不根据模型名猜测，并将上下文窗口与最大输入分开展示。经用户确认，models.dev 数据可在同次操作中获取，但须独立标注为参考、保存来源、供应商确认值优先，不覆盖未知态或用于运行时能力判断，不向参考目录发送接口地址和凭据。
