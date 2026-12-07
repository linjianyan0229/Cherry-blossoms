# 樱花猫 v0.0.2

- **全新 Web UI 与动效重构**：推出「和纸朝雾 / 夜樱星台」双主题观测台工作空间，改用顶部毛玻璃浮动命令导航栏、双栏登录展亭、非对称工作台观测布局、遥测日志终端与机器人设置工作室，全站动效支持 `prefers-reduced-motion` 无障碍降级。
- **私聊自动回复（默认关闭）**：支持真实私聊文字、引用及常见媒体消息类型说明，支持 OpenAI / Responses、Anthropic、Gemini、Ollama、Azure 与 AWS Bedrock，服务端强校验用户白名单与账号绑定。
- **完整供应商目录与模型能力**：内置 619 个供应商与协议预设，支持多实例独立配置、API 凭据只写不回显、供应商确认能力解析（上下文窗口、最大输入/输出、思考、识图、工具调用、音频输入）与独立标注的 `models.dev` 目录参考。
- **消息与模型搜索及前端按需分包**：工作台消息支持关键词与会话类型筛选，模型列表支持名称/ID 筛选；运行日志、机器人设置与系统更新页面按需加载，主包体积大幅缩减。
- **统一共享选择控件与双主题守卫**：全站下拉框统一使用 `AppSelect`，所有颜色通过 `frontend/themes.css` 语义变量管理。

Docker 镜像：

```text
ghcr.io/linjianyan0229/cherry-blossoms:v0.0.2
ghcr.io/linjianyan0229/cherry-blossoms-updater:v0.0.2
```

镜像支持 `linux/amd64` 与 `linux/arm64`。参考 README 的发布版部署步骤启动或通过「系统更新」页面更新；自动更新默认关闭。

本项目不包含 QQ 登录器；真实使用需要已登录的 OneBot 11 适配器（如 NapCat）。
