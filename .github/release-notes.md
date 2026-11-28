# 樱花猫 v0.0.1

- OneBot 11 控制台：机器人状态、消息与媒体预览、实时运行日志、NapCat 接入教程。
- 服务端持久化机器人指令、回复白名单与模型供应商配置。
- 供应商按需选择和编辑，支持 OpenAI、Claude、NewAPI、自定义网关及其他兼容服务。
- 浅色、深色、跟随系统主题和移动端适配。
- 系统版本检测、Docker 手动更新与可选自动更新；更新前备份配置，健康检查失败自动回滚。

Docker 镜像：

```text
ghcr.io/linjianyan0229/cherry-blossoms:v0.0.1
ghcr.io/linjianyan0229/cherry-blossoms-updater:v0.0.1
```

镜像支持 linux/amd64 与 linux/arm64。参考 README 的发布版部署步骤启动；自动更新默认关闭，可在「系统更新」页面启用。

本项目不包含 QQ 登录器或自动回复推理引擎；需要已登录的 OneBot 11 适配器。
