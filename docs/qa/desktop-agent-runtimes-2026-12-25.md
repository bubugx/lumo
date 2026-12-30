# 桌面 Agent 运行时接入验证

历史验收记录。后续复验与当前使用边界见[对应指南或新记录](../agents/README.md)；下文保留当日观察结果。

环境：macOS ARM64，分支 `feat/agent-desktop-runtimes`。从 `origin/main` 的 `e2ad46d` 开始，交付前更新到主线 `503f090`，保留本轮期间合入的 Windows 窗口恢复与插件示例修复。

## 发行包实测

| Agent | 实际取得的分发 | 本机结果 | Lumo 接入方式 |
| --- | --- | --- | --- |
| Pi (ACP) | Pi Roam 1.10.0，构建 202612211633 | 桌面包包含 Node 26.15.1 和 `@earendil-works/pi-roam`；其命令是 `pi-roam`，没有 `pi-acp` 或 Pi coding-agent CLI | 保留现有 `pi-acp` + Pi CLI 安装；检测到 Pi Roam 时说明产品及协议差异，不把 GUI 标记为可用的 ACP Agent |
| oh-my-pi | 官方 ARM64 独立程序 19.8.14 | SHA-256 与官方发行元数据一致；`--version`、`omp acp` 的 ACP v1 初始化通过 | 沿用原生 ACP 和既有 CLI 安装管理；独立程序不需要 Bun |
| Hermes Agent | 官方 Hermes Agent 桌面版 1.1.1，bundled 分发 | 包内包含 Python 3.14.9、`bin/hermes`、`bin/hermes-acp` 和 ACP extra；内置 `hermes acp` 初始化通过 | macOS 从标准 Applications 目录复用桌面内置运行时，传递桌面使用的工具目录环境；保留已有 CLI 优先级 |
| Cline | 官方桌面版 0.0.52，内置 CLI 3.0.77 | updater 发行包签名验证通过；内置 `cline-cli --version`、`cline-cli --acp` 的 ACP v1 初始化通过 | macOS 直接复用 `Contents/MacOS/cline-cli`；增加 Windows 默认安装路径及 Linux 系统路径发现 |
| Kimi | 官方 Kimi Code ARM64 独立程序 2.11.0 | SHA-256 与官方 manifest 一致；`--version`、`kimi acp` 的 ACP v1 初始化通过 | 沿用原生 ACP；补充 `~/.kimi-code/bin` 自动发现，保留旧 CLI 及自定义入口 |

Cline、Hermes、OMP、Kimi 的实际初始化响应均声明 `loadSession: true`。本次不新增通信协议；ZCode 的 app-server 协议保持原实现。

Pi Roam 提供自己的本地服务和 API，配置与运行时也不同于 Pi coding-agent。此次不把它替换为现有的 Pi (ACP)。Kimi 的验证对象是仓库现有 Agent 对应的 Kimi Code；没有把 Kimi 聊天产品的安装状态当作 Kimi Code 可用证据。OMP 当前官方分发为终端程序，未找到可核实的独立官方 GUI 分发。

## 本机安装及副作用

- Cline、Hermes Agent、Pi Roam 已放入当前用户的 `~/Applications`，没有覆盖原有应用。
- OMP、Kimi 的已校验程序与原始官方安装包保留在 `/private/tmp/lumo-agent-desktop/`；没有写入全局 PATH 或修改 Shell 配置。
- Hermes 自身首次运行会注册 `~/.local/bin/hermes`、`hermes-acp`、`hermes-agent` 符号链接。本轮从临时挂载目录运行时产生的链接已精确移除；最终链接由已安装客户端重新生成，指向 `~/Applications/Hermes Agent.app`，不依赖临时挂载。
- Cline、Hermes、Kimi 的 ACP 初始化使用临时配置目录；OMP 按程序默认将内置本机组件释放到 `~/.omp` 缓存。没有复制用户模型凭据、创建会话或发起模型请求。
- Cline 原始 updater 包的 minisign 发行签名通过。该版本 `.app` 的 macOS `codesign --verify --deep --strict` 检查报告 arm64 签名无效；没有重签名或修改客户端，已实测的对象为其中可启动的 CLI，GUI 登录未验收。

## 实现检查

- 只有默认内置 Agent 的命令、参数和协议完全匹配时才参与桌面回退；独立账号实例和自定义命令不被改写。
- 现有 CLI 优先；单测覆盖五个 Agent 的 CLI 优先级和自定义路径失效时不能回退。
- 路径包含空格和中文时使用参数数组启动，不拼接 Shell 命令。
- 不完整桌面安装、不可执行入口和指向应用目录以外的入口均被拒绝；继续尝试后续完整安装。
- 桌面探测使用实际 ACP 参数初始化协议，不以 `--version` 成功代替协议检查；不创建会话或调用模型。
- 模型发现、任务派发和默认账号登录共同使用运行时准备逻辑；Hermes 环境保留明确的用户覆盖。
- 管理页面对桌面组件失败统一显示独立 CLI 安装入口，可同时展示多个 Agent 的失败提示；原有 ZCode 引导保留。

