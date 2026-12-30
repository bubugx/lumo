# Pi Roam 与 Pi (ACP) 的 MCP 接入验收

历史验收记录。后续复验与当前使用边界见[对应指南或新记录](pi-roam-2026-12-28.md)；下文保留当日观察结果。

日期：2026-12-27。目标：Lumo 选择 Pi Roam 或独立 Pi (ACP) 时，当前会话的 MCP 能被发现、调用并受到 Lumo 权限控制；桌面内置运行时、官方 CLI 和 ACP 入口共用生命周期清理。

## Pi Roam

官方 Pi Roam 1.12.0 的原生 MCP thing 支持 stdio 和 Streamable HTTP。Lumo 将每个外部 MCP 连接放在独立的 `mcp-proxy` 中，再以临时本地 HTTP 服务注册到 Lumo 创建的私有 Pi Roam 会话。这样保留了 MCP 的环境变量、请求头和旧版 SSE 转接，而不把凭据写入 Pi Roam 全局配置。Pi Roam 会话关闭时，Lumo 删除 MCP thing、关闭上游客户端和本地端口。

使用已保存的 DeepSeek · DeepSeek V4.1 Flash 模型和临时只读探针，逐轮更换随机值：

| 路径 | stdio | Streamable HTTP | SSE | Lumo 审批 | 续聊 |
| --- | --- | --- | --- | --- | --- |
| 桌面包内置 Node / Chord | 通过 | 通过 | 通过 | 3 次逐次确认 | 通过 |
| 同一连接复用 | 通过 | 通过 | 通过 | 3 次逐次确认 | 通过 |
| 官方 `pi-roam` CLI 启动入口 | 通过 | 通过 | 通过 | 3 次逐次确认 | 通过 |

三轮共收到 9 次服务端 `tools/call` 回执，模型每轮返回当前随机值。CLI 入口先读取官方 `paths --json`，定位 Pi Roam 自己的 Node、包目录和 `server.sock`，再使用与桌面包相同的桥接器；不把同名 CLI 当成 `pi-acp`。

## Pi (ACP)

独立 `pi-acp` 的实现会把 ACP `mcpServers` 保存在会话对象，但不传给 Pi RPC。Lumo 为默认 `pi-acp` 启动生成权限为 `0700/0600` 的会话扩展和配置：扩展在 `session_start` 通过 `pi.registerMcpServer` 注册 Lumo MCP，在 `session_shutdown` 关闭转接。Pi 的工具调用确认通过 Pi ACP 的扩展 UI 权限请求转成 Lumo 审批；Pi 的 `~/.pi/agent/mcp.json`、`auth.json` 和全局设置保持不变。

Pi (ACP) 增加了模型无关的配置回归，覆盖扩展加载参数、临时文件权限、stdio/HTTP/SSE 配置、敏感值保留在子进程配置，以及无 MCP 时不改变启动环境。当前环境没有可用的 Pi 模型账号，因此没有声明独立 Pi ACP 的真实模型工具回执通过；需要在配置了 Pi 模型账号的机器上运行实机命令。

## 验证命令

```sh
cargo test --offline --manifest-path apps/desktop/src-tauri/Cargo.toml --lib desktop_agents
cargo test --offline --manifest-path apps/desktop/src-tauri/Cargo.toml --lib pi_mcp
cargo test --offline --manifest-path apps/desktop/src-tauri/Cargo.toml --lib acp
pnpm --filter @lumo/desktop exec vitest run tests/pi-roam-bridge.test.ts tests/pi-roam-mcp.test.ts tests/desktop-agent-resources.test.ts tests/mcp-config.test.ts

# Pi Roam 实机：桌面包、连接复用和官方 CLI 恢复，三类 MCP 都会真实调用。
cargo test --offline --manifest-path apps/desktop/src-tauri/Cargo.toml --lib installed_pi_roam_mcp_desktop_pool_and_cli_restart -- --ignored --nocapture
node scripts/verify-desktop-agent-resources.mjs pi-roam
```

Pi Roam 的实机结果位于 `work/qa/pi-roam-mcp-20261227/results.json`。日志和结果不包含模型密钥或 MCP 认证值。
