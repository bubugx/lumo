# Kimi Code

**Kimi Code**。Kimi Code 是独立于 Kimi 聊天版的开发者 Agent。Lumo 会优先使用本机已有的官方 `kimi` CLI（包括 `~/.kimi-code/bin/kimi`），通过 `kimi acp` 连接；没有时可在「安装管理」中安装官方 Kimi Code CLI，支持官方安装脚本、npm 隔离安装和 Homebrew。Kimi Code 的 ACP 声明支持 MCP，Lumo 会传入 stdio、HTTP/SSE MCP，并继续提供 Skill 的显式选择和目录发现。首次使用需要在 Kimi Code 中完成登录；未登录时会显示认证提示，不会误报为 MCP 配置失败。
