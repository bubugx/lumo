# Provider 适配器拆分验收

日期：2026-11-07。范围为 Codex、Claude Code、ACP、ZCode 的协议边界和现有行为保持。

## 结构与行为

`apps/desktop/src-tauri/src/engine.rs` 负责进程及 stdio 生命周期、通用 RPC、取消、授权所有权、凭据遮蔽和持久事件发布。`providers/` 中的 `ProviderAdapter` 实际用于启动环境与参数、模型配置、运行、目录、额度、事件解码、审批响应编码及实时控制。接口层的引导和原生目标操作通过引擎调用适配器，不再直接编码 Codex 请求。

能力声明用于拒绝不支持的操作。ACP 自定义供应商配置、非 Codex 原生目标在启动 CLI 或本地模型网关之前返回明确错误；不支持的实时控制不会误结束正在运行的轮次。Cursor 的快速模型目录和启动模型参数属于 ACP 适配器策略。

## 自动与真实 CLI 验证

| 检查 | 结果与证据 |
| --- | --- |
| Rust 全量 | 138 项通过、13 项忽略、无失败；`work/agent-install-research/provider-adapters-rust-tests.log` |
| 协议测试 | Codex、Claude、ACP、ZCode 的运行、附件、审批、恢复和控制协议回归通过；全量日志包含这些测试 |
| Claude 自定义模型 | 实际安装的 Claude Code 连接本机模拟 OpenAI Chat 服务，完成模型请求、真实 shell 工具和工具结果回传；`provider-adapters-real-claude.log` |
| Codex 自定义模型 | 实际安装的 Codex 完成同样的模型与工具闭环；`provider-adapters-real-codex.log` |
| Claude 错误处理 | 本机服务返回 401 和 500 时均在两次请求后明确失败，未无界重试；`provider-adapters-real-claude-errors.log` |
| 原生恢复回归 | 真实 WebKit + SQLite + CLI 子进程，崩溃后不重跑任务、用量不重复、原生会话 ID 保留；`provider-adapters-recovery-native.log` |
| 原生浮窗回归 | 实际 PTY、网页与插件实例复用、来源和差异、独立开关、响应式及页面生命周期通过；`provider-adapters-execution-float-native.log` |
| 整工作区 | `pnpm check`、`pnpm test`、`pnpm build` 通过；`final-workspace-{check,tests,build}.log` |

真实 CLI 测试使用隔离配置及本机模拟密钥，不使用真实上游账号额度。测试耗时包含本机模拟模型的结果，不能用于声称线上模型连接延迟已经从 8–9 秒降低到该数值。13 个被忽略的测试不能一并计为真实环境已通过；上述三项额外使用显式环境变量单独运行。

## 未完成部分

适配器拆分之后已接入 Codex / Claude Code 独立账号实体和目录隔离，详见 `provider-instances-2026-11-07.md`。随后完成的连接/轮次分离及 Codex / Claude 空闲复用见 `connection-pool-2026-11-07.md`，包含真实 CLI 冷热计时与原生进程/工具/TTL 验收。ACP / ZCode 暂不复用。宿主队列/目标/循环/团队调度、安全检查点、代码托管工作台和 OAuth 外部 MCP 仍按整体实施表继续。
