# 复用桌面 Agent 运行时

各接入的使用说明见 [Agent 指南](../agents/README.md)。以下已实现路径按 2026-12-29 主分支 `3781f1bb` 核对，包含已合入的 Kimi 聊天 #108、连接状态 #111 和独立验收工具 #112。具体客户端、版本与实测边界以各 Agent 的日期验收记录为准。

## 已合入的运行时路径

Pi (ACP)、oh-my-pi、Hermes Agent、Cline 和 Kimi Code 使用各自的原生协议入口。在没有独立 CLI 时，Cline 与 Hermes 可复用兼容桌面包内能独立启动的 Agent。Pi Roam 使用专属本地服务桥接，Kimi 聊天使用独立的原生控制接口桥接。ZCode Protocol 只用于 ZCode，不作为通用桌面协议。

- 支持 CLI 回退的连接优先使用兼容的独立 CLI，保留安装管理和自定义命令、参数、环境变量。Kimi Code 使用官方 `kimi acp` 入口；默认 Kimi 聊天连接只选择聊天桌面运行时，不因同名 CLI 改用 Code。
- 只有默认内置 Agent 配置参与客户端自动探测；自定义路径或参数不被替换。
- 探测和实际对话、模型发现、账号设置使用相同的运行时选择逻辑。
- 对桌面运行时验证 ACP `initialize`，不在检测中创建会话或请求模型。检测成功不代表账号或模型已就绪。
- 通过现有 ACP 会话能力完成对话与续聊；不伪造不受支持的会话恢复。
- 取消 ACP 任务先发送 `session/cancel`，有限等待原生执行器结束，再关闭本地连接；连接可能只是共享桌面后台服务的 viewer。
- Cline 的 API Key 供应商配置在子进程启动时借用，不将密钥添加到可持久化的 `Agent` 或 `RunRequest`；配置变化使空闲连接失效，借用的密钥参与现有输出脱敏。
- Cline 的多个 API Key 供应商各自通过原生 ACP 读取模型目录，模型标识携带供应商信息，启动时按所选模型读取对应凭据；传给 Cline 的模型标识去除 Lumo 的供应商前缀。重新检测成功后清除模型缓存，失败时保留。旧的无供应商模型选择需要重新确认，避免同名模型切换到其他供应商。
- Cline 的 MCP 使用原生配置入口：启动前将 Lumo 服务合并到独立的 `cline_mcp_settings.json`，通过 `CLINE_MCP_SETTINGS_PATH` 指向该文件，并设置 `CLINE_SESSION_BACKEND_MODE=local`。Cline 3.0.77 的 ACP 保存但不消费 `mcpServers`，已有 Hub 也不继承新子进程的环境；因此此路径的 ACP 会话参数不重复携带 MCP。stdio 使用会话工作目录，HTTP 映射为 `streamableHttp`，SSE 保持原样。桌面内置和独立 CLI 共用这条启动链路。
- Cline 原生 MCP 配置只读合并，同名项以 Lumo 配置为准；临时目录与文件在 Unix 上分别使用 `0700`、`0600`，每个进程单独创建，随子进程退出清理，池化期间保持有效。原生 MCP 文件参与连接指纹，配置变化使空闲进程失效。认证头及敏感环境变量加入输出脱敏。原生配置无效时返回明确错误，不把 MCP 静默丢弃当作成功。
- 缺少运行时、协议不兼容或客户端仅连接云端时，保留明确的独立 CLI 安装引导。
- Kimi Code 使用官方 `kimi acp`，优先复用 `~/.kimi-code/bin/kimi` 或 PATH 入口；安装方式与 Node 依赖按当前安装目录定义选择。ACP 声明 HTTP/SSE MCP 能力，Lumo 传入当前 MCP 与 Skill 资源，认证失败保留为明确的登录提示。聊天版桥接的自定义 MCP 拒绝路径见下方独立约定。
- Pi Roam 是独立的 `pi-roam` 内置连接；保留旧 `pi` / `pi-acp` 配置，旧快照按现有目录补齐机制加入新入口。它固定使用官方桌面包或官方 CLI 的 Node 和 Chord 合约，不能将同名 `pi-roam` CLI 当成 `pi-acp` 程序。适配 1.10.x 和 1.12.x 默认本地实例；包内路径必须留在安装根目录内。
- Pi Roam 通过仅本机用户可访问的 `server.sock` 查询状态并请求官方一次性 owner sign-in，使用原生签发的 bearer 连接 `/chord`。不读取或解密原生凭据。会话结束注销本次临时登录，不停止共享后台；探测与正常退出都给桥接进程有限的清理时间。
- Pi (ACP) 的 `pi-acp` 可能只保存而不消费 ACP `mcpServers`。默认入口通过临时 Pi 扩展在 `session_start` 使用 `pi.registerMcpServer` 注册 Lumo MCP，在 `session_shutdown` 关闭；扩展和转接配置使用私有目录，Pi 的全局 `mcp.json`、认证和模型设置不被修改。

