# OpenCode macOS 桌面包检测修复

日期：2026-12-29。首次复现基于主分支 `2ff50d8e`，修复随后同步主分支 `dd842ba0` 并重新验证，本机安装包为 `/Applications/OpenCode.app`，版本 `2.6.7`；PATH 中没有独立 `opencode` CLI。

## 原因与修复

原有 OpenCode 桌面包检测仅接入 Windows 的专用安装布局。macOS 桌面包实际提供 `Contents/Resources/opencode-cli`，但共享运行时的默认 Agent 和候选目录没有注册 OpenCode，导致安装包存在时仍返回 `installed: false`。

macOS 默认 OpenCode 连接现在通过共享发现流程检查 `~/Applications/OpenCode.app` 和 `/Applications/OpenCode.app`，保留独立 CLI 优先。检测、模型发现和任务启动沿用同一套入口准备逻辑，参数仍为 `acp`。只有默认命令、协议、参数、空环境覆盖及无独立账号实例的连接参与自动回退；显式配置继续使用原入口。

候选必须有桌面程序标记及可执行的包内 CLI，私有入口不能通过符号链接越出安装包。检测执行真实 ACP `initialize`，不会创建会话或请求模型。检测通过仅返回原生入口已连接及 `readiness: unknown`，不代表账号或模型访问已验证。Windows 专用发现和启动路径没有修改。

## 验证

新增的本机安装回归在修复前返回 `installed: false`，修复后使用同一 OpenCode 安装包通过：检测到包内 CLI，且任务准备选中相同的规范路径、保留 `acp` 参数。

OpenCode 相关原生筛选共 7 项通过，包含 5 项新增隔离回归、1 项显式运行的本机安装检查及已有模型变体回归。隔离用例覆盖中文及空格路径、仅 ACP 初始化、缺组件、无执行权限、ACP 不兼容、用户安装不完整时回退完整系统安装、符号链接边界、独立 CLI 优先和自定义配置隔离。

共享桌面运行时筛选 29 项通过、8 项按配置跳过；CLI 安装探测筛选 6 项通过、1 项按配置跳过。全仓 `pnpm run check`、`pnpm test` 以及启用桌面特性的 Rust 编译检查通过，桌面端为 211 个测试文件、1741 项测试。本次不以 macOS 结果代替 Windows 实机验证，也不验收真实模型对话。

复跑本机安装检查（需要已安装的 OpenCode 桌面包）：

```sh
cargo test --offline --locked --lib --no-default-features --manifest-path apps/desktop/src-tauri/Cargo.toml installed_opencode_desktop_detects_and_prepares_the_same_acp_entry -- --ignored --nocapture
```

隔离回归使用 `opencode` 过滤器，默认不执行需要本机安装的忽略项。
