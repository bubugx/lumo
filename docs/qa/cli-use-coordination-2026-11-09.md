# CLI 安装与查询、登录协调验收

本批修复安装与已有模型查询、额度查询、账号登录之间的反向竞态。此前单次“当前未安装”检查不能保护检查后启动的进程；更新也可能在账号 PTY 仍使用 CLI 时开始。

## 实现

`installations::CliUse` 按 CLI Agent 身份维护内存计数，与安装任务登记共用目标状态锁；多个读操作可以并行，全部读许可释放前不能登记安装。同名插件和其他 Agent 的操作独立。模型及额度查询的许可由宿主任务持有，丢弃 IPC 等待者不结束实际查询；查询结束关闭连接，等待进程退出后才释放许可。登录许可转交 PTY 线程，正常退出或用户关闭终端后收割实际进程才释放。可失败的 PTY 端口初始化在启动子进程之前完成。

Cursor 仍使用轻量的直接模型目录命令；stdout/stderr 各限 1 MiB，保留 12 秒上限。超时显式终止并等待进程，而非只丢弃输出 future。Unix 使用独立进程组，并在收集管道结束前保持组长未收割，避免在 PID 可能复用后发送进程组信号。此改动没有增加模型、账号或网络探测步骤。

CLI 安装管理在接纳被拒绝时查询持久回执：宿主确认没有创建任务才移除准备进度，显示原始错误并允许重试。实际失败任务及无法确认的通信错误仍保留进度/诊断入口，不把请求失败当作后台工作已经停止。

## 证据

- `cli-use-unit-current.log`：安装生命周期 6 项通过，包括同 Agent 多读者/安装互斥、其他 Agent 与插件隔离、取消清理期间保护，以及 IPC 等待者取消后许可仍由操作持有。
- `cli-use-rust-regression-current.log`：完整 Rust **454 通过、27 项显式忽略、0 失败**，文档测试通过。Cursor 真实本机子进程超时后检查 PID 不存在、输出大小限制通过。
- `cli-use-homebrew-native-final.log` / `homebrew-native-result.json`：实际 macOS WebKit、生产 `CliManager`、原生 IPC、Homebrew 协议受控子进程。模型及额度查询期间拒绝更新、登录期间拒绝更新、其他 Agent 查询成功；协议查询返回前子 PID 已退出；PTY 自然退出及关闭回收通过；Cursor 直接目录成功及实际 12 秒超时后 PID 均已退出。还保留多版本归属、计划变化、失败保留、幂等与界面更新/移除覆盖。结果时间 `2026-11-08T17:40:06.333Z`。
- `cli-use-accounts-native-current.log` / `provider-instances-native-result.json`：实际 macOS WebKit 中回归独立账号创建、命名、PTY 登录、模型/任务/用量/恢复 ID 隔离、活跃任务拒绝重新登录和选择持久化。实际安装 Codex/Claude 的空白实例检测为需要登录，不继承外部认证。时间 `2026-11-08T17:41:34.719Z`。不代表两个真实订阅账号或真实额度已经验收。
- `cli-use-inventory-ui-final.log` / `cli-inventory-ui-result.json`：Chrome 中生产安装组件与 IPC 夹具验证接纳被拒后停止准备动画、显示原因、原确认可重试并成功；回归已安装过滤、外部安装保护、Homebrew 归属、搜索、窄屏及深色。时间 `2026-11-08T17:43:14.124Z`。
- 工作区检查通过，桌面最后一次组件修改后类型检查通过；工作区测试中桌面 **199 项**及服务端 **24 项**通过，服务端 **1 项**Redis 环境用例跳过。日志 `cli-use-workspace-check.log`、`cli-use-desktop-check-final.log` 和 `cli-use-workspace-tests-final.log`。

结果及日志均位于 `work/agent-install-research/`。首轮原生脚本因生成入口字符串的换行转义错误而未构建，日志 `cli-use-homebrew-native-current.log` 保留；修正测试入口后取得上述证据，没有将该次错误归因于产品。

此验收使用本地协议子进程，不是官方 Homebrew 或 Cursor 上游登录/推理证据；此前官方 Codex Cask 的实际安装证据继续单独保留。Windows/Linux、真实订阅额度、旧代磁盘回收和最终发布仍属于整体目标的未完成范围。