- Pi Roam 检测和模型发现只读：使用 `SessionModels` 与原生模型选择器相同的只读目录描述符；默认模型来自 `SessionDefaultsKind`。ACP 会话先保留逻辑标识，首次 prompt 才通过 `Workspace.makeWorkspace` 创建私有会话，并通过 `AgentConversation` 发送、观察和原生 abort。Lumo 的本地标识映射保留工作目录和原生 workspace，用于跨进程续聊，拒绝路径穿越与工作目录改变。
- Pi Roam 的取消完成需要原生 Stop 确认且运行状态变为空闲；会话目录更新不改变连接身份。
- Pi Roam 仅转发当前 turn 的条目和流式增量，使用条目边界及稳定消息时间防止旧历史重放和部分输出重复。原生工具状态映射为 ACP 更新；Lumo 注入的 MCP 由临时本地转接注册到私有会话，支持 stdio、Streamable HTTP 和 SSE，工具调用逐次通过 ACP 权限确认，连接关闭时删除临时 MCP。桌面包和官方 CLI 共用此桥接器。
- 使用实际发行包记录本机验证结果，区分版本检查、ACP 握手、真实模型对话和跨进程恢复。

## 已合入的 Kimi 聊天与连接状态约定

Kimi 聊天版已随 [#108](https://github.com/bubugx/lumo/pull/108) 合入，具体版本及证据见[聊天和旧线程 QA](../qa/kimi-chat-2026-12-28.md)：

- Kimi 聊天桌面版通过安装包内置 Node 和官方 `kimi-daimon` 启动器连接 `fd-rpc-only` 控制接口，再由 Lumo 的独立运行脚本适配为 ACP。仅验证完整的 Kimi 聊天安装包；不依赖哈希命名的私有 JS 模块。检测执行原生只读 RPC，不创建会话或请求模型。
- Kimi 使用桌面配置中的模型和凭据；配置变化使空闲连接失效。凭据仅在桥接子进程内读取并参与所有 ACP 输出脱敏，临时副本和原生生成的模型配置在退出时清理。持久会话与桌面会话隔离，稳定路径保留原生历史，连接锁阻止同时接管同一会话。工具权限逐次通过 ACP 确认；仅声明已实现的文本与原生恢复能力。
- Kimi 桥接进程退出时等待原生后台结束并清理临时配置；生产引擎和检测流程均为此保留有限的退出时间，超时继续使用进程终止兜底。
- Kimi 在新建或恢复会话时，针对不支持的 MCP 返回携带 `data.mcpServer` 的结构化错误。现有 ACP 可选服务流程据此逐项跳过并提示，自动附带的 `lumo_tools` 不会阻断普通对话；返回此错误前不修改原生会话状态。
- 聊天版明确拒绝自定义 MCP，不能借用 Kimi Code 的三种 MCP 回执作为聊天版证据。原生账号与模型仍由 Kimi 聊天应用管理。
- 桌面初始化与快照恢复将旧默认 `kimi acp` 线程迁移到 Kimi Code，保留原线程、模型、权限和账号环境。直接启动 Headless Host 时，原生准备层也按当前续聊键下的旧 CLI ID 选择 Code，保留原 `resumeId` 与账号环境；显式配置、`kimi-desktop:` 线程和新聊天保持各自归属，冲突处理见 [Kimi 指南](../agents/kimi.md)。

连接状态与缺组件展示已随 [#111](https://github.com/bubugx/lumo/pull/111) 合入：缺组件安装保留产品名和说明，补齐前阻止启动与模型发现；成功的默认原生对话可提供历史验证证据，当前未登录或不可用状态仍优先。重新检测成功后清除内存与持久模型缓存，失败时保留；后续模型发现重新写入目录。[界面 QA](../qa/agent-connections-ui-2026-12-28.md)记录的是受控 IPC 下的生产组件及存储验证，不代表真实 Qwen 账号或原生 CLI 验收。

## 已合入的验收工具

独立验收脚本已随 [#112](https://github.com/bubugx/lumo/pull/112) 合入（`d32d87e`），可直接在主分支运行。本机模型夹具与真实账号必须分开记录，权限处理限于当前会话、当前步骤、单次批准与本次精确临时资源；父目录路径修复在规范化前拒绝原始 `..` 路径段，并覆盖单文件和批量读取回归。[脚本入口、自动批准边界与复验记录](../qa/desktop-agent-acceptance-tools.md)保留了权限决定日志说明及 Cline 真实账号验收范围。

## 实现与验证顺序

1. 下载官方发行资料和本机适用的发行包，核实每个客户端内置的入口和配置归属。
2. 在 Rust 启动层添加必要的原生运行时发现，复用现有 ACP 和子进程生命周期管理。
3. 将发现结果用于检测、模型发现、任务启动与账号入口，并保留安装兜底。
4. 覆盖路径优先级、自定义配置隔离、不完整安装、协议不兼容和子进程清理；运行桌面类型检查、相关测试与构建。
5. 在 `docs/qa/` 记录实际测试版本、命令、结果和未能验证的项目。

代码遵循现有 Rust 模块、`Agent` 配置和 `Detection` 返回格式；Kimi 原生控制接口通过运行脚本桥接到现有 ACP 引擎，不添加项目依赖。原生测试放在对应模块中，脚本协议与生命周期测试沿用 Vitest。

```sh
cargo test --offline --manifest-path apps/desktop/src-tauri/Cargo.toml --lib desktop_agents
cargo test --offline --manifest-path apps/desktop/src-tauri/Cargo.toml --lib cli_install::probe
pnpm --filter @lumo/desktop run check
pnpm --filter @lumo/desktop test
pnpm --filter @lumo/desktop run build
git diff --check
```

不修改现有外部客户端的模型凭据、Shell 配置或自动更新逻辑。登录受阻时，交付已完成的探测与协议验证，明确列出真实模型验收边界。
