# 桌面 Agent 接入指南

能力表按 2026-12-29 已合入的主分支 `3781f1bb` 核对，包含 Kimi 聊天接入 #108、连接状态 #111 和独立验收工具 #112。具体客户端版本、实际入口和账号验收范围见对应指南；主分支能力不代表已发布安装包均已提供。

| Agent | 运行入口与账号归属 | MCP 与资源说明 | 指南与复验 |
| --- | --- | --- | --- |
| Hermes Agent | 原生 `hermes acp` 或兼容桌面运行时，沿用原生账号 | 沿用客户端声明的 ACP 能力 | [使用指南](hermes.md) |
| Cline | 原生 `cline --acp`，按所选供应商借用原生凭据 | 会话私有配置接入 stdio、HTTP、SSE | [使用指南](cline.md)、[MCP 验收](../qa/cline-mcp-2026-12-27.md) |
| Kimi 聊天桌面版 | 完整聊天桌面包的独立桥接，复用聊天版原生账号；旧默认 CLI 线程归入 Kimi Code，Headless 续聊保留原线程和账号环境 | 支持文本、Skill 与原生工具；明确拒绝自定义 MCP，需 MCP 时使用 Kimi Code | [使用与升级指南](kimi.md)、[聊天及旧线程验收](../qa/kimi-chat-2026-12-28.md) |
| Kimi Code | 独立 `kimi acp`，使用 Code 原生登录 | stdio、HTTP、SSE MCP 与 Skill | [使用指南](kimi-code.md)、[当前复验](../qa/kimi-code-2026-12-28.md) |
| Pi (ACP) | 无自定义参数、无独立账号实例的 `pi-acp` 入口，配合官方 npm Pi CLI | 私有扩展注册会话级 stdio、HTTP、SSE MCP；macOS 指定版本的真实账号三轮回执、拒绝与清理已验证 | [使用指南](pi-acp.md)、[账号复验及版本边界](../qa/pi-acp-mcp-2026-12-28.md) |
| Pi Roam | 官方桌面包或 CLI 的默认本地实例，沿用原生账号与模型 | 私有会话注册 stdio、HTTP、SSE MCP，逐次经 Lumo 审批；macOS 已测桌面、复用及 CLI 重启路径 | [使用指南](pi-roam.md)、[当前复验](../qa/pi-roam-2026-12-28.md) |

“找到应用”“协议已连接”“原生已登录”和“实际对话成功”是不同的证据。检测与模型列表不能替代真实账号对话及 MCP 回执；macOS 的已测结果不代表其他平台或任意客户端版本已通过。已合入的连接状态界面保留缺组件的安装项，并将默认原生账号的历史成功对话显示为“对话已验证”，当前未登录或不可用的检测结果仍优先；重新检测成功后清除原生模型缓存，失败时保留。受控浏览器与存储验证见[界面验收](../qa/agent-connections-ui-2026-12-28.md)，该记录不代表真实 Qwen 账号或 CLI 已验收。

独立 CLI 配置、自定义参数和账号实例继续保留。Kimi 聊天与 Kimi Code、Pi Roam 与 Pi (ACP) 使用不同入口，不能因为命令同名或产品相近而互相替代。

维护者的独立[验收工具](../qa/desktop-agent-acceptance-tools.md)已随 [#112](https://github.com/bubugx/lumo/pull/112) 合入（`d32d87e`），可直接在主分支运行；不能将本机模型夹具写成真实账号通过。架构与生命周期约定见[运行时架构](../architecture/desktop-agent-runtimes.md)。历史记录按日期保留，不将旧限制或本机观察写成其他平台的保证。

## 主分支交付与验收边界

2026-12-29 已同步主分支，交付状态如下：

| 依赖 | 主分支状态 | 文档与验收入口 |
| --- | --- | --- |
| [#108](https://github.com/bubugx/lumo/pull/108) Kimi 聊天与旧 CLI 续聊 | 已合入（`82f4ea2`） | 沿用已合入的 [Kimi 指南](kimi.md)与[完整 QA](../qa/kimi-chat-2026-12-28.md) |
| [#111](https://github.com/bubugx/lumo/pull/111) 连接状态与模型缓存 | 已合入（`dd842ba`） | 同步用户指南，沿用[界面及缓存 QA](../qa/agent-connections-ui-2026-12-28.md) |
| [#112](https://github.com/bubugx/lumo/pull/112) 独立验收工具 | 已合入（`d32d87e`），包含父目录路径修复 | [脚本入口与自动批准边界](../qa/desktop-agent-acceptance-tools.md)，可直接在主分支运行 |

独立验收工具已包含当前会话、步骤、单次批准和精确资源限制，以及原始父目录路径段拒绝；本机模型夹具与真实账号复验分别记录。各专属指南及已合入 QA 文件沿用功能 PR 的最新内容，不重复维护较旧副本。功能合入、协议回归及夹具通过都不能扩大真实账号和平台验收范围。