## 已通过的验证

本机沙箱不允许 Swift 写默认全局缓存，涉及 Swift 的测试使用：

```sh
export SWIFT_MODULECACHE_PATH=/private/tmp/lumo-agent-desktop/swift-cache
export CLANG_MODULE_CACHE_PATH=/private/tmp/lumo-agent-desktop/clang-cache
```

| 检查 | 结果 |
| --- | --- |
| `cargo test --offline --manifest-path apps/desktop/src-tauri/Cargo.toml --lib desktop_agents` | 6 项通过；1 项依赖安装包的集成测试默认忽略 |
| `cargo test --offline --manifest-path apps/desktop/src-tauri/Cargo.toml --lib cli_install::probe` | 5 项通过；1 项子进程测试入口按设计忽略 |
| `cargo test --offline --manifest-path apps/desktop/src-tauri/Cargo.toml --lib agent_discovery_tests` | 4 项通过 |
| `cargo test --offline --manifest-path apps/desktop/src-tauri/Cargo.toml --lib acp` | 13 项通过，包含进程复用、恢复历史隔离与 ACP 初始化回归 |
| `LUMO_QA_DESKTOP_AGENT=cline cargo test --offline --manifest-path apps/desktop/src-tauri/Cargo.toml --lib desktop_agents::tests::installed_desktop_uses_the_same_entry_for_detection_and_launch -- --ignored --nocapture` | 已安装 Cline 桌面包的生产探测与启动入口通过 |
| 上一条命令将 Agent 改为 `hermes` | 在清除本轮临时 CLI 链接后，已安装 Hermes 桌面包的生产探测、启动入口、环境变量保留与内置工具目录检查通过 |
| `pnpm --filter @lumo/desktop run check` | 通过 |
| `pnpm --filter @lumo/desktop test` | 180 个测试文件、1519 项通过 |
| `pnpm --filter @lumo/desktop run build` | 通过；存在项目原有的分块大小及混合静态/动态导入提示 |
| 修改文件的 ESLint、Prettier、Rustfmt 与 `git diff --check` | 通过 |

## 验收边界

本轮已验证真实官方发行包的组件启动与 ACP 协议，以及 Lumo 的默认客户端回退、CLI 优先级和现有会话恢复实现的回归。没有使用五个供应商的真实登录账号或模型凭据，因此**未验收真实模型回答、付费模型访问、供应商真实会话的跨进程重启续聊**。ACP 声明支持加载会话不等同于这些验收已经完成。

Windows 和 Linux 的 Cline 桌面路径来自官方分发约定，尚未在对应系统实机测试。Hermes 此次自动扫描桌面内置运行时的实现范围是 macOS；其他系统继续保留 CLI、客户端注册的命令入口和手动配置方式。自定义客户端安装目录也保留手动配置。

## 主要来源

- [Cline 桌面分发说明](https://github.com/cline/cline/blob/main/apps/examples/desktop-app/README.md)、[内置 externalBin 声明](https://github.com/cline/cline/blob/main/apps/examples/desktop-app/src-tauri/tauri.conf.json)、[ACP 入口](https://github.com/cline/cline/blob/main/docs/usage/acp.mdx)、[本次桌面发行](https://github.com/cline/cline/releases/tag/desktop-v0.0.52)。
- [Hermes 桌面下载](https://hermesagent.com/desktop)、[桌面 payload 解析](https://github.com/NousResearch/hermes-agent/blob/main/apps/desktop/electron/payload-backend.ts)、[内置启动脚本生成](https://github.com/NousResearch/hermes-agent/blob/main/scripts/build/launchers.py)、[ACP 使用说明](https://github.com/NousResearch/hermes-agent/blob/main/apps/docs/content/en/user-guide/features/acp.md)。
- [Pi 官方下载](https://pi.dev/download)、[Pi Roam 运行时说明](https://github.com/earendil-works/pi/blob/main/apps/roam/README.md)、[pi-acp 的实际依赖与协议](https://github.com/svkozak/pi-acp#prerequisites)。
- [oh-my-pi 官方 README](https://github.com/can1357/oh-my-pi#readme)、[独立程序安装脚本](https://github.com/can1357/oh-my-pi/blob/main/scripts/install.sh)。
- [Kimi Code 官方 README](https://github.com/MoonshotAI/kimi-code#readme)、[ACP 说明](https://moonshotai.github.io/kimi-code/en/reference/kimi-acp)、[官方独立程序安装脚本](https://code.kimi.com/kimi-code/install.sh)。
