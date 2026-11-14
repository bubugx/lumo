# Kiro CLI

Lumo 内置 Kiro CLI Agent，启动命令为 `kiro-cli acp`，通过现有 ACP 通道接收流式回复、工具调用、审批和取消请求。首次使用须按 [Kiro 官方安装指南](https://kiro.dev/docs/cli/)安装 CLI，并在终端执行 `kiro-cli login` 完成账号授权。之后在 Lumo 的 Agent 设置中重新检测，并选择 Kiro CLI。

Lumo 不会代替用户登录 Kiro。找不到命令时，可在 Agent 配置中设置 `kiro-cli` 的完整可执行文件路径。模型及权限功能以安装版本通过 ACP 宣告的能力为准；当前不强制使用 CLI V3，也不传入 `--auth-method=client`，登录凭据由 Kiro CLI 管理。

依据：[Kiro ACP 文档](https://kiro.dev/docs/cli/acp/)、[CLI V3 ACP 迁移说明](https://kiro.dev/docs/cli/v3/acp-migration/)。本地验证覆盖内置配置、执行请求和通用 ACP 协议测试；当前机器未安装/登录 Kiro，尚未进行真实 Kiro 云端任务验收。
