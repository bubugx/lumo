# Pi (ACP) 会话级 MCP

Pi (ACP) 使用独立的 `pi-acp` 适配器，和官方 Pi Roam 是两个连接。默认 Pi 连接使用 MCP 时，Lumo 为该进程生成临时扩展与配置，将 stdio、HTTP、SSE 服务器桥接为会话内的 MCP 服务。需要官方 npm 安装的 `@earendil-works/pi-coding-agent` 及 Node.js。

工具调用通过 Pi 原生确认界面转为 Lumo 审批；拒绝的调用不会到达工具后端，等待审批时关闭连接也不会执行工具。连接复用时继续使用原配置，关闭后重新生成私有配置，并使用原生线程 ID 恢复历史。临时目录随连接退出清理，不修改 Pi 的全局 MCP 或账号文件。带自定义参数、使用其他命令名或独立账号的连接保留其原有行为；官方 `pi-acp` 和 Pi CLI 的路径可显式指定。

已在 macOS 的 Pi `1.12.0` 与 pi-acp `0.0.36` 上使用真实账号验证三轮 stdio、HTTP、SSE MCP 回执、拒绝授权和退出清理，详见[验收记录](../qa/pi-acp-mcp-2026-12-28.md)。

验证命令：`cargo test --offline --locked --lib --no-default-features --manifest-path apps/desktop/src-tauri/Cargo.toml -- pi_mcp`，以及桌面 `desktop-mcp-proxy.test.ts`。实机验收显式运行 `installed_pi_acp` 过滤器并传入 `--ignored --nocapture --test-threads=1`，使用现有原生账号。
